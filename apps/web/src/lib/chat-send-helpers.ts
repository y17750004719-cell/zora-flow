"use client";
import { supportsAgentNativeImageGeneration } from "@zora/shared";
import type { RefObject } from "react";

import type {
  AgentEngineId,
  CanvasVisibleBounds,
  ImageArtifact,
  ImageGenerationPreference,
  MessageMention,
  ModelInfo,
  QueuedMessage,
  RunCreateRequest,
  StreamEvent,
  ThinkingEffort,
  VideoArtifact,
  VideoGenerationPreference,
} from "@zora/shared";
import type { ChatInputHandle } from "../components/chat-input";
import type { Message } from "../hooks/use-chat-sessions";
import type { ReadyAttachment } from "../hooks/use-image-attachments";
import type { MessageQueueAPI } from "../hooks/use-message-queue";
import type { WebSocketHandle } from "../hooks/use-websocket";
import type { ChatStreamResume } from "./run-chat-stream";

type MessageUpdater = (
  sessionId: string,
  updater: (messages: Message[]) => Message[],
) => void;

type StreamApplier = (
  event: StreamEvent,
  assistantId: string,
  sessionId: string,
) => void;

export type SendFailure = {
  message: QueuedMessage;
  sessionId: string;
  persisted: boolean;
  queued: boolean;
  codexFailure?: string;
  fallbackAccountId?: string;
  fallbackAccountLabel?: string;
};

export type ChatSidebarSendOptions = {
  messageQueue?: MessageQueueAPI | undefined;
  beforeSend?:
    | (() => Promise<void> | Promise<ReadonlyMap<string, string | null>>)
    | undefined;
  getCanvasVisibleBounds?: (() => CanvasVisibleBounds | undefined) | undefined;
  getActiveDesignDocument?:
    | (() => RunCreateRequest["activeDesignDocument"])
    | undefined;
  accessTokenRef: RefObject<string>;
  activeImageGenerationPreferenceRef: RefObject<
    ImageGenerationPreference | undefined
  >;
  activeSessionIdRef: RefObject<string | null>;
  activeVideoGenerationPreferenceRef: RefObject<
    VideoGenerationPreference | undefined
  >;
  agentModelRef: RefObject<string | null>;
  switchToBuiltin?: (() => void) | undefined;
  alternateAccount?: { id: string; label: string } | undefined;
  resolveAlternateAccount?:
    | ((id: string) => { id: string; label: string } | undefined)
    | undefined;
  runnerRequestRef?:
    | RefObject<
        | {
            engine: AgentEngineId;
            model: string | undefined;
            effort: ThinkingEffort;
          }
        | undefined
      >
    | undefined;
  thinkingEffortRef?:
    | RefObject<{
        selected: ThinkingEffort;
        models: readonly ModelInfo[];
        defaultModel: string | null;
      }>
    | undefined;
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
};
export type ActiveSend = ChatStreamResume & {
  dispose: AbortController;
  stop: AbortController;
};
export type SendHandler = (
  text: string,
  attachmentsOverride?: ReadyAttachment[],
  mediaPreferenceOverride?: {
    image?: ImageGenerationPreference | undefined;
    video?: VideoGenerationPreference | undefined;
  },
  mentionsOverride?: MessageMention[],
  queuedMessage?: QueuedMessage,
  retry?: SendFailure,
  builtinFallback?: boolean,
  accountOverride?: string,
) => Promise<void>;

import { effectiveThinkingEffort } from "../hooks/use-thinking-effort";

export function resolveSendExecutionConfig({
  builtinFallback,
  runnerRequestRef,
  agentModelRef,
  thinkingEffortRef,
}: Pick<
  ChatSidebarSendOptions,
  "runnerRequestRef" | "agentModelRef" | "thinkingEffortRef"
> & { builtinFallback: boolean }) {
  const runner = builtinFallback
    ? {
        engine: "builtin" as const,
        model: undefined,
        effort: "default" as const,
      }
    : runnerRequestRef?.current;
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
  return { runner, requestedModel, effort };
}

