import type { StreamEvent } from "@zora/shared";
import type { WsResumeCommand } from "@zora/shared";
import type { AuthenticatedUser } from "../database/user.js";

import type { RegisterWsOptions } from "./types.js";
export async function resumeCanvas(
  user: AuthenticatedUser,
  connectionId: string,
  command: WsResumeCommand,
  options: RegisterWsOptions,
  isCurrent: () => boolean,
) {
  const { payload, requestId } = command;
  const { canvasId, sessionId, lastSeq, generation, runId } = payload;
  const {
    connectionManager,
    eventBuffer,
    threadService,
    agentRunMetadataService,
  } = options;
  const scoped = payload.replayScope === "session" && Boolean(sessionId);
  let authorized = true;
  if (sessionId && threadService) {
    try {
      authorized =
        (await threadService.resolveOwnedSessionThread(user, sessionId))
          .canvasId === canvasId;
    } catch {
      authorized = false;
    }
  }
  if (!isCurrent()) return;
  let settlement: StreamEvent | null = null;
  if (
    authorized &&
    scoped &&
    sessionId &&
    runId &&
    !connectionManager.hasActiveRun(canvasId, runId)
  ) {
    settlement =
      (await agentRunMetadataService?.getSettlement(sessionId, runId)) ?? null;
  }
  if (!isCurrent()) return;
  // Re-snapshot after the history query so events arriving during the read are included.
  const current =
    scoped && sessionId
      ? eventBuffer?.getSessionReplay(canvasId, sessionId, lastSeq, generation)
      : undefined;
  const missed = !authorized
    ? []
    : (current?.missed ?? eventBuffer?.getAfter(canvasId, lastSeq) ?? []);
  const active = authorized
    ? connectionManager.getActiveRun(canvasId, sessionId)
    : null;
  const terminalIds = new Set(
    missed.flatMap(({ event }) =>
      event.type === "run.completed" ||
      event.type === "run.failed" ||
      event.type === "run.canceled"
        ? [event.runId]
        : [],
    ),
  );
  if (settlement) {
    if (terminalIds.has(settlement.runId)) settlement = null;
    else terminalIds.add(settlement.runId);
  }
  if (authorized) connectionManager.bindCanvas(connectionId, canvasId);
  connectionManager.sendTo(connectionId, {
    type: "command.ack",
    action: "canvas.resume",
    payload: {
      ...(requestId ? { requestId } : {}),
      canvasId,
      ...(authorized && sessionId && threadService
        ? {
            pendingQuestions:
              options.pendingQuestions?.listPendingForSession(
                user.id,
                sessionId,
              ) ?? [],
          }
        : {}),
      latestSeq: authorized ? (eventBuffer?.getLatestSeq(canvasId) ?? 0) : 0,
      ...(scoped
        ? {
            generation: current?.generation,
            gap: current?.gap ?? null,
          }
        : {}),
      activeRunId: active?.runId ?? null,
      activeRunStartedAt: active?.startedAt ?? null,
      activeSessionId: active?.sessionId ?? null,
      replayed: missed.length,
      replayedTerminalRunIds: [...terminalIds],
    },
  });
  for (const entry of missed)
    connectionManager.sendTo(connectionId, {
      type: "event",
      event: entry.event,
      seq: entry.seq,
      replay: true,
      ...(scoped ? { sessionId, generation: current?.generation } : {}),
    });
  if (settlement)
    connectionManager.sendTo(connectionId, {
      type: "event",
      event: settlement,
      replay: true,
    });
}
