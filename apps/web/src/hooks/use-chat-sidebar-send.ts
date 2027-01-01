"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  type ActiveSend,
  type ChatSidebarSendOptions,
  type SendFailure,
  buildRunStreamRequest,
  createSendStreamEventHandler,
  prepareSendMessage,
  resolveSendExecutionConfig,
} from "../lib/chat-send-helpers";
import { localMediaUrl } from "../lib/local-media-url";
import { useChatQueueRecovery } from "./use-chat-queue-recovery";

import type {
  ImageGenerationPreference,
  MessageMention,
  QueuedMessage,
  VideoGenerationPreference,
} from "@zora/shared";
import { buildChatDraft } from "../lib/chat-message-draft";
import {
  ChatReplySaveError,
  ChatSessionBusyError,
  runChatStream,
} from "../lib/run-chat-stream";
import { saveMessage } from "../lib/server-api";
import type { ReadyAttachment } from "./use-image-attachments";

export function useChatSidebarSend({
  messageQueue,
  beforeSend,
  getActiveDesignDocument,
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
}: ChatSidebarSendOptions) {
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
      const { runner, requestedModel, effort } = resolveSendExecutionConfig({
        builtinFallback,
        runnerRequestRef,
        agentModelRef,
        thinkingEffortRef,
      });
      const failureDetails: {
        codexFailure?: string;
        fallbackAccountId?: string;
        fallbackAccountLabel?: string;
      } = {};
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
      const prepared = prepareSendMessage({
        text,
        queuedMessage,
        attachmentsOverride,
        mentionsOverride,
        chatInputRef,
      });
      const { draft } = prepared;
      let { message } = prepared;
      const queued = retry?.queued ?? Boolean(queuedMessage);
      let persisted = retry?.persisted ?? false;
      let activeDesignDocument: ReturnType<
        NonNullable<typeof getActiveDesignDocument>
      >;
      if (beforeSend || getActiveDesignDocument) {
        try {
          const replacements = beforeSend ? await beforeSend() : undefined;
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
          activeDesignDocument = getActiveDesignDocument?.();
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
          clientKey: assistantId,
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
        const result = await runChatStream(
          ws,
          buildRunStreamRequest({
            currentSessionId,
            canvasId,
            promptText,
            canvasVisibleBounds: getCanvasVisibleBounds?.(),
            activeDesignDocument,
            accessToken: accessTokenRef.current,
            currentAttachments,
            currentMentions,
            currentImageGenerationPreference,
            currentVideoGenerationPreference,
            runner,
            accountOverride,
            requestedModel,
            effort,
          }),
          createSendStreamEventHandler({
            applyStreamEvent,
            onStreamEvent,
            showToast,
            onImageGenerated,
            onVideoGenerated,
            onCanvasSync,
            assistantId,
            currentSessionId,
            requestedModel,
            failureDetails,
          }),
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
            ...(failureDetails.codexFailure
              ? { codexFailure: failureDetails.codexFailure }
              : {}),
            ...(failureDetails.fallbackAccountId
              ? { fallbackAccountId: failureDetails.fallbackAccountId }
              : {}),
            ...(failureDetails.fallbackAccountLabel
              ? { fallbackAccountLabel: failureDetails.fallbackAccountLabel }
              : {}),
          });
          if (queued) messageQueue?.updateStatus(message.id, "failed");
          showToast(
            error instanceof ChatSessionBusyError
              ? error.message
              : (failureDetails.codexFailure ??
                  "Message failed. Queue paused."),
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
      getActiveDesignDocument,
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

  const getActiveSend = useCallback(() => inFlight.current, []);
  const { pauseResumedQueue, queueRecovery } = useChatQueueRecovery({
    messageQueue,
    activeSessionIdRef,
    agentModelRef,
    switchToBuiltin,
    alternateAccount,
    resolveAlternateAccount,
    thinkingEffortRef,
    showToast,
    streaming,
    ws,
    inFlight,
    failure,
    setFailure,
    handleSend,
  });
  return {
    handleSend,
    stopActiveSend,
    pauseResumedQueue,
    getActiveSend,
    queueRecovery,
  };
}
