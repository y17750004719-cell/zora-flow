import { useCallback, useEffect, useRef } from "react";

import type { ImageArtifact, StreamEvent, VideoArtifact } from "@zora/shared";
import type { ChatStreamResume } from "../lib/run-chat-stream";
import type { Message } from "./use-chat-sessions";
import type { WebSocketHandle } from "./use-websocket";

type ResumedRun = {
  runId: string;
  sessionId: string;
  lastSeq: number;
  generation?: string;
};

type MessageUpdater = (
  sessionId: string,
  updater: (messages: Message[]) => Message[],
) => void;

export function useChatSidebarReconnect({
  getActiveSend,
  onRunFailed,
  activeSessionIdRef,
  applyStreamEvent,
  canvasId,
  initialPrompt,
  initialPromptSent,
  onCanvasSync,
  onImageGenerated,
  onStreamEvent,
  onPendingQuestions,
  onVideoGenerated,
  reloadMessages,
  messagesLoading,
  sessionsLoading,
  setStreaming,
  updateSessionMessages,
  ws,
}: {
  getActiveSend?: () => ChatStreamResume | null;
  onRunFailed?: () => void;
  activeSessionIdRef: React.RefObject<string | null>;
  applyStreamEvent: (
    event: StreamEvent,
    assistantId: string,
    sessionId: string,
  ) => void;
  canvasId: string;
  initialPrompt?: string | undefined;
  initialPromptSent: React.RefObject<boolean>;
  onCanvasSync: (() => void) | undefined;
  onImageGenerated: ((artifact: ImageArtifact) => void) | undefined;
  onStreamEvent: ((event: StreamEvent, sessionId: string) => void) | undefined;
  onPendingQuestions?: (
    pending: unknown,
    runId: unknown,
    sessionId: string,
  ) => void;
  onVideoGenerated: ((artifact: VideoArtifact) => void) | undefined;
  reloadMessages: (sessionId: string, messageId?: string) => Promise<void>;
  messagesLoading?: boolean;
  sessionsLoading: boolean;
  setStreaming: (streaming: boolean) => void;
  updateSessionMessages: MessageUpdater;
  ws: WebSocketHandle;
}) {
  const resumeScope = useRef<object | null>(null);
  const resumeUnsubscribe = useRef(() => {});
  const resumedRuns = useRef(new Map<string, ResumedRun>());
  const activeSessionId = activeSessionIdRef.current;
  // biome-ignore lint/correctness/useExhaustiveDependencies: cached resumes are scoped to one canvas.
  useEffect(() => {
    const runs = resumedRuns.current;
    return () => runs.clear();
  }, [canvasId]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: resumed listeners belong to one canvas/session.
  useEffect(
    () => () => {
      resumeScope.current = null;
      resumeUnsubscribe.current();
    },
    [canvasId, activeSessionId],
  );

  useEffect(() => {
    if (!ws.connected || sessionsLoading || messagesLoading) {
      if (!ws.connected) {
        resumeScope.current = null;
        resumeUnsubscribe.current();
      }
      return;
    }
    if (resumeScope.current || !activeSessionId) return;
    if (initialPrompt && !initialPromptSent.current) return;
    const sessionId = activeSessionId;
    const scope = {};
    resumeScope.current = scope;

    void (async () => {
      await reloadMessages(sessionId);
      if (resumeScope.current !== scope) return;
      const localSend = getActiveSend?.();
      const knownRunId =
        localSend?.runId ?? resumedRuns.current.get(sessionId)?.runId;
      ws.resumeCanvas(
        canvasId,
        (ack) => {
          if (resumeScope.current !== scope) return;
          onPendingQuestions?.(
            ack.payload.pendingQuestions,
            ack.payload.activeRunId,
            sessionId,
          );
          if (ack.payload.gap) void reloadMessages(sessionId);
          const currentSend = getActiveSend?.();
          if (currentSend || localSend) {
            if (currentSend === localSend) currentSend?.onResume?.(ack);
            return;
          }
          const {
            activeRunId,
            activeRunStartedAt,
            activeSessionId: runSessionId,
            replayedTerminalRunIds,
          } = ack.payload;
          const previous = resumedRuns.current.get(sessionId);
          const replayingTerminal =
            previous &&
            Array.isArray(replayedTerminalRunIds) &&
            replayedTerminalRunIds.includes(previous.runId);
          const runId = replayingTerminal
            ? previous.runId
            : typeof activeRunId === "string" &&
                (!runSessionId || runSessionId === sessionId)
              ? activeRunId
              : null;
          if (previous && previous.runId !== runId && !ack.payload.gap) {
            resumedRuns.current.delete(sessionId);
            updateSessionMessages(sessionId, (messages) =>
              messages.filter(
                (message) => message.id !== `resumed_${previous.runId}`,
              ),
            );
            void reloadMessages(sessionId);
          }
          if (!runId) {
            setStreaming(false);
            return;
          }

          const run =
            previous?.runId === runId
              ? previous
              : { runId, sessionId, lastSeq: 0 };
          resumedRuns.current.set(sessionId, run);
          setStreaming(true);
          const assistantId = `resumed_${runId}`;
          updateSessionMessages(sessionId, (prev) => {
            if (prev.some((message) => message.id === assistantId)) return prev;
            run.lastSeq = 0;
            return [
              ...prev,
              {
                id: assistantId,
                clientKey: assistantId,
                role: "assistant",
                contentBlocks: [],
                startTime:
                  typeof activeRunStartedAt === "number" &&
                  Number.isFinite(activeRunStartedAt)
                    ? activeRunStartedAt
                    : Date.now(),
                pending: true,
              },
            ];
          });

          const unsub = ws.onEvent((event, seq, _replay, generation) => {
            if (event.runId !== runId) return;
            if (seq !== undefined) {
              if (generation && run.generation !== generation) {
                run.generation = generation;
                run.lastSeq = 0;
              }
              if (seq <= run.lastSeq) return;
              run.lastSeq = seq;
            }
            applyStreamEvent(event, assistantId, sessionId);
            if (seq !== undefined && generation)
              ws.recordSessionCursor?.(canvasId, sessionId, seq, generation);
            onStreamEvent?.(event, sessionId);

            const backendInserted =
              event.type === "tool.completed" &&
              event.output &&
              typeof (event.output as Record<string, unknown>).elementId ===
                "string";
            if (
              event.type === "tool.completed" &&
              event.artifacts &&
              event.toolName !== "screenshot_canvas" &&
              !backendInserted
            ) {
              for (const artifact of event.artifacts) {
                if (artifact.type === "image") onImageGenerated?.(artifact);
                if (artifact.type === "video") onVideoGenerated?.(artifact);
              }
            }
            if (event.type === "canvas.sync") onCanvasSync?.();

            if (
              event.type === "run.completed" ||
              event.type === "run.failed" ||
              event.type === "run.canceled"
            ) {
              if (
                event.type === "run.failed" &&
                event.error.details?.errorCode !== "reply_save_failed"
              )
                onRunFailed?.();
              if (ack.payload.gap && event.assistantMessageId)
                void reloadMessages(sessionId, event.assistantMessageId);
              resumedRuns.current.delete(sessionId);
              updateSessionMessages(sessionId, (messages) =>
                messages.map((message) =>
                  message.id === assistantId
                    ? { ...message, pending: false }
                    : message,
                ),
              );
              setStreaming(false);
              unsub();
              resumeUnsubscribe.current = () => {};
            }
          });
          resumeUnsubscribe.current = unsub;
        },
        sessionId,
        ...(knownRunId ? ([knownRunId] as const) : []),
      );
    })();
  }, [
    getActiveSend,
    onRunFailed,
    activeSessionId,
    applyStreamEvent,
    canvasId,
    initialPrompt,
    initialPromptSent,
    onCanvasSync,
    onImageGenerated,
    onStreamEvent,
    onPendingQuestions,
    onVideoGenerated,
    reloadMessages,
    messagesLoading,
    sessionsLoading,
    setStreaming,
    updateSessionMessages,
    ws,
  ]);

  return useCallback(() => {
    const sessionId = activeSessionIdRef.current;
    if (!sessionId) return;
    const run = resumedRuns.current.get(sessionId);
    if (!run) return;
    ws.cancelRun(run.runId, (ack) => {
      if (
        ack.payload.found !== false ||
        resumedRuns.current.get(sessionId) !== run
      )
        return;
      resumedRuns.current.delete(sessionId);
      if (activeSessionIdRef.current === sessionId) {
        resumeUnsubscribe.current();
        setStreaming(false);
      }
      updateSessionMessages(run.sessionId, (messages) =>
        messages.filter((message) => message.id !== `resumed_${run.runId}`),
      );
      void reloadMessages(run.sessionId);
    });
  }, [
    activeSessionIdRef,
    reloadMessages,
    setStreaming,
    updateSessionMessages,
    ws,
  ]);
}
