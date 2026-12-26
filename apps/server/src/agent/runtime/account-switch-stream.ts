import type { AgentEngineId, StreamEvent } from "@zora/shared";
import { encodeAccountCooldownKey } from "@zora/shared";
import { structuredLogger } from "../../utils/structured-logger.js";
import { getManagedAccountDirectory } from "../accounts/account-dirs.js";
import { nextAvailableAccount } from "../accounts/auto-switch.js";
import type {
  ExternalAgentRunContext,
  ExternalAgentRunner,
} from "../runners/types.js";
import type {
  CreateAgentRuntimeOptions,
  ExternalRunSessionState,
  RuntimeRunRecord,
} from "./types.js";

type SwitchOptions = {
  options: CreateAgentRuntimeOptions;
  run: RuntimeRunRecord;
  now: () => string;
  accountProvider: AgentEngineId;
  engine: AgentEngineId;
  cooldowns: Map<string, number>;
  externalRunner: Pick<ExternalAgentRunner, "run" | "dispose">;
  state: ExternalRunSessionState;
};

export async function* runExternalWithAccountSwitch(
  driverContext: ExternalAgentRunContext,
  {
    options,
    run,
    now,
    accountProvider,
    engine,
    cooldowns,
    externalRunner,
    state,
  }: SwitchOptions,
): AsyncGenerator<StreamEvent> {
  let switches = 0;
  let started = false;
  let text = "";
  while (true) {
    let terminal: Extract<StreamEvent, { type: "run.failed" }> | undefined;
    for await (const event of externalRunner.run(driverContext)) {
      if (event.type === "run.started") {
        if (started) continue;
        started = true;
      }
      if (event.type === "tool.started") state.toolSideEffectObserved = true;
      if (event.type === "message.delta")
        text = (text + event.delta).slice(-4000);
      if (
        event.type === "run.failed" &&
        event.error.code === "agent_runner_rate_limited"
      ) {
        terminal = event;
        break;
      }
      yield event;
    }
    if (!terminal) return;
    const configState = options.runnerConfigStore?.getState();
    const accounts =
      (configState?.agents[accountProvider] ?? configState?.agents[engine])
        ?.accounts ?? [];
    if (
      !state.selectedAccountId ||
      !options.accountStatuses ||
      !options.runnerConfigStore ||
      accounts.length < 2
    ) {
      yield terminal;
      return;
    }
    const keyFor = (account: {
      id: string;
      kind: "system" | "managed";
    }) => {
      if (
        accountProvider !== "codex" &&
        accountProvider !== "claude" &&
        accountProvider !== "antigravity"
      )
        return `${accountProvider}:${account.id}`;
      return `${accountProvider}:${encodeAccountCooldownKey(accountProvider, account.kind === "system" ? { kind: "system" } : { kind: "managed", id: account.id })}`;
    };
    const currentAccount = accounts.find(
      (account) => account.id === state.selectedAccountId,
    );
    if (!currentAccount) {
      yield terminal;
      return;
    }
    const cooldownKey = keyFor(currentAccount);
    const currentStatus = await options.accountStatuses.read(
      accountProvider,
      currentAccount,
    );
    const resets = [
      currentStatus.rateLimits?.primary,
      currentStatus.rateLimits?.secondary,
    ].flatMap((window) =>
      window &&
      window.usedPercent >= 100 &&
      window.resetsAt &&
      window.resetsAt * 1000 > Date.now()
        ? [window.resetsAt * 1000]
        : [],
    );
    const reportedReset = terminal.error.details?.resetsAt;
    if (
      typeof reportedReset === "number" &&
      Number.isSafeInteger(reportedReset) &&
      reportedReset > Date.now() &&
      reportedReset <= Date.now() + 366 * 24 * 60 * 60 * 1000
    )
      resets.push(reportedReset);
    const until = resets.length
      ? Math.max(...resets)
      : Date.now() + 5 * 60 * 60 * 1000;
    cooldowns.set(cooldownKey, until);
    await options.runnerConfigStore
      .setAccountCooldown(cooldownKey, until)
      .catch(() => {
        structuredLogger.warn("agent_account_cooldown_write_failed", {});
      });
    const availability = Object.fromEntries(
      await Promise.all(
        accounts.map(async (account) => {
          if (account.id === state.selectedAccountId || account.paused)
            return [account.id, { loggedIn: false }] as const;
          const status = await options.accountStatuses?.read(
            accountProvider,
            account,
            true,
          );
          const spent = [
            status?.rateLimits?.primary,
            status?.rateLimits?.secondary,
          ].filter((window) => window && window.usedPercent >= 100);
          const spentUntil = spent.some((window) => window?.resetsAt == null)
            ? null
            : spent.length
              ? Math.max(
                  ...spent.map((window) => (window?.resetsAt ?? 0) * 1000),
                )
              : undefined;
          return [
            account.id,
            {
              loggedIn: status?.loggedIn === true,
              ...(spentUntil !== undefined ? { spentUntil } : {}),
              coolingUntil: Math.max(
                cooldowns.get(keyFor(account)) ?? 0,
                configState?.accountCooldowns?.[keyFor(account)] ?? 0,
              ),
            },
          ] as const;
        }),
      ),
    );
    const next = nextAvailableAccount(
      accounts,
      state.selectedAccountId,
      availability,
      Date.now(),
    );
    if (
      !next ||
      !configState?.autoSwitchAccounts ||
      state.toolSideEffectObserved ||
      switches >= 3
    ) {
      yield next
        ? {
            ...terminal,
            error: {
              ...terminal.error,
              details: {
                ...terminal.error.details,
                fallbackAccountId: next.id,
                fallbackAccountLabel: next.label ?? next.id,
              },
            },
          }
        : terminal;
      return;
    }
    const from = accounts.find(
      (account) => account.id === state.selectedAccountId,
    );
    const nextRelease = options.accountActivity?.acquire(
      accountProvider,
      next.id,
    );
    let nextHome: string | undefined;
    try {
      nextHome =
        next.kind === "managed"
          ? await getManagedAccountDirectory(
              options.env.dataRoot,
              accountProvider,
              next.id,
            )
          : undefined;
      await options.runnerConfigStore.setActiveAccount(
        accountProvider,
        next.id,
      );
    } catch (error) {
      nextRelease?.();
      throw error;
    }
    state.releaseAccount?.();
    state.releaseAccount = nextRelease;
    const fromId = state.selectedAccountId;
    state.selectedAccountId = next.id;
    driverContext.request = {
      ...driverContext.request,
      agentAccountId: next.id,
    };
    driverContext.externalSessionId = undefined;
    state.externalSessionId = undefined;
    if (nextHome) driverContext.managedAccountHome = nextHome;
    else driverContext.managedAccountHome = undefined;
    if (text) {
      const safeText = text
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;");
      driverContext.handoffSummary += `\n<conversation_handoff_context>\nassistant partial: ${safeText}\n</conversation_handoff_context>`;
    }
    state.external = undefined;
    switches++;
    yield {
      type: "account.switched",
      runId: run.runId,
      timestamp: now(),
      engineId: engine,
      fromAccountId: fromId,
      fromAccountLabel: from?.label ?? fromId,
      toAccountId: next.id,
      toAccountLabel: next.label ?? next.id,
      reason: "rate_limit",
      message: `已切换至 ${next.label ?? next.id} 继续。`,
    };
  }
}
