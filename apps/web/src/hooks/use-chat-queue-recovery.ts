"use client";
import type { DraftMessage } from "@zora/shared";
import {
  type Dispatch,
  type RefObject,
  type SetStateAction,
  useCallback,
  useEffect,
} from "react";
import type {
  ActiveSend,
  ChatSidebarSendOptions,
  SendFailure,
  SendHandler,
} from "../lib/chat-send-helpers";

type QueueOptions = Pick<
  ChatSidebarSendOptions,
  | "messageQueue"
  | "activeSessionIdRef"
  | "agentModelRef"
  | "switchToBuiltin"
  | "alternateAccount"
  | "resolveAlternateAccount"
  | "thinkingEffortRef"
  | "showToast"
  | "streaming"
  | "ws"
> & {
  inFlight: RefObject<ActiveSend | null>;
  failure: SendFailure | null;
  setFailure: Dispatch<SetStateAction<SendFailure | null>>;
  handleSend: SendHandler;
};
export function useChatQueueRecovery({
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
}: QueueOptions) {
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
  }, [
    failure,
    streaming,
    ws.connected,
    activeSessionIdRef,
    handleSend,
    inFlight,
    setFailure,
  ]);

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
    inFlight,
    setFailure,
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
    inFlight,
    setFailure,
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
  }, [failure, messageQueue, setFailure]);

  const clearQueue = useCallback(() => {
    messageQueue?.clear();
    setFailure(null);
  }, [messageQueue, setFailure]);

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
    [activeSessionIdRef, showToast, inFlight, setFailure],
  );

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
  }, [
    failure,
    streaming,
    ws.connected,
    messageQueue,
    handleSend,
    inFlight,
    setFailure,
  ]);

  return {
    pauseResumedQueue,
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
