import type { StreamEvent } from "@zora/shared";
import type { AgentRunMetadataService } from "../../features/agent-runs/agent-run-service.js";
import {
  classifyRunError,
  sanitizeErrorForClient,
} from "../../utils/error-sanitizer.js";
import { structuredLogger } from "../../utils/structured-logger.js";
import { AgentRunnerDisabledError } from "../runners/registry.js";
import type { RuntimeRunRecord, RuntimeRunStatus } from "./types.js";

export function isTerminalEvent(event: StreamEvent) {
  return (
    event.type === "run.canceled" ||
    event.type === "run.completed" ||
    event.type === "run.failed"
  );
}

export function mapEventToStatus(event: StreamEvent): RuntimeRunStatus {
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

export function toFailedEvent(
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

export async function updatePersistedRunStatus(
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

export async function updatePersistedRunFailure(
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

export async function syncPersistedRunFromEvent(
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
