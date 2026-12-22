"use client";
import type { AddWebImageToCanvas } from "@/components/chat/chat-canvas-actions-context";

import { useCallback, useEffect, useRef, useState } from "react";

import {
  parseStoredImagePreference,
  parseStoredVideoPreference,
} from "@zora/shared";
import type {
  CanvasVisibleBounds,
  ImageArtifact,
  ImageGenerationPreference,
  StreamEvent,
  ToolBlock,
  VideoArtifact,
  VideoGenerationPreference,
} from "@zora/shared";
import {
  normalizeAgentModelValue,
  useAgentModel,
} from "../hooks/use-agent-model";
import { useBreakpoint } from "../hooks/use-breakpoint";
import { useChatSessions } from "../hooks/use-chat-sessions";
import { useChatSidebarReconnect } from "../hooks/use-chat-sidebar-reconnect";
import { useChatSidebarResources } from "../hooks/use-chat-sidebar-resources";
import { useChatSidebarSend } from "../hooks/use-chat-sidebar-send";
import { useChatStream } from "../hooks/use-chat-stream";
import {
  INITIAL_AGENT_MODEL_KEY,
  INITIAL_ATTACHMENTS_KEY,
  INITIAL_IMAGE_GENERATION_PREFERENCE_KEY,
  INITIAL_VIDEO_GENERATION_PREFERENCE_KEY,
} from "../hooks/use-create-project";
import type { ReadyAttachment } from "../hooks/use-image-attachments";
import { useImageModelPreference } from "../hooks/use-image-model-preference";
import { useJobFallbackPolling } from "../hooks/use-job-fallback-polling";
import { useMessageQueue } from "../hooks/use-message-queue";
import { useSessionStats } from "../hooks/use-session-stats";
import { useSidebarResize } from "../hooks/use-sidebar-resize";
import {
  effectiveThinkingEffort,
  useThinkingEffort,
} from "../hooks/use-thinking-effort";
import { useVideoModelPreference } from "../hooks/use-video-model-preference";
import type { WebSocketHandle } from "../hooks/use-websocket";
import type { CanvasSelectedElement } from "../lib/canvas-transform";
import { buildChatDraft } from "../lib/chat-message-draft";
import { formatJobError } from "../lib/format-job-error";
import type { CanvasImageItem } from "./canvas-image-picker";
import { ChatSidebarLayout } from "./chat-sidebar-layout";
import { ChatSidebarPanel } from "./chat-sidebar-panel";
import { useToast } from "./toast";

type ChatSidebarProps = {
  accessToken: string;
  addedWebImages?: ReadonlySet<string> | undefined;
  onAddWebImageToCanvas?: AddWebImageToCanvas | undefined;
  canvasId: string;
  open: boolean;
  onToggle: () => void;
  onAgentBusyChange?: (busy: boolean) => void;
  onImageGenerated?: (artifact: ImageArtifact) => void | Promise<void>;
  onVideoGenerated?: (artifact: VideoArtifact) => void | Promise<void>;
  getCanvasVisibleBounds?: (() => CanvasVisibleBounds | undefined) | undefined;
  beforeSend?: () =>
    | Promise<void>
    | Promise<ReadonlyMap<string, string | null>>;
  selectedCanvasImageIds?: string[];
  onCanvasSync?: () => void | Promise<void>;
  /** Called for every stream event. */
  onStreamEvent?: (event: StreamEvent) => void;
  initialPrompt?: string | undefined;
  initialSessionId?: string | undefined;
  onSessionChange?: (sessionId: string) => void;
  onRequestCanvasImages?: () => CanvasImageItem[];
  ws: WebSocketHandle;
  selectedCanvasElements?: CanvasSelectedElement[];
  onWidthChange?: (width: number) => void;
  initialCatalogTimeoutMs?: number;
};

function useLatestRef<T>(value: T) {
  const ref = useRef(value);
  ref.current = value;
  return ref;
}

function patchJobToolOutput(
  block: ToolBlock,
  output: ToolBlock["output"],
  outputSummary: string,
): ToolBlock {
  return {
    ...block,
    status: "completed",
    output: { ...block.output, ...output },
    outputSummary,
  };
}

