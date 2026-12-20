import type { RunCreateRequest, StreamEvent, WsCommandAck } from "@zora/shared";
import type { WebSocketHandle } from "../hooks/use-websocket";

export class ChatSessionBusyError extends Error {}
export class ChatReplySaveError extends Error {}

export type ChatStreamResume = {
  runId?: string | undefined;
  onResume?: ((ack: WsCommandAck) => void) | undefined;
};

/** Own one run's listener and acknowledgement timer until completion or local disposal. */
export function runChatStream(
  ws: WebSocketHandle,
  request: RunCreateRequest,
  onEvent: (event: StreamEvent) => void,
  signal: AbortSignal,
  stopSignal?: AbortSignal,
  resume?: ChatStreamResume,
): Promise<"missing" | undefined> {
  return new Promise((resolve, reject) => {
    let runId = "";
    let lastSeq = 0;
    let generation: string | undefined;
    let settled = false;
    let unsubscribe = () => {};
    const finish = (error?: unknown, result?: "missing") => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      unsubscribe();
      signal.removeEventListener("abort", onAbort);
      stopSignal?.removeEventListener("abort", onStop);
      if (resume) resume.onResume = undefined;
      if (error) reject(error);
      else resolve(result);
    };
    const onAbort = () => finish(new Error("Chat changed during send"));
    const onStop = () => {
      if (runId)
        ws.cancelRun(runId, (ack) => {
          if (ack.payload.found === false) finish(undefined, "missing");
        });
    };
    const timeout = setTimeout(
      () => finish(new Error("WebSocket ack timeout — connection may be down")),
      10_000,
    );
    if (signal.aborted) {
      onAbort();
      return;
    }
    if (resume)
      resume.onResume = ({ payload }) => {
        if (!runId || settled) return;
        const terminalIds = payload.replayedTerminalRunIds;
        if (Array.isArray(terminalIds) && terminalIds.includes(runId)) return;
        if (payload.activeRunId !== runId) {
          if (payload.gap)
            finish(
              new ChatReplySaveError(
                "连接恢复后未能确认回复已保存，请检查历史记录。",
              ),
            );
          else finish(undefined, "missing");
        } else if (stopSignal?.aborted) onStop();
      };
    signal.addEventListener("abort", onAbort, { once: true });
    stopSignal?.addEventListener("abort", onStop, { once: true });
    unsubscribe = ws.onEvent((event, seq, _replay, eventGeneration) => {
      if (settled || !runId || event.runId !== runId) return;
      if (seq !== undefined) {
        if (eventGeneration && eventGeneration !== generation) {
          generation = eventGeneration;
          lastSeq = 0;
        }
        if (seq <= lastSeq) return;
        lastSeq = seq;
      }
      try {
        onEvent(event);
        if (seq !== undefined && eventGeneration)
          ws.recordSessionCursor?.(
            request.canvasId ?? request.conversationId,
            request.sessionId,
            seq,
            eventGeneration,
          );
        if (event.type === "run.completed" || event.type === "run.canceled")
          finish();
        if (event.type === "run.failed") {
          finish(
            event.error.details?.errorCode === "reply_save_failed"
              ? new ChatReplySaveError(event.error.message)
              : new Error(event.type),
          );
        }
      } catch (error) {
        finish(error);
      }
    });
    try {
      ws.startRun(request, (ack) => {
        const id = ack.payload.runId;
        if (settled) {
          if (stopSignal?.aborted && typeof id === "string" && id)
            ws.cancelRun(id);
          return;
        }
        clearTimeout(timeout);
        if (ack.payload.code === "session_busy") {
          finish(
            new ChatSessionBusyError("此会话已有生成任务，请在完成后重试。"),
          );
          return;
        }
        if (typeof id !== "string" || !id) {
          finish(new Error("Run acknowledgement missing run ID"));
          return;
        }
        runId = id;
        if (resume) resume.runId = id;
        if (stopSignal?.aborted) onStop();
      });
    } catch (error) {
      finish(error);
    }
  });
}
