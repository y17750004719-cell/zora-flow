import { runExternalWithAccountSwitch } from "./account-switch-stream.js";
import { wrapExternalEventsWithMcpBridge } from "./mcp-bridge-stream.js";

import { runCreateRequestSchema } from "@zora/shared";
import { validateAgentRunnerWorkspace } from "../../config/runtime-agent-runner-config.js";
import { getManagedAccountDirectory } from "../accounts/account-dirs.js";
import type { ActiveProcessRegistry } from "../process-registry.js";
import { prepareRunnerAttachments } from "../runners/attachments.js";
import {
  type CodexPermissionModeInput,
  resolveCodexEffectivePermissionMode,
} from "../runners/codex/sandbox.js";
import {
  AgentRunnerDisabledError,
  type AgentRunnerRegistry,
} from "../runners/registry.js";
import type {
  ExternalAgentRunContext,
  ExternalAgentRunner,
} from "../runners/types.js";
import { buildCompactHandoffSummary } from "../session-handoff.js";

import type {
  CreateAgentRuntimeOptions,
  ExternalRunSessionState,
  RuntimeRunRecord,
} from "./types.js";

export async function startRunner(
  run: RuntimeRunRecord,
  now: () => string,
  options: CreateAgentRuntimeOptions,
  registry: AgentRunnerRegistry,
  processes: ActiveProcessRegistry,
  cooldowns: Map<string, number>,
) {
  const engine = run.agentEngine ?? "builtin";
  const accountProvider =
    engine === "claude-acp"
      ? "claude"
      : engine === "antigravity-acp"
        ? "antigravity"
        : engine;
  const runner = registry.get(engine);
  const configState = options.runnerConfigStore?.getState();
  const rawConfig =
    engine === "builtin" ? undefined : configState?.runners[engine];
  const config = rawConfig
    ? {
        ...rawConfig,
        permissionMode: resolveCodexEffectivePermissionMode(
          rawConfig.permissionMode as CodexPermissionModeInput | undefined,
          configState?.globalPermissionMode ?? "safe",
        ),
      }
    : undefined;
  if (!runner || (runner.id !== "builtin" && !config?.enabled))
    throw new AgentRunnerDisabledError();
  const configuredEffort = config
    ? config.defaultReasoningEffort
    : (configState?.defaultReasoningEffort ?? "default");
  const effort = run.thinkingEffort ?? configuredEffort;
  const user =
    run.userId && run.accessToken
      ? {
          id: run.userId,
          accessToken: run.accessToken,
          email: "",
          userMetadata: {},
        }
      : undefined;
  const binding =
    user && run.threadId
      ? await options.threadService?.resolveOwnedSessionThread(
          user,
          run.sessionId,
        )
      : undefined;
  const accountConfig =
    configState?.agents[accountProvider] ?? configState?.agents[engine];
  let selectedAccountId =
    runner.id === "builtin"
      ? undefined
      : (run.agentAccountId ?? accountConfig?.activeAccountId ?? "system");
  const selectedAccount = selectedAccountId
    ? accountConfig?.accounts.find(
        (account) => account.id === selectedAccountId,
      )
    : undefined;
  if (selectedAccountId && !selectedAccount)
    throw new Error("Agent account not found.");
  const switched =
    !!binding &&
    (runner.id === "builtin"
      ? Boolean(binding.externalSessionId)
      : !binding.externalSessionId ||
        (binding.agentEngine !== undefined && binding.agentEngine !== engine) ||
        (binding.agentAccountId ?? "system") !== selectedAccountId);
  let handoff = "";
  let builtinHandoffAfter = binding?.builtinHandoffAfter;
  if ((switched || runner.id !== "builtin") && user && options.chatService) {
    const page = await options.chatService.listMessagePage(
      user,
      run.sessionId,
      { limit: 26 },
    );
    const latest = page.messages.at(-1);
    // The receiving engine gets the current user prompt separately.
    const history =
      latest?.role === "user" && latest.content.trim() === run.prompt.trim()
        ? page.messages.slice(0, -1)
        : page.messages;
    if (runner.id === "builtin") {
      handoff = buildCompactHandoffSummary(
        history,
        builtinHandoffAfter ? { afterMessageId: builtinHandoffAfter } : {},
      );
    } else {
      if (switched && !binding?.externalSessionId)
        builtinHandoffAfter = history.at(-1)?.id;
      handoff = buildCompactHandoffSummary(history);
    }
  }
  const complete = async (
    external?: { externalSessionId: string; model?: string },
    model?: string,
  ) => {
    if (!user || !binding || (!external && !switched)) return;
    await options.chatService?.updateSessionAgentBinding(user, run.sessionId, {
      agentEngine: engine,
      agentAccountId: selectedAccountId ?? null,
      externalSessionId: external?.externalSessionId ?? null,
      builtinHandoffAfter: external ? (builtinHandoffAfter ?? null) : null,
      agentModel: external?.model ?? model ?? run.modelOverride ?? null,
      reasoningEffort: effort,
    });
  };
  if (engine === "builtin") {
    return {
      events: registry.builtin.run(
        effort === "default" ? run : { ...run, thinkingEffort: effort },
        now,
        handoff,
      ),
      complete: () => complete(),
      cleanup: async () => {},
    };
  }
  if (!config) throw new AgentRunnerDisabledError();
  const signal = run.controller.signal;
  const workspaceDir =
    config.permissionMode === "workspace"
      ? await validateAgentRunnerWorkspace(
          config.workspaceDir ?? "",
          options.env.dataRoot,
        )
      : undefined;
  const { accessToken: _token, attachments: _attachments, ...rest } = run;
  const request = runCreateRequestSchema.parse({
    ...rest,
    ...(selectedAccountId ? { agentAccountId: selectedAccountId } : {}),
  });
  let releaseAccount = selectedAccountId
    ? options.accountActivity?.acquire(accountProvider, selectedAccountId)
    : undefined;
  let managedAccountHome: string | undefined;
  let attachments: Awaited<ReturnType<typeof prepareRunnerAttachments>>;
  try {
    managedAccountHome =
      selectedAccount?.kind === "managed"
        ? await getManagedAccountDirectory(
            options.env.dataRoot,
            accountProvider,
            selectedAccount.id,
          )
        : undefined;
    if (
      selectedAccount &&
      options.accountStatuses &&
      [
        "codex",
        "claude",
        "claude-acp",
        "antigravity",
        "antigravity-acp",
      ].includes(accountProvider)
    ) {
      const status = await options.accountStatuses.read(
        accountProvider,
        selectedAccount,
        true,
      );
      if (!status.loggedIn) throw new Error("Agent account is not signed in.");
    }
    attachments = await prepareRunnerAttachments(
      run.attachments ?? [],
      options.env,
      signal,
      user && options.createUserClient
        ? {
            client: options.createUserClient(user.accessToken),
            userId: user.id,
          }
        : undefined,
    );
  } catch (error) {
    releaseAccount?.();
    throw error;
  }
  let external:
    | Parameters<ExternalAgentRunContext["setSessionBinding"]>[0]
    | undefined;
  const model = run.model ?? config.defaultModel;
  let externalSessionId = switched ? undefined : binding?.externalSessionId;
  const context: ExternalAgentRunContext = {
    runId: run.runId,
    pendingQuestions: options.pendingQuestions,
    userId: run.userId,
    canvasId: run.canvasId,
    request,
    config,
    reasoningEffort: effort,
    signal,
    handoffSummary: handoff,
    attachments: attachments.files,
    processes,
    setSessionBinding: (value) => {
      external = value;
    },
    ...(model ? { model } : {}),
    ...(workspaceDir ? { workspaceDir } : {}),
    ...(managedAccountHome ? { managedAccountHome } : {}),
    ...(externalSessionId ? { externalSessionId } : {}),
  };
  const externalRunner = runner as Pick<ExternalAgentRunner, "run" | "dispose">;
  let toolSideEffectObserved = false;
  const state: ExternalRunSessionState = {
    get selectedAccountId() {
      return selectedAccountId;
    },
    set selectedAccountId(value) {
      selectedAccountId = value;
    },
    get releaseAccount() {
      return releaseAccount;
    },
    set releaseAccount(value) {
      releaseAccount = value;
    },
    get externalSessionId() {
      return externalSessionId;
    },
    set externalSessionId(value) {
      externalSessionId = value;
    },
    get external() {
      return external;
    },
    set external(value) {
      external = value;
    },
    get toolSideEffectObserved() {
      return toolSideEffectObserved;
    },
    set toolSideEffectObserved(value) {
      toolSideEffectObserved = value;
    },
  };
  const runWithSwitch = (driverContext: ExternalAgentRunContext) =>
    runExternalWithAccountSwitch(driverContext, {
      options,
      run,
      now,
      accountProvider,
      engine,
      cooldowns,
      externalRunner,
      state,
    });
  return {
    events: wrapExternalEventsWithMcpBridge({
      options,
      run,
      now,
      context,
      attachments,
      state,
      runWithSwitch,
    }),
    complete: () =>
      complete(
        external ?? (externalSessionId ? { externalSessionId } : undefined),
        model,
      ),
    cleanup: async () => {
      try {
        await processes.terminateRun(run.runId);
      } finally {
        try {
          await attachments.cleanup();
        } finally {
          releaseAccount?.();
        }
      }
    },
  };
}
