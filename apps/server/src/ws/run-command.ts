import type { StreamEvent } from "@zora/shared";
import { type RunCreateRequest, normalizeStreamEvent } from "@zora/shared";
import { AgentRunnerDisabledError } from "../agent/runners/registry.js";
import type { AgentRunService } from "../agent/runtime.js";
import type { AuthenticatedUser } from "../database/user.js";
import {
  classifyRunError,
  sanitizeErrorForClient,
} from "../utils/error-sanitizer.js";
import type { ConnectionManager } from "./connection-manager.js";
import { createPipelineLogger } from "./logger.js";

import { persistChatTerminal } from "./persist-terminal.js";
import { createAssistantBlockAccumulator } from "./stream-accumulator.js";
import type { RegisterWsOptions } from "./types.js";
export async function handleRunCommand(
  authenticatedUser: AuthenticatedUser,
  connectionId: string,
  payload: Omit<RunCreateRequest, "accessToken">,
  agentRuns: AgentRunService,
  connectionManager: ConnectionManager,
  services: RegisterWsOptions,
  requestId?: string,
) {
  const log = createPipelineLogger("agent.run", {
    userId: authenticatedUser.id,
    sessionId: payload.sessionId,
  });
  const ack = (result: Record<string, unknown>) =>
    connectionManager.sendTo(connectionId, {
      type: "command.ack",
      action: "agent.run",
      payload: { ...result, ...(requestId === undefined ? {} : { requestId }) },
    });
  const reject = (code: string) =>
    ack({ status: "rejected", code, sessionId: payload.sessionId });
  const canvasId = payload.canvasId ?? payload.conversationId;
  let threadId: string | undefined;
  if (services.threadService) {
    try {
      const binding = await services.threadService.resolveOwnedSessionThread(
        authenticatedUser,
        payload.sessionId,
      );
      if (binding.canvasId !== canvasId) {
        reject("session_not_found");
        return;
      }
      threadId = binding.threadId;
    } catch (error) {
      log.warn("thread_resolve_failed", {
        error: sanitizeErrorForClient(error),
      });
      reject("session_not_found");
      return;
    }
  }
  const claim = connectionManager.claimRun(
    canvasId,
    payload.sessionId,
    threadId,
  );
  if (!claim) {
    reject("session_busy");
    return;
  }
  try {
    await runClaimedCommand(
      authenticatedUser,
      connectionId,
      payload,
      canvasId,
      threadId,
      agentRuns,
      connectionManager,
      services,
      claim.accept,
      ack,
      log,
    );
  } catch (error) {
    log.error("run_start_failed", { error: sanitizeErrorForClient(error) });
    reject(
      error instanceof AgentRunnerDisabledError
        ? error.code
        : "run_start_failed",
    );
  } finally {
    claim.release();
  }
}