import { buildChatDraft } from "./chat-message-draft";
export function prepareSendMessage({
  text,
  queuedMessage,
  attachmentsOverride,
  mentionsOverride,
  chatInputRef,
}: Pick<ChatSidebarSendOptions, "chatInputRef"> & {
  text: string;
  queuedMessage?: QueuedMessage | undefined;
  attachmentsOverride?: ReadyAttachment[] | undefined;
  mentionsOverride?: MessageMention[] | undefined;
}) {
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
  const message: QueuedMessage = queuedMessage ?? {
    ...draft,
    id: crypto.randomUUID(),
    queuedAt: new Date(),
    status: "pending",
  };
  return { draft, message };
}

export function buildRunStreamRequest({
  currentSessionId,
  canvasId,
  promptText,
  canvasVisibleBounds,
  activeDesignDocument,
  accessToken,
  currentAttachments,
  currentMentions,
  currentImageGenerationPreference,
  currentVideoGenerationPreference,
  runner,
  accountOverride,
  requestedModel,
  effort,
}: {
  currentSessionId: string;
  canvasId: string;
  promptText: string;
  canvasVisibleBounds?: CanvasVisibleBounds | undefined;
  activeDesignDocument?: RunCreateRequest["activeDesignDocument"];
  accessToken: string;
  currentAttachments: QueuedMessage["attachments"];
  currentMentions: QueuedMessage["mentions"];
  currentImageGenerationPreference?: ImageGenerationPreference | undefined;
  currentVideoGenerationPreference?: VideoGenerationPreference | undefined;
  runner: ReturnType<typeof resolveSendExecutionConfig>["runner"];
  accountOverride?: string | undefined;
  requestedModel: string | null | undefined;
  effort: ThinkingEffort;
}): RunCreateRequest {
  return {
    sessionId: currentSessionId,
    conversationId: canvasId,
    prompt: promptText,
    canvasId,
    ...(canvasVisibleBounds ? { canvasVisibleBounds } : {}),
    ...(activeDesignDocument ? { activeDesignDocument } : {}),
    accessToken: accessToken,
    ...(currentAttachments.length > 0
      ? { attachments: currentAttachments }
      : {}),
    ...(currentMentions.length > 0 ? { mentions: currentMentions } : {}),
    ...(currentImageGenerationPreference &&
    (currentImageGenerationPreference.mode !== "agent-native" ||
      supportsAgentNativeImageGeneration(runner?.engine))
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
  };
}

import { clientLogger } from "./client-logger";
export function createSendStreamEventHandler({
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
}: Pick<
  ChatSidebarSendOptions,
  | "applyStreamEvent"
  | "onStreamEvent"
  | "showToast"
  | "onImageGenerated"
  | "onVideoGenerated"
  | "onCanvasSync"
> & {
  assistantId: string;
  currentSessionId: string;
  requestedModel: string | null | undefined;
  failureDetails: {
    codexFailure?: string;
    fallbackAccountId?: string;
    fallbackAccountLabel?: string;
  };
}) {
  const perf = { t0Send: performance.now(), gotFirstToken: false };
  return (event: StreamEvent) => {
    if (
      event.type === "run.failed" &&
      (event.error.code === "agent_runner_rate_limited" ||
        event.error.code === "agent_runner_overloaded")
    ) {
      failureDetails.codexFailure = event.error.message;
      if (typeof event.error.details?.fallbackAccountId === "string")
        failureDetails.fallbackAccountId =
          event.error.details.fallbackAccountId;
      if (typeof event.error.details?.fallbackAccountLabel === "string")
        failureDetails.fallbackAccountLabel =
          event.error.details.fallbackAccountLabel;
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
      typeof (event.output as Record<string, unknown>).elementId === "string";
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
      showToast("当前 Preview 模型请求不稳定，建议切换模型后重试", "error");
    }
  };
}
