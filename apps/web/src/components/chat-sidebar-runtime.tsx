"use client";
import type { AddWebImageToCanvas } from "@/components/chat/chat-canvas-actions-context";
import { notifyBotProfileChanged } from "@/lib/bot-profile-sync";
import { useChatSidebarAgentConfig } from "../hooks/use-chat-sidebar-agent-config";
import { useChatSidebarInitialPrompt } from "../hooks/use-chat-sidebar-initial-prompt";
import { useChatSidebarJobPolling } from "../hooks/use-chat-sidebar-job-polling";
import { useLatestRef } from "../hooks/use-latest-ref";

import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { useOpenPencil } from "@/lib/open-pencil/open-pencil-context";
import type {
  CanvasVisibleBounds,
  ImageArtifact,
  StreamEvent,
  VideoArtifact,
} from "@zora/shared";
import { supportsAgentNativeImageGeneration } from "@zora/shared";
import { useBreakpoint } from "../hooks/use-breakpoint";
import { useChatSessions } from "../hooks/use-chat-sessions";
import { useChatSidebarReconnect } from "../hooks/use-chat-sidebar-reconnect";
import { useChatSidebarResources } from "../hooks/use-chat-sidebar-resources";
import { useChatSidebarSend } from "../hooks/use-chat-sidebar-send";
import { useChatStream } from "../hooks/use-chat-stream";
import { useImageModelPreference } from "../hooks/use-image-model-preference";
import { useMessageQueue } from "../hooks/use-message-queue";
import { usePendingQuestion } from "../hooks/use-pending-question";
import { useSessionStats } from "../hooks/use-session-stats";
import { useSidebarResize } from "../hooks/use-sidebar-resize";
import { effectiveThinkingEffort } from "../hooks/use-thinking-effort";
import { useVideoModelPreference } from "../hooks/use-video-model-preference";
import type { WebSocketHandle } from "../hooks/use-websocket";
import type { CanvasSelectedElement } from "../lib/canvas-transform";
import { buildChatDraft } from "../lib/chat-message-draft";
import type { CanvasImageItem } from "./canvas-image-picker";
import { ChatSidebarLayout } from "./chat-sidebar-layout";
import { ChatSidebarPanel } from "./chat-sidebar-panel";
import { useToast } from "./toast";