async function runClaimedCommand(
  authenticatedUser: AuthenticatedUser,
  connectionId: string,
  payload: Omit<RunCreateRequest, "accessToken">,
  canvasId: string,
  threadId: string | undefined,
  agentRuns: AgentRunService,
  connectionManager: ConnectionManager,
  services: RegisterWsOptions,
  accept: (runId: string, startedAt: number) => void,
  acknowledge: (result: Record<string, unknown>) => boolean,
  log: ReturnType<typeof createPipelineLogger>,
) {
  let model: string | undefined;
  const engine =
    services.resolveAgentEngine?.(payload.agentEngine) ??
    payload.agentEngine ??
    "builtin";
  if (
    engine === "builtin" &&
    !payload.model &&
    services.settingsService &&
    services.viewerService
  ) {
    try {
      const viewer =
        await services.viewerService.ensureViewer(authenticatedUser);
      const settings = await services.settingsService.getWorkspaceSettings(
        authenticatedUser,
        viewer.workspace.id,
      );
      model = settings.defaultModel;
    } catch (error) {
      log.warn("model_resolve_failed", {
        error: sanitizeErrorForClient(error),
      });
    }
  }
  const resolvedModel = payload.model ?? model;
  const response = agentRuns.createRun(payload, {
    accessToken: authenticatedUser.accessToken,
    userId: authenticatedUser.id,
    retainedForSocket: true,
    ...(resolvedModel ? { model: resolvedModel } : {}),
    ...(threadId ? { threadId } : {}),
  });
  const { runId } = response;
  try {
    if (threadId && services.agentRunMetadataService) {
      await services.agentRunMetadataService.createAcceptedRun({
        ...(resolvedModel ? { model: resolvedModel } : {}),
        runId,
        sessionId: payload.sessionId,
        threadId,
      });
    }
  } catch (error) {
    agentRuns.cancelRun(runId);
    throw error;
  }
  const runStartedAt = Date.now();
  accept(runId, runStartedAt);
  connectionManager.bindCanvas(connectionId, canvasId);
  let ackSent = acknowledge(response);
  if (!ackSent) {
    for (let i = 0; i < 5; i++) {
      await new Promise((r) => setTimeout(r, 500));
      ackSent = acknowledge(response);
      if (ackSent) break;
    }
  }
  log.lap("ack_sent", { runId, connectionId, delivered: ackSent });

  const publish = (event: StreamEvent) => {
    const seq = services.eventBuffer?.push(canvasId, event, payload.sessionId);
    const generation = services.eventBuffer?.getGeneration(canvasId);
    connectionManager.pushToCanvas(
      canvasId,
      event,
      seq,
      generation ? { sessionId: payload.sessionId, generation } : undefined,
    );
  };
  const keepAlive = setInterval(() => {
    connectionManager.sendTo(connectionId, { type: "keep-alive" });
  }, 15_000);

  // Accumulate assistant content blocks for server-side persistence
  const accumulator = createAssistantBlockAccumulator();
  const { assistantText, assistantBlocks } = accumulator;
  let terminalEvent:
    | Extract<
        StreamEvent,
        { type: "run.completed" | "run.failed" | "run.canceled" }
      >
    | undefined;

  try {
    let firstEvent = true;
    for await (const event of agentRuns.streamRun(runId, {
      deferSettlement: Boolean(services.chatService),
    })) {
      const normalizedEvent = normalizeStreamEvent(event);
      if (!normalizedEvent) {
        log.error("invalid_stream_event", {
          runId,
          eventType:
            typeof event === "object" && event !== null && "type" in event
              ? String((event as { type?: unknown }).type)
              : "unknown",
        });
        throw new Error("Agent stream emitted an invalid event");
      }

      if (firstEvent) {
        log.lap("first_token", { runId });
        firstEvent = false;
      }

      // Release the chat after the reply has been saved, including partial replies.
      if (
        normalizedEvent.type === "run.completed" ||
        normalizedEvent.type === "run.failed" ||
        normalizedEvent.type === "run.canceled"
      ) {
        terminalEvent = normalizedEvent;
        continue;
      }

      // Buffer for replay on reconnect
      publish(normalizedEvent);

      accumulator.applyEvent(normalizedEvent);
    }
    log.lap("stream_done", { runId });
  } catch (error) {
    const message = sanitizeErrorForClient(error);
    log.error("stream_error", { runId, error: message });
    terminalEvent = {
      type: "run.failed",
      runId,
      error: {
        code: "run_failed",
        message,
        details: { errorCode: classifyRunError(error) },
      },
      timestamp: new Date().toISOString(),
    };
  } finally {
    const completedAt = terminalEvent
      ? Date.parse(terminalEvent.timestamp)
      : Date.now();
    const status =
      terminalEvent?.type === "run.canceled"
        ? "canceled"
        : terminalEvent?.type === "run.completed"
          ? "completed"
          : "failed";
    accumulator.finalize(terminalEvent, completedAt);

    try {
      if (!terminalEvent) {
        terminalEvent = {
          type: "run.failed",
          runId,
          timestamp: new Date(completedAt).toISOString(),
          error: { code: "run_failed", message: "Agent 运行提前结束。" },
        };
      }
      if (services.chatService) {
        terminalEvent = await persistChatTerminal({
          user: authenticatedUser,
          sessionId: payload.sessionId,
          threadId: services.agentRunMetadataService ? threadId : undefined,
          terminal: terminalEvent,
          startedAt: runStartedAt,
          content: assistantText.join(""),
          contentBlocks: assistantBlocks,
          status,
          chatService: services.chatService,
          publish,
          log,
        });
      }
      publish(terminalEvent);
    } finally {
      clearInterval(keepAlive);
    }
  }
}
