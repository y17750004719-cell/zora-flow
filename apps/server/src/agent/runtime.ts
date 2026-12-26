import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { WebImageProxyRegistry } from "../features/web-images/proxy-token-registry.js";
import type { WebImagePersistService } from "../features/web-images/web-image-persist-service.js";
import { createCanvasMcpTools } from "../mcp/canvas-mcp-tools.js";
import type { McpRunBridgeRegistry } from "../mcp/mcp-run-bridge.js";
import type { MediaTaskAdapterFactory } from "./media-task-adapter.js";
import type { PendingQuestionRegistry } from "./pending-question-registry.js";
import { ZORA_EXTERNAL_AGENT_SYSTEM_PROMPT } from "./prompts/external-agent-system.js";
import { AsyncPushChannel } from "./runners/event-channel.js";

import type { BaseLanguageModel } from "@langchain/core/language_models/base";
import type {
  AgentEngineId,
  RunCancelResponse,
  RunCreateRequest,
  RunCreateResponse,
  StreamEvent,
} from "@zora/shared";
import { encodeAccountCooldownKey, runCreateRequestSchema } from "@zora/shared";
import type { ServerEnv } from "../config/env.js";
import {
  type RuntimeAgentRunnerConfigStore,
  validateAgentRunnerWorkspace,
} from "../config/runtime-agent-runner-config.js";
import type { LocalClient } from "../database/user.js";
import type { AgentRunMetadataService } from "../features/agent-runs/agent-run-service.js";
import type { ViewerService } from "../features/bootstrap/ensure-user-foundation.js";
import type { ChatService } from "../features/chat/chat-service.js";
import type { ThreadService } from "../features/chat/thread-service.js";
import {
  classifyRunError,
  sanitizeErrorForClient,
} from "../utils/error-sanitizer.js";
import { structuredLogger } from "../utils/structured-logger.js";
import type { AccountActivity } from "./accounts/account-activity.js";
import { getManagedAccountDirectory } from "./accounts/account-dirs.js";
import type { createAccountStatusReader } from "./accounts/account-status.js";
import { nextAvailableAccount } from "./accounts/auto-switch.js";
import type { ZoraAgentFactory } from "./deep-agent.js";
import type { AgentPersistenceService } from "./persistence/index.js";
import { ActiveProcessRegistry } from "./process-registry.js";
import { prepareRunnerAttachments } from "./runners/attachments.js";
import { createBuiltinRunner } from "./runners/builtin/index.js";
import {
  type CodexPermissionModeInput,
  resolveCodexEffectivePermissionMode,
} from "./runners/codex/sandbox.js";
import {
  AgentRunnerDisabledError,
  AgentRunnerRegistry,
} from "./runners/registry.js";
import type {
  ExternalAgentRunContext,
  ExternalAgentRunner,
} from "./runners/types.js";
import { buildCompactHandoffSummary } from "./session-handoff.js";

export {
  buildAttachmentDataMap,
  buildUserMessage,
} from "./runners/builtin/index.js";

type RuntimeRunStatus =
  | "accepted"
  | "canceled"
  | "completed"
  | "failed"
  | "running";

export type RuntimeRunRecord = RunCreateRequest & {
  accessToken?: string;
  consumed: boolean;
  controller: AbortController;
  expiresAt: number;
  retainedForSocket: boolean;
  modelOverride?: string;
  runId: string;
  status: RuntimeRunStatus;
  threadId?: string;
  userId?: string;
};

export type CreateAgentRuntimeOptions = {
  pendingQuestions?: PendingQuestionRegistry;
  webImageProxyRegistry?: WebImageProxyRegistry | undefined;
  webImagePersistService?: WebImagePersistService | undefined;

  agentPersistenceService?: AgentPersistenceService;
  agentFactory?: ZoraAgentFactory;
  agentRunMetadataService?: AgentRunMetadataService;
  createMediaTasks?: MediaTaskAdapterFactory;
  createUserClient?: (accessToken: string) => LocalClient;
  env: ServerEnv;
  runnerConfigStore?: RuntimeAgentRunnerConfigStore;
  mcpRunBridge?: McpRunBridgeRegistry;
  externalRunners?: readonly ExternalAgentRunner[];
  createDynamicRunner?: (
    id: AgentEngineId,
  ) =>
    | (Pick<ExternalAgentRunner, "run" | "dispose"> & { id: AgentEngineId })
    | undefined;
  processRegistry?: ActiveProcessRegistry;
  accountActivity?: AccountActivity;
  accountStatuses?: ReturnType<typeof createAccountStatusReader>;
  chatService?: Pick<
    ChatService,
    "updateSessionAgentBinding" | "listMessagePage"
  >;
  threadService?: ThreadService;
  eventDelayMs?: number;
  model?: BaseLanguageModel | string;
  now?: () => string;
  runIdFactory?: () => string;
  viewerService?: ViewerService;
};

