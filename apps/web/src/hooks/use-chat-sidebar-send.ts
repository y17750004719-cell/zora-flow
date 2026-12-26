import {
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { localMediaUrl } from "../lib/local-media-url";

import type {
  AgentEngineId,
  CanvasVisibleBounds,
  DraftMessage,
  ImageArtifact,
  ImageGenerationPreference,
  MessageMention,
  ModelInfo,
  QueuedMessage,
  StreamEvent,
  ThinkingEffort,
  VideoArtifact,
  VideoGenerationPreference,
} from "@zora/shared";
import type { ChatInputHandle } from "../components/chat-input";
import { buildChatDraft } from "../lib/chat-message-draft";
import { clientLogger } from "../lib/client-logger";
import {
  ChatReplySaveError,
  ChatSessionBusyError,
  type ChatStreamResume,
  runChatStream,
} from "../lib/run-chat-stream";
import { saveMessage } from "../lib/server-api";
import type { Message } from "./use-chat-sessions";
import type { ReadyAttachment } from "./use-image-attachments";
import type { MessageQueueAPI } from "./use-message-queue";
import { effectiveThinkingEffort } from "./use-thinking-effort";
import type { WebSocketHandle } from "./use-websocket";

type MessageUpdater = (
  sessionId: string,
  updater: (messages: Message[]) => Message[],
) => void;

type StreamApplier = (
  event: StreamEvent,
  assistantId: string,
  sessionId: string,
) => void;

type SendFailure = {
  message: QueuedMessage;
  sessionId: string;
  persisted: boolean;
  queued: boolean;
  codexFailure?: string;
  fallbackAccountId?: string;
  fallbackAccountLabel?: string;
};

export function useChatSidebarSend({
  messageQueue,
  beforeSend,
  getCanvasVisibleBounds,
  accessTokenRef,
  activeImageGenerationPreferenceRef,
  activeSessionIdRef,
  activeVideoGenerationPreferenceRef,
  agentModelRef,
  runnerRequestRef,
  switchToBuiltin,
  alternateAccount,
  resolveAlternateAccount,
  thinkingEffortRef,
  applyStreamEvent,
  autoTitleSession,
  canvasId,
  chatInputRef,
  clearComposerAttachments,
  onCanvasSync,
  onImageGenerated,
  onStreamEvent,
  onVideoGenerated,
  reloadMessages,
  setStreaming,
  showToast,
  streaming,
  updateSessionMessages,
  ws,
}: {
  messageQueue?: MessageQueueAPI;
  beforeSend?:
    | (() => Promise<void> | Promise<ReadonlyMap<string, string | null>>)
    | undefined;
  getCanvasVisibleBounds?: (() => CanvasVisibleBounds | undefined) | undefined;
  accessTokenRef: RefObject<string>;
  activeImageGenerationPreferenceRef: RefObject<
    ImageGenerationPreference | undefined
  >;
  activeSessionIdRef: RefObject<string | null>;
  activeVideoGenerationPreferenceRef: RefObject<
    VideoGenerationPreference | undefined
  >;
  agentModelRef: RefObject<string | null>;
  switchToBuiltin?: () => void;
  alternateAccount?: { id: string; label: string } | undefined;
  resolveAlternateAccount?:
    | ((id: string) => { id: string; label: string } | undefined)
    | undefined;
  runnerRequestRef?: RefObject<
    | {
        engine: AgentEngineId;
        model: string | undefined;
        effort: ThinkingEffort;
      }
    | undefined
  >;
  thinkingEffortRef?: RefObject<{
    selected: ThinkingEffort;
    models: readonly ModelInfo[];
    defaultModel: string | null;
  }>;
  applyStreamEvent: StreamApplier;
  autoTitleSession: (text: string) => void;
  canvasId: string;
  chatInputRef: RefObject<ChatInputHandle | null>;
  clearComposerAttachments: () => void;
  onCanvasSync?: (() => void) | undefined;
  onImageGenerated?: ((artifact: ImageArtifact) => void) | undefined;
  onStreamEvent?: ((event: StreamEvent, sessionId: string) => void) | undefined;
  onVideoGenerated?: ((artifact: VideoArtifact) => void) | undefined;
  reloadMessages?: (sessionId: string) => Promise<void>;
  setStreaming: (streaming: boolean) => void;
  showToast: (message: string, variant: "error") => void;
  streaming: boolean;
  updateSessionMessages: MessageUpdater;
  ws: WebSocketHandle;
}) {
  type ActiveSend = ChatStreamResume & {
    dispose: AbortController;
    stop: AbortController;
  };
  const inFlight = useRef<ActiveSend | null>(null);
  const activeSessionId = activeSessionIdRef.current;
  const [failure, setFailure] = useState<SendFailure | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: canvas/session changes dispose the previous send, including pending saves.
  useEffect(() => {
    setFailure(null);
    return () => {
      const attempt = inFlight.current;
      inFlight.current = null;
      attempt?.dispose.abort();
    };
  }, [canvasId, activeSessionId]);

  const stopActiveSend = useCallback(() => {
    const active = inFlight.current;
    active?.stop.abort();
    return Boolean(active);
  }, []);

  const handleSend = useCallback(
    async (
      text: string,
      attachmentsOverride?: ReadyAttachment[],
      mediaPreferenceOverride?: {
        image?: ImageGenerationPreference | undefined;
        video?: VideoGenerationPreference | undefined;
      },
      mentionsOverride?: MessageMention[],
      queuedMessage?: QueuedMessage,
      retry?: SendFailure,
      builtinFallback = false,
      accountOverride?: string,
    ) => {
      const currentSessionId = retry?.sessionId ?? activeSessionIdRef.current;
      if (streaming || inFlight.current || !currentSessionId || !ws.connected)
        return;
      const runner = builtinFallback
        ? {
            engine: "builtin" as const,
            model: undefined,
            effort: "default" as const,
          }
        : runnerRequestRef?.current;
      let codexFailure: string | undefined;
      let fallbackAccountId: string | undefined;
      let fallbackAccountLabel: string | undefined;
      const requestedModel =
        runner && runner.engine !== "builtin"
          ? runner.model
          : agentModelRef.current;
      const thinking = thinkingEffortRef?.current;
      const effort =
        runner && runner.engine !== "builtin"
          ? runner.effort
          : thinking
            ? effectiveThinkingEffort(
                thinking.selected,
                thinking.models?.find(
                  ({ id }) => id === (requestedModel ?? thinking.defaultModel),
                ),
              )
            : "default";
      const attempt = new AbortController();
      const active: ActiveSend = {
        dispose: attempt,
        stop: new AbortController(),
      };
      inFlight.current = active;
      if (queuedMessage)
        messageQueue?.updateStatus(queuedMessage.id, "sending");

      const currentImageGenerationPreference = mediaPreferenceOverride
        ? mediaPreferenceOverride.image
        : activeImageGenerationPreferenceRef.current;
      const currentVideoGenerationPreference = mediaPreferenceOverride
        ? mediaPreferenceOverride.video
        : activeVideoGenerationPreferenceRef.current;
      const inlineBlocks =
        queuedMessage?.contentBlocks ??
        (attachmentsOverride !== undefined || mentionsOverride !== undefined
          ? [
              ...(text ? [{ type: "text" as const, text }] : []),
              ...(mentionsOverride ?? []).map((mention) => ({
                type: "mention" as const,
                ...mention,
              })),
            ]
          : (chatInputRef.current?.getInlineBlocks() ?? []));
      const draft = buildChatDraft(
        text,
        inlineBlocks,
        queuedMessage?.attachments ??
          attachmentsOverride ??
          chatInputRef.current?.getReadyAttachments?.(),
      );
      let message: QueuedMessage = queuedMessage ?? {
        ...draft,
        id: crypto.randomUUID(),
        queuedAt: new Date(),
        status: "pending",
      };
      const queued = retry?.queued ?? Boolean(queuedMessage);
      let persisted = retry?.persisted ?? false;
      if (beforeSend) {
        try {
          const replacements = await beforeSend();
          if (replacements?.size) {
            const updated = draft.contentBlocks.map((block) => {
              if (block.type !== "image" || block.source !== "canvas-ref")
                return block;
              const id = replacements.get(block.assetId);
              if (id === null)
                throw new Error(
                  "所附图层画板没有可见图层，请移除附件或显示图层。",
                );
              return id
                ? { ...block, assetId: id, url: localMediaUrl("", id) }
                : block;
            });
            message = { ...message, ...buildChatDraft(draft.text, updated) };
          }
          if (attempt.signal.aborted) return;
        } catch (error) {
          if (!attempt.signal.aborted) {
            if (queued) {
              setFailure({
                message,
                sessionId: currentSessionId,
                persisted,
                queued,
              });
              messageQueue?.updateStatus(message.id, "failed");
            }
            showToast(
              error instanceof Error ? error.message : "画布保存失败，请重试。",
              "error",
            );
          }
          return;
        } finally {
          if (inFlight.current === active) inFlight.current = null;
        }
        if (attempt.signal.aborted) return;
        inFlight.current = active;
      }
      const {
        text: promptText,
        contentBlocks,
        attachments: currentAttachments,
        mentions: currentMentions,
      } = message;
      const userMsg = {
        id: `user-${message.id}`,
        role: "user" as const,
        pending: true,
        contentBlocks,
      };
      if (!queuedMessage) {
        clearComposerAttachments();
        chatInputRef.current?.clearInput();
      }
      if (!persisted) {
        updateSessionMessages(currentSessionId, (prev) =>
          prev.some((item) => item.id === userMsg.id)
            ? prev.map((item) =>
                item.id === userMsg.id ? { ...item, pending: true } : item,
              )
            : [...prev, userMsg],
        );
      }

      autoTitleSession(promptText);

      const assistantId = `assistant-${crypto.randomUUID()}`;
      updateSessionMessages(currentSessionId, (prev) => [
        ...prev,
        {
          id: assistantId,
          role: "assistant" as const,
          contentBlocks: [],
          startTime: Date.now(),
          pending: true,
        },
      ]);
      setStreaming(true);

      let onAbort = () => {};
      try {
        // Save before starting a run so a persistence failure cannot silently lose a prompt.
        // shortcut: a lost save response can duplicate history on manual retry; add server idempotency when supported.
        if (!persisted) {
          const aborted = new Promise<never>((_resolve, reject) => {
            onAbort = () => reject(new Error("Chat changed during send"));
            attempt.signal.addEventListener("abort", onAbort, { once: true });
          });

          const saved = await Promise.race([
            saveMessage(accessTokenRef.current, currentSessionId, {
              role: "user",
              content: promptText,
              contentBlocks,
            }),
            aborted,
          ]);
          persisted = true;
          if (saved?.message) {
            const savedId = saved.message.id;
            updateSessionMessages(currentSessionId, (prev) =>
              prev.flatMap((item) => {
                if (item.id !== userMsg.id) return [item];
                if (prev.some((message) => message.id === savedId)) return [];
                return [{ ...item, id: savedId, pending: false }];
              }),
            );
          }
        }
        if (active.stop.signal.aborted) {
          applyStreamEvent(
            {
              type: "run.canceled",
              runId: assistantId,
              timestamp: new Date().toISOString(),
            },
            assistantId,
            currentSessionId,
          );
          if (queuedMessage) messageQueue?.remove(queuedMessage.id);
          return;
        }
        const perf = {
          t0Send: performance.now(),
          gotFirstToken: false,
        };
        const canvasVisibleBounds = getCanvasVisibleBounds?.();
        const result = await runChatStream(
          ws,
          {
            sessionId: currentSessionId,
            conversationId: canvasId,
            prompt: promptText,
            canvasId,
            ...(canvasVisibleBounds ? { canvasVisibleBounds } : {}),
            accessToken: accessTokenRef.current,
            ...(currentAttachments.length > 0
              ? { attachments: currentAttachments }
              : {}),
            ...(currentMentions.length > 0
              ? { mentions: currentMentions }
              : {}),
            ...(currentImageGenerationPreference
              ? {
                  imageGenerationPreference: currentImageGenerationPreference,
                }
              : {}),
            ...(currentVideoGenerationPreference
              ? {
                  videoGenerationPreference: currentVideoGenerationPreference,
                }
              : {}),
            ...(runner ? { agentEngine: runner.engine } : {}),
            ...(runner?.engine !== "builtin" && accountOverride
              ? { agentAccountId: accountOverride }
              : {}),
            ...(requestedModel ? { model: requestedModel } : {}),
            ...(effort !== "default" ? { thinkingEffort: effort } : {}),
          },
          (event) => {
            if (
              event.type === "run.failed" &&
              (event.error.code === "agent_runner_rate_limited" ||
                event.error.code === "agent_runner_overloaded")
            ) {
              codexFailure = event.error.message;
              if (typeof event.error.details?.fallbackAccountId === "string")
                fallbackAccountId = event.error.details.fallbackAccountId;
              if (typeof event.error.details?.fallbackAccountLabel === "string")
                fallbackAccountLabel = event.error.details.fallbackAccountLabel;
            }
            if (!perf.gotFirstToken && event.type === "message.delta") {
              perf.gotFirstToken = true;
              clientLogger.debug("chat_first_token", {
                elapsedMs: performance.now() - perf.t0Send,
              });
            }
            applyStreamEvent(event, assistantId, currentSessionId);
            onStreamEvent?.(event, currentSessionId);
            if (event.type === "run.save_pending")
              showToast("回复暂未保存，正在重试。", "error");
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
              event.type === "run.failed" &&
              (requestedModel ?? "").includes("preview")
            ) {
              showToast(
                "当前 Preview 模型请求不稳定，建议切换模型后重试",
                "error",
              );
            }
          },
          attempt.signal,
          active.stop.signal,
          active,
        );
        if (result === "missing") {
          applyStreamEvent(
            {
              type: "run.completed",
              runId: assistantId,
              timestamp: new Date().toISOString(),
            },
            assistantId,
            currentSessionId,
          );
          updateSessionMessages(currentSessionId, (prev) =>
            prev
              .filter(
                (item) =>
                  item.id !== assistantId || item.contentBlocks.length > 0,
              )
              .map((item) =>
                item.id === assistantId ? { ...item, pending: false } : item,
              ),
          );
          void reloadMessages?.(currentSessionId);
        }
        if (queuedMessage) messageQueue?.remove(queuedMessage.id);
      } catch (error) {
        if (attempt.signal.aborted) return;
        if (!persisted && active.stop.signal.aborted) {
          updateSessionMessages(currentSessionId, (prev) =>
            prev.filter(
              (item) =>
                item.id !== assistantId &&
                (persisted || item.id !== userMsg.id),
            ),
          );
          if (queuedMessage) messageQueue?.remove(queuedMessage.id);
          return;
        }
        if (error instanceof ChatReplySaveError) {
          showToast(error.message, "error");
          if (queuedMessage) messageQueue?.remove(queuedMessage.id);
          return;
        }
        console.error("[chat] Send failed:", error);
        if (activeSessionIdRef.current === currentSessionId) {
          setFailure({
            message,
            sessionId: currentSessionId,
            persisted,
            queued,
            ...(codexFailure ? { codexFailure } : {}),
            ...(fallbackAccountId ? { fallbackAccountId } : {}),
            ...(fallbackAccountLabel ? { fallbackAccountLabel } : {}),
          });
          if (queued) messageQueue?.updateStatus(message.id, "failed");
          showToast(
            error instanceof ChatSessionBusyError
              ? error.message
              : (codexFailure ?? "Message failed. Queue paused."),
            "error",
          );
        }
        if (error instanceof ChatSessionBusyError) {
          updateSessionMessages(currentSessionId, (prev) =>
            prev.filter((item) => item.id !== assistantId),
          );
          return;
        }
        updateSessionMessages(currentSessionId, (prev) =>
          prev.map((message) => {
            if (
              message.id !== assistantId ||
              message.contentBlocks.some((block) => block.type === "text")
            ) {
              return message;
            }
            return {
              ...message,
              contentBlocks: [
                ...message.contentBlocks,
                { type: "text" as const, text: "Failed to get response." },
              ],
            };
          }),
        );
      } finally {
        attempt.signal.removeEventListener("abort", onAbort);
        updateSessionMessages(currentSessionId, (prev) =>
          prev.map((item) =>
            item.pending && (item.id === assistantId || item.id === userMsg.id)
              ? { ...item, pending: false }
              : item,
          ),
        );
        if (inFlight.current === active) {
          inFlight.current = null;
          setStreaming(false);
        }
      }
    },
    [
      messageQueue,
      beforeSend,
      getCanvasVisibleBounds,
      accessTokenRef,
      activeImageGenerationPreferenceRef,
      activeSessionIdRef,
      activeVideoGenerationPreferenceRef,
      agentModelRef,
      runnerRequestRef,
      thinkingEffortRef,
      applyStreamEvent,
      autoTitleSession,
      canvasId,
      chatInputRef,
      clearComposerAttachments,
      onCanvasSync,
      onImageGenerated,
      onStreamEvent,
      onVideoGenerated,
      reloadMessages,
      setStreaming,
      showToast,
      streaming,
      updateSessionMessages,
      ws,
    ],
  );

  const retryQueue = useCallback(() => {
    if (
      !failure ||
      streaming ||
      inFlight.current ||
      !ws.connected ||
      activeSessionIdRef.current !== failure.sessionId
    )
      return;
    setFailure(null);
    void handleSend(
      failure.message.text,
      undefined,
      undefined,
      undefined,
      failure.message,
      failure,
    );
  }, [failure, streaming, ws.connected, activeSessionIdRef, handleSend]);

  const continueWithBuiltin = useCallback(() => {
    if (
      !failure?.codexFailure ||
      streaming ||
      inFlight.current ||
      !ws.connected ||
      activeSessionIdRef.current !== failure.sessionId
    )
      return;
    const thinking = thinkingEffortRef?.current;
    if (!agentModelRef.current && !thinking?.defaultModel) {
      showToast("没有可用的 Zora 内置模型，请先在设置中配置。", "error");
      return;
    }
    switchToBuiltin?.();
    setFailure(null);
    void handleSend(
      failure.message.text,
      undefined,
      undefined,
      undefined,
      failure.message,
      failure,
      true,
    );
  }, [
    activeSessionIdRef,
    agentModelRef,
    failure,
    handleSend,
    showToast,
    streaming,
    switchToBuiltin,
    thinkingEffortRef,
    ws.connected,
  ]);

  const chosenAlternate = failure?.fallbackAccountId
    ? resolveAlternateAccount?.(failure.fallbackAccountId)
    : alternateAccount;
  const continueWithAccount = useCallback(() => {
    if (
      !failure?.codexFailure ||
      !chosenAlternate ||
      streaming ||
      inFlight.current ||
      !ws.connected ||
      activeSessionIdRef.current !== failure.sessionId
    )
      return;
    setFailure(null);
    void handleSend(
      failure.message.text,
      undefined,
      undefined,
      undefined,
      failure.message,
      failure,
      false,
      chosenAlternate.id,
    );
  }, [
    failure,
    chosenAlternate,
    streaming,
    ws.connected,
    activeSessionIdRef,
    handleSend,
  ]);

  const skipQueue = useCallback(() => {
    if (failure?.queued) messageQueue?.remove(failure.message.id);
    setFailure(null);
  }, [failure, messageQueue]);

  const clearQueue = useCallback(() => {
    messageQueue?.clear();
    setFailure(null);
  }, [messageQueue]);

  const pauseResumedQueue = useCallback(
    (draft: DraftMessage) => {
      const sessionId = activeSessionIdRef.current;
      if (!sessionId || inFlight.current) return;
      setFailure({
        message: {
          ...draft,
          id: crypto.randomUUID(),
          queuedAt: new Date(),
          status: "failed",
        },
        sessionId,
        persisted: true,
        queued: false,
      });
      showToast("Message failed. Queue paused.", "error");
    },
    [activeSessionIdRef, showToast],
  );
  const getActiveSend = useCallback(() => inFlight.current, []);

  useEffect(() => {
    if (
      failure?.queued &&
      !messageQueue?.queue.some((message) => message.id === failure.message.id)
    )
      setFailure(null);
    if (
      failure ||
      streaming ||
      inFlight.current ||
      !ws.connected ||
      !messageQueue
    )
      return;
    if (
      messageQueue.queue.some(
        (message) =>
          message.status === "failed" || message.status === "sending",
      )
    )
      return;
    const next = messageQueue.queue[0];
    if (next) void handleSend(next.text, undefined, undefined, undefined, next);
  }, [failure, streaming, ws.connected, messageQueue, handleSend]);

  return {
    handleSend,
    stopActiveSend,
    pauseResumedQueue,
    getActiveSend,
    queueRecovery: {
      paused: Boolean(failure),
      ...(failure?.codexFailure
        ? {
            codexFailure: failure.codexFailure,
            continueWithBuiltin,
            ...(chosenAlternate
              ? {
                  alternateAccountLabel:
                    failure.fallbackAccountLabel ?? chosenAlternate.label,
                  continueWithAccount,
                }
              : {}),
            hasBuiltinModel: Boolean(
              agentModelRef.current || thinkingEffortRef?.current?.defaultModel,
            ),
          }
        : {}),
      retry: retryQueue,
      skip: skipQueue,
      clear: clearQueue,
    },
  };
}