export function ChatSidebar({
  accessToken,
  addedWebImages,
  onAddWebImageToCanvas,
  canvasId,
  open,
  onToggle,
  onAgentBusyChange,
  onImageGenerated,
  onVideoGenerated,
  getCanvasVisibleBounds,
  beforeSend,
  selectedCanvasImageIds,
  onCanvasSync,
  onStreamEvent,
  initialPrompt,
  initialSessionId,
  onSessionChange,
  onRequestCanvasImages,
  ws,
  selectedCanvasElements,
  onWidthChange,
  initialCatalogTimeoutMs = 10_000,
}: ChatSidebarProps) {
  const breakpoint = useBreakpoint();

  // ── Session & message management (extracted hook with LRU cache) ──
  const {
    sessions,
    activeSessionId,
    activeSessionIdRef,
    messages,
    messagesRef,
    sessionsLoading,
    messagesLoading,
    hasOlder,
    olderLoading,
    olderError,
    loadOlder,
    streaming,
    setStreaming,
    updateSessionMessages,
    handleSelectSession,
    handleNewChat,
    handleDeleteSession,
    autoTitleSession,
    reloadMessages,
    accessTokenRef,
  } = useChatSessions({
    canvasId,
    accessToken,
    initialSessionId,
    onSessionChange,
  });
  const messageQueue = useMessageQueue(`${canvasId}:${activeSessionId ?? ""}`);
  const { stats: sessionStats, applyEvent: applyStatsEvent } = useSessionStats(
    activeSessionId,
    accessToken,
    ws.connected,
  );

  // ── Stream event handler (extracted hook, shared between send & reconnect) ──
  const { applyStreamEvent } = useChatStream(updateSessionMessages);

  const chatInputRef = useRef<import("./chat-input").ChatInputHandle>(null);

  const initialPromptSent = useRef(false);
  const [initialSendIssue, setInitialSendIssue] = useState<string | null>(null);
  const [initialCatalogTimedOut, setInitialCatalogTimedOut] = useState(false);
  const initialPayloadRef = useRef<{
    attachments: ReadyAttachment[];
    imagePreference?: ImageGenerationPreference;
    videoPreference?: VideoGenerationPreference;
    agentModel?: string;
  } | null>(null);
  if (initialPayloadRef.current === null) {
    try {
      const attachments = sessionStorage.getItem(INITIAL_ATTACHMENTS_KEY);
      const imagePreference = parseStoredImagePreference(
        sessionStorage.getItem(INITIAL_IMAGE_GENERATION_PREFERENCE_KEY),
      );
      const videoPreference = parseStoredVideoPreference(
        sessionStorage.getItem(INITIAL_VIDEO_GENERATION_PREFERENCE_KEY),
      );
      const agentModel = sessionStorage.getItem(INITIAL_AGENT_MODEL_KEY);
      initialPayloadRef.current = {
        attachments: attachments
          ? (JSON.parse(attachments) as ReadyAttachment[])
          : [],
        ...(imagePreference ? { imagePreference } : {}),
        ...(videoPreference ? { videoPreference } : {}),
        ...(agentModel ? { agentModel } : {}),
      };
    } catch {
      initialPayloadRef.current = { attachments: [] };
    }
  }

  const resources = useChatSidebarResources({
    accessToken,
    selectedCanvasImageIds,
    onRequestCanvasImages,
    selectedCanvasElements,
    chatInputRef,
  });
  const {
    attachments: imageAttachments,
    addFiles,
    retryUpload,
    reorderAttachments,
    restoreComposerAttachments,
    highlightedAttachment,
    isUploading,
    atQuery,
    setAtQuery,
    slashQuery,
    setSlashQuery,
    mentionItems: mentionPickerItems,
    skillItems: skillCommandItems,
    handleRemoveAttachment,
    clearComposerAttachments,
    handleMentionSelect,
    handleSkillSelect,
    canvasImageItems,
  } = resources;

  const {
    activeImageGenerationPreference,
    preference: imagePreference,
    validatePreference,
    catalogStatus: imageCatalogStatus,
    retryCatalog: retryImageCatalog,
  } = useImageModelPreference(Boolean(initialPrompt));
  const validatePreferenceRef = useLatestRef(validatePreference);
  const activeImageGenerationPreferenceRef = useLatestRef(
    activeImageGenerationPreference,
  );

  const {
    activeVideoGenerationPreference,
    preference: videoPreference,
    validatePreference: validateVideoPreference,
    catalogStatus: videoCatalogStatus,
    retryCatalog: retryVideoCatalog,
  } = useVideoModelPreference(Boolean(initialPrompt));
  const validateVideoPreferenceRef = useLatestRef(validateVideoPreference);
  const activeVideoGenerationPreferenceRef = useLatestRef(
    activeVideoGenerationPreference,
  );

  const {
    model: selectedAgentModel,
    activeModel,
    models,
    defaultModel,
    validateModel,
    catalogStatus: agentCatalogStatus,
    retryCatalog: retryAgentCatalog,
  } = useAgentModel();
  const agentModelRef = useLatestRef(activeModel);
  const [thinkingEffort, setThinkingEffort] = useThinkingEffort();
  const activeModelInfo = models?.find(
    (entry) => entry.id === (activeModel ?? defaultModel),
  );
  const thinkingEffortRef = useLatestRef({
    selected: thinkingEffort,
    models,
    defaultModel,
  });
  const validateModelRef = useLatestRef(validateModel);

  const { toast: showToast } = useToast();
  const failureBurstRef = useRef({ count: 0, startedAt: 0 });

  const updateJobTool = useCallback(
    (
      sessionId: string,
      jobId: string,
      update: (block: ToolBlock) => ToolBlock,
    ) => {
      updateSessionMessages(sessionId, (prev) =>
        prev.map((message) => ({
          ...message,
          contentBlocks: message.contentBlocks.map((block) =>
            block.type === "tool" && block.output?.jobId === jobId
              ? update(block)
              : block,
          ),
        })),
      );
    },
    [updateSessionMessages],
  );

  const { checkForTimedOutJobs, startPolling, hasActiveJobs } =
    useJobFallbackPolling({
      canvasId,
      accessTokenRef,
      onJobSucceeded: async (jobId, jobType, artifact, sessionId) => {
        // Await insertion so a download failure remains recoverable on the next poll.
        if (jobType === "image_generation" && artifact?.type === "image")
          await onImageGenerated?.(artifact);
        else if (jobType === "video_generation" && artifact?.type === "video")
          await onVideoGenerated?.(artifact);
        else await onCanvasSync?.();
        updateJobTool(sessionId, jobId, (block) => ({
          ...patchJobToolOutput(
            block,
            {
              error: undefined,
              success: true,
              jobStatus: "succeeded",
              jobPending: false,
            },
            artifact?.canvasInsertError ?? "生成完成",
          ),
          ...(artifact ? { artifacts: [artifact] } : {}),
        }));
      },
      onJobFailed: (job, sessionId) => {
        const error =
          job.status === "canceled"
            ? (job.error_message ?? "生成任务已取消。")
            : formatJobError(job.error_code, job.error_message);
        updateJobTool(sessionId, job.id, (block) =>
          patchJobToolOutput(
            block,
            {
              error,
              errorCode: job.error_code,
              success: false,
              jobStatus: job.status,
              jobPending: false,
            },
            `生成失败：${error}`,
          ),
        );
        const burst = failureBurstRef.current;
        if (Date.now() - burst.startedAt >= 5000) {
          burst.count = 0;
          burst.startedAt = Date.now();
        }
        burst.count += 1;
        showToast(
          burst.count <= 3
            ? `生成失败：${error}`
            : `${burst.count} 个任务失败，请查看聊天消息。`,
          "error",
          {
            duration: 5000,
            ...(burst.count > 3 ? { id: `job-failures-${canvasId}` } : {}),
          },
        );
      },
      onJobProgress: (job, sessionId) => {
        const summary =
          job.status === "failed"
            ? job.job_type === "image_generation"
              ? "图片任务已结束，正在同步最终状态..."
              : `第 ${job.attempt_count}/${job.max_attempts} 次尝试失败，等待重试...`
            : job.attempt_count > 1
              ? job.job_type === "image_generation"
                ? "后台任务已恢复，正在继续同步结果..."
                : `正在重试 ${job.attempt_count}/${job.max_attempts}...`
              : job.download_completed_at
                ? "图片已下载，正在存储..."
                : job.generation_completed_at
                  ? "供应商已出图，正在下载..."
                  : "后台仍在生成，正在同步结果...";
        updateJobTool(sessionId, job.id, (block) =>
          patchJobToolOutput(
            block,
            {
              error: undefined,
              success: undefined,
              jobStatus: job.status,
              jobPending: true,
            },
            summary,
          ),
        );
      },
      onPollingStopped: (jobId, sessionId) => {
        updateJobTool(sessionId, jobId, (block) =>
          patchJobToolOutput(
            block,
            {
              error: undefined,
              success: undefined,
              jobStatus: "unconfirmed",
              jobPending: false,
            },
            "暂未确认生成结果，同步已暂停，请刷新画布查看。",
          ),
        );
      },
    });
  const agentBusy = (streaming && ws.connected) || hasActiveJobs;
  useEffect(() => {
    onAgentBusyChange?.(agentBusy);
  }, [agentBusy, onAgentBusyChange]);
  const currentCanvasIdRef = useRef(canvasId);
  const busyChangeRef = useRef(onAgentBusyChange);
  busyChangeRef.current = onAgentBusyChange;
  useEffect(() => {
    if (currentCanvasIdRef.current === canvasId) return;
    currentCanvasIdRef.current = canvasId;
    onAgentBusyChange?.(false);
  }, [canvasId, onAgentBusyChange]);
  useEffect(() => () => busyChangeRef.current?.(false), []);
  useEffect(() => {
    if (!activeSessionId) return;
    for (const message of messages) {
      for (const block of message.contentBlocks) {
        if (
          block.type === "tool" &&
          block.output?.jobPending === true &&
          typeof block.output.jobId === "string"
        ) {
          startPolling(
            block.output.jobId,
            typeof block.output.jobType === "string"
              ? block.output.jobType
              : "image_generation",
            activeSessionId,
          );
        }
      }
    }
  }, [activeSessionId, messages, startPolling]);
  const handleStreamEvent = useCallback(
    (event: StreamEvent, sessionId: string) => {
      checkForTimedOutJobs(event, sessionId);
      applyStatsEvent(event, sessionId);
      onStreamEvent?.(event);
    },
    [checkForTimedOutJobs, onStreamEvent, applyStatsEvent],
  );
  const handleImageGenerated = useCallback(
    async (artifact: ImageArtifact) => {
      try {
        await onImageGenerated?.(artifact);
      } catch (error) {
        console.error("[canvas] image insertion failed:", error);
        if (artifact.jobId && activeSessionId)
          startPolling(artifact.jobId, "image_generation", activeSessionId);
      }
    },
    [onImageGenerated, activeSessionId, startPolling],
  );

  const {
    sidebarWidth,
    sidebarMin: SIDEBAR_MIN,
    sidebarMax: SIDEBAR_MAX,
    handleMouseDown,
    handleTouchStart,
    handleResizeKeyDown,
  } = useSidebarResize(onWidthChange);

  const {
    handleSend,
    queueRecovery,
    pauseResumedQueue,
    getActiveSend,
    stopActiveSend,
  } = useChatSidebarSend({
    messageQueue,
    beforeSend,
    getCanvasVisibleBounds,
    accessTokenRef,
    activeImageGenerationPreferenceRef,
    activeSessionIdRef,
    activeVideoGenerationPreferenceRef,
    agentModelRef,
    thinkingEffortRef,
    applyStreamEvent,
    autoTitleSession,
    canvasId,
    chatInputRef,
    clearComposerAttachments,
    onCanvasSync,
    onImageGenerated: handleImageGenerated,
    onStreamEvent: handleStreamEvent,
    onVideoGenerated,
    reloadMessages,
    setStreaming,
    showToast,
    streaming,
    updateSessionMessages,
    ws,
  });
  const handleResumedRunFailure = useCallback(() => {
    const message = [...messagesRef.current]
      .reverse()
      .find((item) => item.role === "user");
    if (message) pauseResumedQueue(buildChatDraft("", message.contentBlocks));
  }, [messagesRef, pauseResumedQueue]);

  // ── Auto-send initial prompt ──
  useEffect(() => {
    if (
      !initialPrompt ||
      sessionsLoading ||
      !ws.connected ||
      initialPromptSent.current
    )
      return;

    const payload = initialPayloadRef.current ?? { attachments: [] };
    const explicitModel = payload.agentModel
      ? normalizeAgentModelValue(payload.agentModel)
      : selectedAgentModel;
    const explicitImage = payload.imagePreference ?? imagePreference;
    const explicitVideo = payload.videoPreference ?? videoPreference;
    const needsAgentCatalog = explicitModel !== null;
    const needsImageCatalog = explicitImage?.mode === "manual";
    const needsVideoCatalog = explicitVideo?.mode === "manual";
    const status = [
      ...(needsAgentCatalog || thinkingEffort !== "default"
        ? [agentCatalogStatus]
        : []),
      ...(needsImageCatalog ? [imageCatalogStatus] : []),
      ...(needsVideoCatalog ? [videoCatalogStatus] : []),
    ];
    if (status.includes("error")) {
      setInitialSendIssue("模型目录加载失败，提示词、模型选择与附件已保留。");
      return;
    }
    if (initialCatalogTimedOut) return;
    if (status.includes("loading")) {
      const timeout = setTimeout(() => {
        setInitialCatalogTimedOut(true);
        setInitialSendIssue("模型目录加载超时，提示词、模型选择与附件已保留。");
      }, initialCatalogTimeoutMs);
      return () => clearTimeout(timeout);
    }
    const verifiedModel = explicitModel
      ? validateModelRef.current(explicitModel)
      : null;
    const verifiedImage = validatePreferenceRef.current(explicitImage);
    const verifiedVideo = validateVideoPreferenceRef.current(explicitVideo);
    if (
      (needsAgentCatalog && !verifiedModel) ||
      (needsImageCatalog && !verifiedImage) ||
      (needsVideoCatalog && !verifiedVideo)
    ) {
      setInitialSendIssue("所选模型当前不可用，提示词、模型选择与附件已保留。");
      return;
    }
    setInitialSendIssue(null);
    const timer = setTimeout(() => {
      if (!activeSessionIdRef.current || initialPromptSent.current) return;
      initialPromptSent.current = true;
      agentModelRef.current = verifiedModel;
      for (const key of [
        INITIAL_ATTACHMENTS_KEY,
        INITIAL_IMAGE_GENERATION_PREFERENCE_KEY,
        INITIAL_VIDEO_GENERATION_PREFERENCE_KEY,
        INITIAL_AGENT_MODEL_KEY,
      ])
        sessionStorage.removeItem(key);
      void handleSend(initialPrompt, payload.attachments, {
        image: verifiedImage,
        video: verifiedVideo,
      });
    }, 0);
    return () => clearTimeout(timer);
  }, [
    initialPrompt,
    agentModelRef,
    validateModelRef,
    validatePreferenceRef,
    validateVideoPreferenceRef,
    sessionsLoading,
    ws.connected,
    handleSend,
    activeSessionIdRef,
    agentCatalogStatus,
    imageCatalogStatus,
    videoCatalogStatus,
    initialCatalogTimeoutMs,
    selectedAgentModel,
    imagePreference,
    videoPreference,
    initialCatalogTimedOut,
    thinkingEffort,
  ]);

  const retryInitialSend = useCallback(() => {
    setInitialSendIssue(null);
    setInitialCatalogTimedOut(false);
    retryAgentCatalog();
    retryImageCatalog();
    retryVideoCatalog();
  }, [retryAgentCatalog, retryImageCatalog, retryVideoCatalog]);
  const sendInitialWithDefault = useCallback(() => {
    if (
      !initialPrompt ||
      initialPromptSent.current ||
      !activeSessionIdRef.current ||
      !ws.connected ||
      streaming
    )
      return;
    const payload = initialPayloadRef.current;
    initialPromptSent.current = true;
    agentModelRef.current = null;
    for (const key of [
      INITIAL_ATTACHMENTS_KEY,
      INITIAL_IMAGE_GENERATION_PREFERENCE_KEY,
      INITIAL_VIDEO_GENERATION_PREFERENCE_KEY,
      INITIAL_AGENT_MODEL_KEY,
    ])
      sessionStorage.removeItem(key);
    setInitialSendIssue(null);
    void handleSend(initialPrompt, payload?.attachments ?? [], {});
  }, [
    activeSessionIdRef,
    agentModelRef,
    handleSend,
    initialPrompt,
    streaming,
    ws.connected,
  ]);

  const stopResumedRun = useChatSidebarReconnect({
    getActiveSend,
    onRunFailed: handleResumedRunFailure,
    activeSessionIdRef,
    applyStreamEvent,
    canvasId,
    initialPrompt,
    initialPromptSent,
    onCanvasSync,
    onImageGenerated: handleImageGenerated,
    onStreamEvent: handleStreamEvent,
    onVideoGenerated,
    reloadMessages,
    messagesLoading,
    sessionsLoading,
    setStreaming,
    updateSessionMessages,
    ws,
  });

  const panelContent = (
    <ChatSidebarPanel
      addedWebImages={addedWebImages}
      onAddWebImageToCanvas={onAddWebImageToCanvas}
      queueRecovery={queueRecovery}
      messageQueue={messageQueue}
      onQueued={clearComposerAttachments}
      accessToken={accessToken}
      sessionStats={sessionStats}
      sessions={sessions}
      activeSessionId={activeSessionId}
      messages={messages}
      sessionsLoading={sessionsLoading}
      messagesLoading={messagesLoading}
      hasOlder={hasOlder}
      olderLoading={olderLoading}
      olderError={olderError}
      loadOlder={loadOlder}
      streaming={streaming}
      connected={ws.connected}
      inputRef={chatInputRef}
      attachments={imageAttachments}
      activeModelInfo={activeModelInfo}
      thinkingEffort={effectiveThinkingEffort(thinkingEffort, activeModelInfo)}
      onThinkingEffortChange={setThinkingEffort}
      onReorderAttachments={reorderAttachments}
      onRestoreAttachments={restoreComposerAttachments}
      highlightedAttachment={highlightedAttachment}
      isUploading={isUploading}
      mentionItems={mentionPickerItems}
      skillItems={skillCommandItems}
      atQuery={atQuery}
      slashQuery={slashQuery}
      onToggle={onToggle}
      onSelectSession={handleSelectSession}
      onNewChat={handleNewChat}
      onDeleteSession={handleDeleteSession}
      onSend={handleSend}
      onStop={() => {
        if (!stopActiveSend()) stopResumedRun();
      }}
      onAddFiles={addFiles}
      onRemoveAttachment={handleRemoveAttachment}
      onRetryAttachment={retryUpload}
      onAtQuery={setAtQuery}
      onSlashQuery={setSlashQuery}
      onMentionSelect={handleMentionSelect}
      onSkillSelect={handleSkillSelect}
      initialSendIssue={initialSendIssue}
      onRetryInitialSend={retryInitialSend}
      onSendInitialWithDefault={sendInitialWithDefault}
    />
  );

  return (
    <ChatSidebarLayout
      breakpoint={breakpoint}
      open={open}
      panelContent={panelContent}
      sidebarWidth={sidebarWidth}
      sidebarMin={SIDEBAR_MIN}
      sidebarMax={SIDEBAR_MAX}
      onToggle={onToggle}
      onMouseDown={handleMouseDown}
      onTouchStart={handleTouchStart}
      onResizeKeyDown={handleResizeKeyDown}
    />
  );
}