export type AgentRunService = ReturnType<typeof createAgentRunService>;

export function createAgentRunService(options: CreateAgentRuntimeOptions) {
  const now = options.now ?? (() => new Date().toISOString());
  const runs = new Map<string, RuntimeRunRecord>();
  const pendingTtlMs = 5 * 60_000;
  const recent = new Map<
    string,
    { expiresAt: number; consumed: boolean; canceled: boolean }
  >();
  let cleanupTimer: ReturnType<typeof setInterval> | undefined;
  const findRun = (runId: string) => {
    const run = runs.get(runId);
    if (run && !run.consumed && run.expiresAt <= Date.now()) {
      runs.delete(runId);
      return undefined;
    }
    return run;
  };
  const getRecentRun = (runId: string) => {
    const record = recent.get(runId);
    if (record && record.expiresAt > Date.now()) return record;
    recent.delete(runId);
    return undefined;
  };
  const retainTerminal = (
    runId: string,
    consumed: boolean,
    canceled: boolean,
  ) => {
    if (recent.size >= 128) recent.delete(recent.keys().next().value ?? "");
    recent.set(runId, { expiresAt: Date.now() + 60_000, consumed, canceled });
  };
  const runIdFactory = options.runIdFactory ?? (() => randomUUID());

  const registry = new AgentRunnerRegistry(
    createBuiltinRunner(options),
    options.externalRunners,
    options.createDynamicRunner,
  );
  const unsubscribeRunners = options.runnerConfigStore?.subscribe?.(() =>
    registry.invalidateDynamic(),
  );
  const processes = options.processRegistry ?? new ActiveProcessRegistry();
  const cooldowns = new Map<string, number>();

  function resolveEngine(requested?: AgentEngineId) {
    if (requested) return requested;
    const config = options.runnerConfigStore?.getState();
    const engine = config?.defaultEngine ?? "builtin";
    return engine !== "builtin" &&
      (!config?.runners[engine]?.enabled || !registry.get(engine))
      ? "builtin"
      : engine;
  }

  async function startRunner(run: RuntimeRunRecord, now: () => string) {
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
          (binding.agentEngine !== undefined &&
            binding.agentEngine !== engine) ||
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
      await options.chatService?.updateSessionAgentBinding(
        user,
        run.sessionId,
        {
          agentEngine: engine,
          agentAccountId: selectedAccountId ?? null,
          externalSessionId: external?.externalSessionId ?? null,
          builtinHandoffAfter: external ? (builtinHandoffAfter ?? null) : null,
          agentModel: external?.model ?? model ?? run.modelOverride ?? null,
          reasoningEffort: effort,
        },
      );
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
        if (!status.loggedIn)
          throw new Error("Agent account is not signed in.");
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
    const externalRunner = runner as Pick<
      ExternalAgentRunner,
      "run" | "dispose"
    >;
    let toolSideEffectObserved = false;
    async function* runWithSwitch(
      driverContext: ExternalAgentRunContext,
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
          if (event.type === "tool.started") toolSideEffectObserved = true;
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
        const state = options.runnerConfigStore?.getState();
        const accounts =
          (state?.agents[accountProvider] ?? state?.agents[engine])?.accounts ??
          [];
        if (
          !selectedAccountId ||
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
          (account) => account.id === selectedAccountId,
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
              if (account.id === selectedAccountId || account.paused)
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
              const spentUntil = spent.some(
                (window) => window?.resetsAt == null,
              )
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
                    state?.accountCooldowns?.[keyFor(account)] ?? 0,
                  ),
                },
              ] as const;
            }),
          ),
        );
        const next = nextAvailableAccount(
          accounts,
          selectedAccountId,
          availability,
          Date.now(),
        );
        if (
          !next ||
          !state?.autoSwitchAccounts ||
          toolSideEffectObserved ||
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
          (account) => account.id === selectedAccountId,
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
        releaseAccount?.();
        releaseAccount = nextRelease;
        const fromId = selectedAccountId;
        selectedAccountId = next.id;
        driverContext.request = {
          ...driverContext.request,
          agentAccountId: next.id,
        };
        driverContext.externalSessionId = undefined;
        externalSessionId = undefined;
        if (nextHome) driverContext.managedAccountHome = nextHome;
        else driverContext.managedAccountHome = undefined;
        if (text) {
          const safeText = text
            .replaceAll("&", "&amp;")
            .replaceAll("<", "&lt;")
            .replaceAll(">", "&gt;");
          driverContext.handoffSummary += `\n<conversation_handoff_context>\nassistant partial: ${safeText}\n</conversation_handoff_context>`;
        }
        external = undefined;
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
    async function* events() {
      const bridge = options.mcpRunBridge;
      if (!bridge) {
        yield* runWithSwitch(context);
        return;
      }
      const channel = new AsyncPushChannel<StreamEvent>();
      const mcpStarts = new Map<string, number>();
      const tools = await createCanvasMcpTools(
        options,
        run,
        attachments.files,
        (event) => {
          if (event.type === "tool.started") {
            toolSideEffectObserved = true;
            mcpStarts.set(
              event.toolName,
              (mcpStarts.get(event.toolName) ?? 0) + 1,
            );
          }
          channel.push(event);
        },
        now,
      );
      const abort = () => channel.close();
      let producer: Promise<void> | undefined;
      try {
        const token = bridge.registerRun({ runId: run.runId, signal, tools });
        signal.addEventListener("abort", abort, { once: true });
        const driverContext = {
          ...context,
          canvasMcp: {
            url: `http://127.0.0.1:${options.env.port}/api/mcp/canvas`,
            token,
            systemPrompt: ZORA_EXTERNAL_AGENT_SYSTEM_PROMPT,
            consumeToolStart(name: string) {
              const count = mcpStarts.get(name) ?? 0;
              if (!count) return false;
              mcpStarts.set(name, count - 1);
              return true;
            },
          },
        };
        producer = (async () => {
          try {
            for await (const event of runWithSwitch(driverContext)) {
              channel.push(event);
              if (isTerminalEvent(event) || signal.aborted) break;
            }
            channel.close();
          } catch (error) {
            channel.close({ error });
          } finally {
            bridge.revoke(run.runId);
          }
        })();
        yield* channel;
        signal.throwIfAborted();
      } finally {
        bridge.revoke(run.runId);
        signal.removeEventListener("abort", abort);
        channel.close();
        await producer;
        await tools.dispose();
      }
    }
    return {
      events: events(),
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

  const service = {
    cancelRun(runId: string): RunCancelResponse | null {
      const run = findRun(runId);
      if (!run && getRecentRun(runId)?.canceled)
        return { runId, status: "canceled" };
      if (!run || run.status === "completed" || run.status === "failed") {
        return null;
      }

      if (!run.controller.signal.aborted) {
        run.controller.abort();
      }

      run.status = "canceled";
      if (!run.consumed && !run.retainedForSocket) {
        runs.delete(runId);
        retainTerminal(runId, false, true);
      }
      return {
        runId,
        status: "canceled",
      };
    },

    createRun(
      input: RunCreateRequest,
      runOptions?: {
        accessToken?: string;
        model?: string;
        retainedForSocket?: boolean;
        threadId?: string;
        userId?: string;
      },
    ): RunCreateResponse {
      const agentEngine = resolveEngine(input.agentEngine);
      if (
        agentEngine !== "builtin" &&
        (!registry.get(agentEngine) ||
          !options.runnerConfigStore?.getState().runners[agentEngine]?.enabled)
      ) {
        throw new AgentRunnerDisabledError();
      }
      const runId = runIdFactory();
      const { accessToken: _ignoredAccessToken, ...runInput } = input;

      runs.set(runId, {
        ...runInput,
        agentEngine,
        ...(runOptions?.accessToken
          ? { accessToken: runOptions.accessToken }
          : {}),
        consumed: false,
        controller: new AbortController(),
        expiresAt: Date.now() + pendingTtlMs,
        retainedForSocket: Boolean(runOptions?.retainedForSocket),
        ...(runOptions?.model ? { modelOverride: runOptions.model } : {}),
        ...(runOptions?.threadId ? { threadId: runOptions.threadId } : {}),
        ...(runOptions?.userId ? { userId: runOptions.userId } : {}),
        runId,
        status: "accepted",
      });

      cleanupTimer ??= setInterval(() => {
        for (const id of runs.keys()) findRun(id);
        for (const id of recent.keys()) getRecentRun(id);
      }, 60_000).unref();

      return {
        conversationId: input.conversationId,
        runId,
        sessionId: input.sessionId,
        status: "accepted",
      };
    },

    resolveEngine,

    hasRun(runId: string) {
      return Boolean(findRun(runId));
    },

    async *streamRun(
      runId: string,
      streamOptions?: { deferSettlement: boolean },
    ): AsyncGenerator<StreamEvent> {
      const run = runs.get(runId);
      if (!run) {
        throw new Error(`Run not found: ${runId}`);
      }

      if (run.consumed) {
        return;
      }

      run.consumed = true;
      run.status = "running";

      const settlementService = streamOptions?.deferSettlement
        ? undefined
        : options.agentRunMetadataService;
      const signal = run.controller.signal;
      const cancelEvent = () => {
        run.status = "canceled";
        return syncPersistedRunFromEvent(
          settlementService,
          run,
          { runId, timestamp: now(), type: "run.canceled" },
          now,
        );
      };
      const markFailed = (error: unknown) => {
        const event = toFailedEvent(runId, now, error);
        run.status = "failed";
        return event;
      };
      const failRun = async (error: unknown) => {
        const event = markFailed(error);
        await updatePersistedRunFailure(
          settlementService,
          run,
          now,
          error,
        ).catch((persistError) =>
          structuredLogger.error("agent_runtime_failure_persist_failed", {
            error: persistError,
          }),
        );
        return event;
      };
      if (signal.aborted) {
        yield await cancelEvent();
        return;
      }

      try {
        await updatePersistedRunStatus(
          options.agentRunMetadataService,
          run,
          "running",
        );
      } catch (error) {
        yield markFailed(error);
        return;
      }

      try {
        const { events, complete, cleanup } = await startRunner(run, now);
        try {
          for await (const event of events) {
            if (event.type !== "run.canceled") signal.throwIfAborted();
            if (event.type === "run.completed") await complete();
            run.status = mapEventToStatus(event);
            const synchronizedEvent = await syncPersistedRunFromEvent(
              settlementService,
              run,
              event,
              now,
            );
            yield synchronizedEvent;
            if (!isTerminalEvent(event) && options.eventDelayMs) {
              await delay(options.eventDelayMs, undefined, { signal });
            }
          }
        } finally {
          await cleanup();
        }
      } catch (error) {
        if (signal.aborted) {
          yield await cancelEvent();
          return;
        }
        yield await failRun(error);
      }
    },
  };

  return {
    ...service,
    async *streamRun(
      ...args: Parameters<typeof service.streamRun>
    ): AsyncGenerator<StreamEvent> {
      const [runId] = args;
      const run = findRun(runId);
      if (!run) {
        const cancellation = getRecentRun(runId);
        if (!cancellation) throw new Error(`Run not found: ${runId}`);
        if (cancellation.canceled && !cancellation.consumed) {
          cancellation.consumed = true;
          yield { type: "run.canceled", runId, timestamp: now() };
        }
        return;
      }
      if (run.consumed) return;
      const release = () => {
        if (runs.get(runId) !== run) return;
        runs.delete(runId);
        retainTerminal(runId, true, run.status === "canceled");
      };
      const stream = service.streamRun(...args);
      try {
        for await (const event of stream) {
          if (isTerminalEvent(event)) {
            await stream.return(undefined);
            release();
            yield event;
            return;
          }
          yield event;
        }
      } finally {
        release();
      }
    },
    dispose() {
      options.pendingQuestions?.dispose();
      clearInterval(cleanupTimer);
      cleanupTimer = undefined;
      for (const run of runs.values()) run.controller.abort();
      runs.clear();
      recent.clear();
    },
    async closeRunners() {
      unsubscribeRunners?.();
      try {
        await registry.dispose();
      } finally {
        await processes.terminateAll();
      }
    },
  };
}

function isTerminalEvent(event: StreamEvent) {
  return (
    event.type === "run.canceled" ||
    event.type === "run.completed" ||
    event.type === "run.failed"
  );
}

function mapEventToStatus(event: StreamEvent): RuntimeRunStatus {
  switch (event.type) {
    case "run.canceled":
      return "canceled";
    case "run.completed":
      return "completed";
    case "run.failed":
      return "failed";
    default:
      return "running";
  }
}

function toFailedEvent(
  runId: string,
  now: () => string,
  error: unknown,
): StreamEvent {
  const disabled = error instanceof AgentRunnerDisabledError;
  const message = disabled ? error.message : sanitizeErrorForClient(error);
  const errorCode = disabled ? error.code : classifyRunError(error);
  structuredLogger.error("agent_run_failed", {
    runId,
    error: message,
    errorCode,
  });

  return {
    error: {
      code: "run_failed",
      message,
      details: { errorCode },
    },
    runId,
    timestamp: now(),
    type: "run.failed",
  };
}

async function updatePersistedRunStatus(
  agentRunMetadataService: AgentRunMetadataService | undefined,
  run: RuntimeRunRecord,
  status: "running" | "completed",
  options?: {
    completedAt?: string;
    performance?: Extract<
      StreamEvent,
      { type: "run.completed" }
    >["performance"];
    usage?: Extract<StreamEvent, { type: "run.completed" }>["usage"];
  },
) {
  if (!agentRunMetadataService || !run.threadId) {
    return;
  }

  await agentRunMetadataService.updateRun({
    ...(options?.completedAt ? { completedAt: options.completedAt } : {}),
    ...(options?.performance ? { performance: options.performance } : {}),
    runId: run.runId,
    status,
    ...(options?.usage ? { usage: options.usage } : {}),
  });
}

async function updatePersistedRunFailure(
  agentRunMetadataService: AgentRunMetadataService | undefined,
  run: RuntimeRunRecord,
  now: () => string,
  error: unknown,
) {
  if (!agentRunMetadataService || !run.threadId) {
    return;
  }

  await agentRunMetadataService.updateRun({
    completedAt: now(),
    errorCode: classifyRunError(error),
    errorMessage:
      error instanceof Error ? error.message : "Deep agent runtime failed.",
    runId: run.runId,
    status: "failed",
  });
}

async function syncPersistedRunFromEvent(
  agentRunMetadataService: AgentRunMetadataService | undefined,
  run: RuntimeRunRecord,
  event: StreamEvent,
  now: () => string,
): Promise<StreamEvent> {
  if (event.type === "run.completed") {
    await updatePersistedRunStatus(agentRunMetadataService, run, "completed", {
      completedAt: now(),
      performance: event.performance,
      usage: event.usage,
    });
    if (agentRunMetadataService) {
      try {
        return {
          ...event,
          sessionStats: await agentRunMetadataService.getSessionStats(
            run.sessionId,
          ),
        };
      } catch (error) {
        structuredLogger.warn("agent_run_session_stats_read_failed", {
          runId: run.runId,
          error,
        });
      }
    }
    return event;
  }

  if (event.type === "run.failed") {
    await updatePersistedRunFailure(
      agentRunMetadataService,
      run,
      now,
      Object.assign(new Error(event.error.message), {
        details: event.error.details,
      }),
    );
  }
  if (
    event.type === "run.canceled" &&
    agentRunMetadataService &&
    run.threadId
  ) {
    await agentRunMetadataService.updateRun({
      completedAt: now(),
      errorCode: "run_canceled",
      errorMessage: "Agent run was canceled.",
      runId: run.runId,
      status: "failed",
    });
  }
  return event;
}