type ChatSidebarProps = {
  accessToken: string;
  addedWebImages?: ReadonlySet<string> | undefined;
  onAddWebImageToCanvas?: AddWebImageToCanvas | undefined;
  canvasId: string;
  dockOwner?: "external" | "standalone";
  onFocusCanvasNode?: ((id: string) => void) | undefined;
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

export function ChatSidebar({
  accessToken,
  addedWebImages,
  onAddWebImageToCanvas,
  canvasId,
  dockOwner = "external",
  onFocusCanvasNode,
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
  const editor = useOpenPencil();
  const hasEditor = Boolean(editor);
  const docked =
    (editor?.chatDockOwner ?? "external") === dockOwner &&
    (editor?.status === "open" || editor?.status === "loading");
  const dockHost = docked ? editor?.chatDockHost : null;
  const [sidebarHost, setSidebarHost] = useState<HTMLDivElement | null>(null);
  const [portalHost, setPortalHost] = useState<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (!hasEditor || (!open && !docked)) return;
    setPortalHost((host) => host ?? document.createElement("div"));
  }, [hasEditor, open, docked]);
  useLayoutEffect(() => {
    const target = docked ? dockHost : sidebarHost;
    if (!portalHost) return;
    if (!target) {
      portalHost.remove();
      return;
    }
    portalHost.className = docked
      ? "contents"
      : "flex h-full min-h-0 w-full flex-1 flex-col";
    target.appendChild(portalHost);
    return () => portalHost.remove();
  }, [dockHost, docked, portalHost, sidebarHost]);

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
  const pendingQuestion = usePendingQuestion(activeSessionId, accessToken, ws);
  const { stats: sessionStats, applyEvent: applyStatsEvent } = useSessionStats(
    activeSessionId,
    accessToken,
    ws.connected,
  );

  // ── Stream event handler (extracted hook, shared between send & reconnect) ──
  const { applyStreamEvent } = useChatStream(updateSessionMessages);

  const chatInputRef = useRef<import("./chat-input").ChatInputHandle>(null);

  const initialPromptSent = useRef(false);
  const [billingError, setBillingError] = useState<{
    message: string;
    detail?: string;
  } | null>(null);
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

  const { toast: showToast } = useToast();
  const {
    agentModelDirectory,
    selectedAgentModel,
    models,
    defaultModel,
    agentCatalogStatus,
    retryAgentCatalog,
    agentRunners,
    activeModelInfo,
    thinkingEffort,
    agentModelRef,
    runnerRequestRef,
    thinkingEffortRef,
    validateModelRef,
    alternateAccount,
    resolveAlternateAccount,
    switchToBuiltin,
  } = useChatSidebarAgentConfig({
    accessToken,
    activeSessionId,
    sessions,
    showToast,
  });
  const {
    activeImageGenerationPreference,
    rawPreference: imagePreference,
    validatePreference,
    catalogStatus: imageCatalogStatus,
    retryCatalog: retryImageCatalog,
  } = useImageModelPreference(
    Boolean(initialPrompt),
    true,
    supportsAgentNativeImageGeneration(agentRunners.selectedEngine),
  );
  const validatePreferenceRef = useLatestRef(validatePreference);
  const activeImageGenerationPreferenceRef = useLatestRef(
    activeImageGenerationPreference,
  );

  const { checkForTimedOutJobs, handleImageGenerated } =
    useChatSidebarJobPolling({
      canvasId,
      accessTokenRef,
      onImageGenerated,
      onVideoGenerated,
      onCanvasSync,
      updateSessionMessages,
      showToast,
      streaming,
      connected: ws.connected,
      onAgentBusyChange,
      activeSessionId,
      messages,
    });
  const handleRemoteDocumentUpdated = editor?.handleRemoteDocumentUpdated;
  const handleStreamEvent = useCallback(
    (event: StreamEvent, sessionId: string) => {
      pendingQuestion.handleEvent(event);
      if (event.type === "design_document.updated")
        handleRemoteDocumentUpdated?.(event.document, canvasId);
      if (
        event.type === "tool.completed" &&
        [
          "remember_fact",
          "forget_fact",
          "read_memory_topic",
          "update_soul",
        ].includes(event.toolName)
      )
        notifyBotProfileChanged();
      if (event.type === "billing.error")
        setBillingError({
          message: event.message,
          detail: JSON.stringify(event, null, 2),
        });
      checkForTimedOutJobs(event, sessionId);
      applyStatsEvent(event, sessionId);
      onStreamEvent?.(event);
    },
    [
      checkForTimedOutJobs,
      onStreamEvent,
      applyStatsEvent,
      pendingQuestion.handleEvent,
      handleRemoteDocumentUpdated,
      canvasId,
    ],
  );

  const setChatResizing = editor?.setChatResizing;
  const {
    sidebarWidth,
    sidebarMin: SIDEBAR_MIN,
    sidebarMax: SIDEBAR_MAX,
    handleMouseDown,
    handleTouchStart,
    handleResizeKeyDown,
  } = useSidebarResize(onWidthChange, setChatResizing);
  const readDesignDocument = editor?.getActiveDesignDocument;
  const expectedDesignSeq = docked ? editor?.session?.seq : undefined;
  const getActiveDesignDocument = useCallback(
    () =>
      docked ? readDesignDocument?.(expectedDesignSeq, canvasId) : undefined,
    [canvasId, docked, expectedDesignSeq, readDesignDocument],
  );

  const {
    handleSend,
    queueRecovery,
    pauseResumedQueue,
    getActiveSend,
    stopActiveSend,
  } = useChatSidebarSend({
    messageQueue,
    beforeSend,
    getActiveDesignDocument: hasEditor ? getActiveDesignDocument : undefined,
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

  const { initialSendIssue, retryInitialSend, sendInitialWithDefault } =
    useChatSidebarInitialPrompt({
      initialPrompt,
      initialPromptSent,
      sessionsLoading,
      connected: ws.connected,
      agentModelRef,
      validateModelRef,
      validatePreferenceRef,
      validateVideoPreferenceRef,
      handleSend,
      activeSessionIdRef,
      agentCatalogStatus,
      imageCatalogStatus,
      videoCatalogStatus,
      initialCatalogTimeoutMs,
      selectedAgentModel,
      imagePreference,
      videoPreference,
      thinkingEffort,
      streaming,
      retryAgentCatalog,
      retryImageCatalog,
      retryVideoCatalog,
    });

  const stopResumedRun = useChatSidebarReconnect({
    onPendingQuestions: pendingQuestion.sync,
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

  // Retry reuses the nearest preceding user text through the existing send path.
  const handleRetryMessage = (messageId: string) => {
    const index = messages.findIndex((message) => message.id === messageId);
    const previous = index > 0 ? messages[index - 1] : undefined;
    const text = previous?.contentBlocks
      .filter((block) => block.type === "text")
      .map((block) => block.text)
      .join("\n")
      .trim();
    if (previous?.role === "user" && text && !streaming) {
      const attachments = previous.contentBlocks.flatMap((block) =>
        block.type === "image" && block.source !== "generated"
          ? [
              {
                assetId: block.assetId,
                url: block.url,
                mimeType: block.mimeType,
                name: block.name,
                source: block.source,
              },
            ]
          : [],
      );
      const mentions = previous.contentBlocks.flatMap((block) =>
        block.type === "mention" ? [block] : [],
      );
      void handleSend(text, attachments, {}, mentions);
    }
  };
  const interruptAndSendQueued = (id: string) => {
    messageQueue.moveToFront(id);
    if (!stopActiveSend()) stopResumedRun();
  };
  const panelContent = (
    <ChatSidebarPanel
      dock={docked ? editor : undefined}
      pendingQuestion={pendingQuestion.question}
      onQuestionAnswer={pendingQuestion.answer}
      addedWebImages={addedWebImages}
      onAddWebImageToCanvas={onAddWebImageToCanvas}
      queueRecovery={queueRecovery}
      messageQueue={messageQueue}
      onQueued={clearComposerAttachments}
      accessToken={accessToken}
      canvasId={canvasId}
      onFocusCanvasNode={onFocusCanvasNode}
      onRequestCanvasImages={onRequestCanvasImages}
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
      agentRunners={agentRunners}
      agentModelDirectory={agentModelDirectory}
      activeModelInfo={activeModelInfo}
      thinkingEffort={effectiveThinkingEffort(thinkingEffort, activeModelInfo)}
      onThinkingEffortChange={agentRunners.selectEffort}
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
      billingError={billingError}
      onRetryMessage={handleRetryMessage}
      onInterruptAndSendQueued={interruptAndSendQueued}
    />
  );

  return (
    <>
      <ChatSidebarLayout
        breakpoint={breakpoint}
        open={open && !docked}
        panelContent={
          editor ? (
            <div
              ref={setSidebarHost}
              className="flex h-full min-h-0 min-w-0 flex-1 flex-col"
            />
          ) : (
            panelContent
          )
        }
        sidebarWidth={sidebarWidth}
        sidebarMin={SIDEBAR_MIN}
        sidebarMax={SIDEBAR_MAX}
        onToggle={onToggle}
        onMouseDown={handleMouseDown}
        onTouchStart={handleTouchStart}
        onResizeKeyDown={handleResizeKeyDown}
      />
      {editor && portalHost && createPortal(panelContent, portalHost)}
    </>
  );
}
