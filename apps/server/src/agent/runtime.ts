import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  isTerminalEvent,
  mapEventToStatus,
  syncPersistedRunFromEvent,
  toFailedEvent,
  updatePersistedRunFailure,
  updatePersistedRunStatus,
} from "./runtime/run-persistence.js";
import { startRunner } from "./runtime/start-runner.js";

import type {
  AgentEngineId,
  RunCancelResponse,
  RunCreateRequest,
  RunCreateResponse,
  StreamEvent,
} from "@zora/shared";
import { structuredLogger } from "../utils/structured-logger.js";
import { ActiveProcessRegistry } from "./process-registry.js";
import { createBuiltinRunner } from "./runners/builtin/index.js";
import {
  AgentRunnerDisabledError,
  AgentRunnerRegistry,
} from "./runners/registry.js";

export {
  buildAttachmentDataMap,
  buildUserMessage,
} from "./runners/builtin/index.js";
export type {
  CreateAgentRuntimeOptions,
  RuntimeRunRecord,
} from "./runtime/types.js";

import type {
  CreateAgentRuntimeOptions,
  RuntimeRunRecord,
} from "./runtime/types.js";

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
        const { events, complete, cleanup } = await startRunner(
          run,
          now,
          options,
          registry,
          processes,
          cooldowns,
        );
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
