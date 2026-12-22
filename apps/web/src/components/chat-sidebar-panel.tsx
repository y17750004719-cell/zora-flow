"use client";
import {
  type AddWebImageToCanvas,
  ChatCanvasActionsProvider,
} from "@/components/chat/chat-canvas-actions-context";

import type {
  ChatSessionSummary,
  MessageMention,
  SessionStats,
} from "@zora/shared";
import { AnimatePresence } from "framer-motion";
import React from "react";

import { useAgentModel } from "../hooks/use-agent-model";
import type { Message } from "../hooks/use-chat-sessions";
import { useContextStatus } from "../hooks/use-context-status";
import type {
  ImageAttachmentState,
  ReadyAttachment,
} from "../hooks/use-image-attachments";
import type { MessageQueueAPI } from "../hooks/use-message-queue";
import {
  MessageMentionPicker,
  type MessageMentionPickerItem,
} from "./canvas-image-picker";
import type { ChatInputHandle } from "./chat-input";
import { ChatInput } from "./chat-input";
import { ChatSkills } from "./chat-skills";
import { MessageThread } from "./chat/message-thread";
import { ErrorBoundary } from "./error-boundary";
import { MessageQueueIndicator } from "./message-queue-indicator";
import { MessageQueuePanel } from "./message-queue-panel";
import {
  MessageQueueRecovery,
  type QueueRecovery,
} from "./message-queue-recovery";
import { SessionSelector } from "./session-selector";
import {
  type SkillCommandItem,
  SkillCommandPicker,
} from "./skill-command-picker";
import { useToast } from "./toast";
import { useConfirmDialog } from "./ui/confirm-dialog";

const BOTTOM_TOLERANCE = 2;

type ChatSidebarPanelProps = Pick<
  React.ComponentProps<typeof ChatInput>,
  | "activeModelInfo"
  | "thinkingEffort"
  | "onThinkingEffortChange"
  | "onReorderAttachments"
  | "onRestoreAttachments"
  | "highlightedAttachment"
> & {
  messageQueue: MessageQueueAPI;
  queueRecovery: QueueRecovery;
  onQueued: () => void;
  accessToken: string;
  addedWebImages?: ReadonlySet<string> | undefined;
  onAddWebImageToCanvas?: AddWebImageToCanvas | undefined;
  sessionStats?: SessionStats | undefined;
  sessions: ChatSessionSummary[];
  activeSessionId: string | null;
  messages: Message[];
  sessionsLoading: boolean;
  messagesLoading: boolean;
  hasOlder: boolean;
  olderLoading: boolean;
  olderError: boolean;
  loadOlder: (beforePrepend: () => void) => Promise<void>;
  streaming: boolean;
  connected: boolean;
  inputRef: React.RefObject<ChatInputHandle | null>;
  attachments: ImageAttachmentState[];
  isUploading: boolean;
  mentionItems: MessageMentionPickerItem[];
  skillItems: SkillCommandItem[];
  atQuery: string | null;
  slashQuery: string | null;
  onToggle: () => void;
  onSelectSession: (sessionId: string) => void;
  onNewChat: () => void;
  onDeleteSession: (sessionId: string) => void;
  onSend: (text: string) => Promise<void>;
  onStop: () => void;
  onAddFiles: (files: File[]) => ImageAttachmentState[] | undefined;
  onRemoveAttachment: (id: string) => void;
  onRetryAttachment: (id: string) => void;
  onAtQuery: (query: string | null) => void;
  onSlashQuery: (query: string | null) => void;
  onMentionSelect: (item: MessageMentionPickerItem) => void;
  onSkillSelect: (item: SkillCommandItem) => void;
  initialSendIssue?: string | null;
  onRetryInitialSend?: () => void;
  onSendInitialWithDefault?: () => void;
};

export function ChatSidebarPanel(props: ChatSidebarPanelProps) {
  const {
    messageQueue,
    queueRecovery,
    onQueued,
    accessToken,
    addedWebImages,
    onAddWebImageToCanvas,
    sessionStats,
    sessions,
    activeSessionId,
    messages,
    sessionsLoading,
    messagesLoading,
    hasOlder,
    olderLoading,
    olderError,
    loadOlder,
    streaming,
    connected,
    inputRef,
    attachments,
    isUploading,
    mentionItems,
    skillItems,
    atQuery,
    slashQuery,
    onToggle,
    onSelectSession,
    onNewChat,
    onDeleteSession,
    onSend,
    onStop,
    onAddFiles,
    onRemoveAttachment,
    onRetryAttachment,
    onAtQuery,
    onSlashQuery,
    onMentionSelect,
    onSkillSelect,
    initialSendIssue,
    onRetryInitialSend,
    onSendInitialWithDefault,
  } = props;
  const messageViewportRef = React.useRef<HTMLDivElement>(null);
  const messageContentRef = React.useRef<HTMLDivElement>(null);
  const messageScroll = React.useRef({
    top: 0,
    width: 0,
    height: 0,
    following: true,
  });
  const prependAnchor = React.useRef<{
    sessionId: string | null;
    element: Element | undefined;
    y: number;
    top: number;
    height: number;
  } | null>(null);
  const loadPrevious = () => {
    void loadOlder(() => {
      const viewport = messageViewportRef.current;
      if (!viewport) return;
      const top = viewport.getBoundingClientRect().top;
      const element = Array.from(
        viewport.querySelectorAll("[data-message-id]"),
      ).find((item) => item.getBoundingClientRect().bottom > top);
      prependAnchor.current = {
        sessionId: activeSessionId,
        element,
        y: element?.getBoundingClientRect().top ?? top,
        top: viewport.scrollTop,
        height: viewport.scrollHeight,
      };
      messageScroll.current.following = false;
    });
  };
  React.useLayoutEffect(() => {
    const anchor = prependAnchor.current;
    if (!anchor) return;
    prependAnchor.current = null;
    const viewport = messageViewportRef.current;
    if (!viewport || anchor.sessionId !== activeSessionId) return;
    viewport.scrollTop = anchor.element?.isConnected
      ? viewport.scrollTop +
        anchor.element.getBoundingClientRect().top -
        anchor.y
      : anchor.top + viewport.scrollHeight - anchor.height;
    messageScroll.current.top = viewport.scrollTop;
  }, [activeSessionId]);
  const [showQueuePanel, setShowQueuePanel] = React.useState(false);
  const { confirm, dialog: confirmDialog } = useConfirmDialog();
  const { toast } = useToast();
  const { model } = useAgentModel();
  const contextStatus = useContextStatus(messages, model);
  const chatCanvasActions = React.useMemo(() => {
    const toolMessageIds = new Map<string, string>();
    for (const message of messages) {
      if (message.role !== "assistant") continue;
      for (const block of message.contentBlocks) {
        if (
          block.type === "tool" &&
          (block.toolName === "image_search" ||
            block.toolName === "link_preview")
        )
          toolMessageIds.set(block.toolCallId, message.id);
      }
    }
    return {
      sessionId: activeSessionId,
      addedWebImages,
      onAddWebImageToCanvas,
      toolMessageIds,
    };
  }, [activeSessionId, addedWebImages, messages, onAddWebImageToCanvas]);
  const previousSession = React.useRef(activeSessionId);
  React.useEffect(() => {
    if (previousSession.current === activeSessionId) return;
    previousSession.current = activeSessionId;
    setShowQueuePanel(false);
  }, [activeSessionId]);
  const confirmQueueClear = React.useCallback(() => {
    const clear = () => {
      queueRecovery.clear();
      setShowQueuePanel(false);
    };
    if (messageQueue.isEmpty) {
      clear();
      return true;
    }
    return confirm({
      title: "清空待发送队列",
      description: `当前还有 ${messageQueue.length} 条待发送消息，切换或关闭会话将清空这些消息，是否继续？`,
      confirmLabel: "清空并继续",
      destructive: true,
    }).then((confirmed) => {
      if (confirmed) clear();
      return confirmed;
    });
  }, [confirm, messageQueue, queueRecovery]);
  const withQueueConfirmation = React.useCallback(
    (action: () => void) => {
      const confirmed = confirmQueueClear();
      if (typeof confirmed === "boolean") {
        if (confirmed) action();
      } else {
        void confirmed.then((proceed) => {
          if (proceed) action();
        });
      }
    },
    [confirmQueueClear],
  );
  const selectSession = React.useCallback(
    (sessionId: string) => {
      if (sessionId !== activeSessionId)
        withQueueConfirmation(() => onSelectSession(sessionId));
    },
    [activeSessionId, onSelectSession, withQueueConfirmation],
  );
  const newChat = React.useCallback(
    () => withQueueConfirmation(onNewChat),
    [onNewChat, withQueueConfirmation],
  );
  const deleteSession = React.useCallback(
    (sessionId: string) => {
      if (sessionId !== activeSessionId) onDeleteSession(sessionId);
      else withQueueConfirmation(() => onDeleteSession(sessionId));
    },
    [activeSessionId, onDeleteSession, withQueueConfirmation],
  );
  const handleEditQueueMessage = React.useCallback(
    (id: string) => {
      const message = messageQueue.queue.find((item) => item.id === id);
      if (!message || message.status === "sending") return;
      if (!inputRef.current?.restoreDraft?.(message)) return;
      messageQueue.remove(id);
      setShowQueuePanel(false);
      toast("Message loaded to input");
    },
    [messageQueue, inputRef, toast],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: Each session starts at its own latest message.
  React.useLayoutEffect(() => {
    const viewport = messageViewportRef.current;
    const content = messageContentRef.current;
    if (!viewport || !content) return;

    const scroll = messageScroll.current;
    scroll.following = true;
    const followBottom = () => {
      if (!scroll.following) return;
      viewport.scrollTop = viewport.scrollHeight;
      scroll.top = viewport.scrollTop;
      scroll.width = viewport.clientWidth;
      scroll.height = viewport.clientHeight;
    };
    followBottom();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(followBottom);
    observer.observe(content);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [activeSessionId]);

  return (
    <>
      {confirmDialog}
      <div className="flex min-h-[48px] items-center justify-between pl-4 pr-2">
        <div className="flex min-w-0 items-center gap-1">
          <h2 className="shrink-0 text-sm font-semibold text-foreground">
            Zora Agent
          </h2>
          {!sessionsLoading && (
            <SessionSelector
              sessions={sessions}
              activeSessionId={activeSessionId}
              onSelect={selectSession}
              onNewChat={newChat}
              onDelete={deleteSession}
            />
          )}
        </div>
        <button
          type="button"
          onClick={onToggle}
          className="shrink-0 rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          title="Collapse panel"
          aria-label="Collapse panel"
        >
          ×
        </button>
      </div>
      {!connected && (
        <div className="flex items-center gap-2 border-b border-border bg-muted px-4 py-2">
          <div className="h-2 w-2 animate-pulse rounded-full bg-red-500" />
          <span className="text-[11px] text-muted-foreground">
            连接已断开，正在重连...
          </span>
        </div>
      )}
      <ErrorBoundary
        onError={(error) =>
          console.error("[chat-sidebar] message area render crashed:", error)
        }
      >
        <div
          ref={messageViewportRef}
          className="flex min-h-0 flex-1 flex-col overflow-y-auto overflow-x-hidden [overflow-anchor:none]"
          aria-live="polite"
          aria-relevant="additions"
          onScroll={({ currentTarget }) => {
            const { scrollTop, scrollHeight, clientWidth, clientHeight } =
              currentTarget;
            const scroll = messageScroll.current;
            const resized =
              clientWidth !== scroll.width || clientHeight !== scroll.height;
            // Layout can move the viewport before its resize observer runs.
            if (!scroll.following || (scrollTop < scroll.top && !resized))
              scroll.following =
                scrollHeight - clientHeight - scrollTop <= BOTTOM_TOLERANCE;
            if (
              scrollTop < scroll.top &&
              scrollTop < 80 &&
              hasOlder &&
              !olderLoading &&
              !olderError
            )
              loadPrevious();
            scroll.top = scrollTop;
          }}
        >
          <div
            ref={messageContentRef}
            className="flex min-h-full w-full min-w-0 shrink-0 flex-col gap-6 px-4 py-4"
          >
            {hasOlder && !messagesLoading && (
              <button
                type="button"
                onClick={loadPrevious}
                disabled={olderLoading}
                className="self-center rounded px-2 py-1 text-xs text-muted-foreground hover:text-foreground disabled:opacity-60"
              >
                {olderLoading
                  ? "正在载入…"
                  : olderError
                    ? "重新载入较早消息"
                    : "载入较早消息"}
              </button>
            )}
            {sessionsLoading || messagesLoading ? (
              <div className="flex flex-1 items-center justify-center">
                <div className="h-5 w-5 animate-spin rounded-full border-2 border-border border-t-foreground" />
              </div>
            ) : messages.length === 0 ? (
              <div className="flex flex-1 flex-col justify-center">
                <ChatSkills onSend={(text) => void onSend(text)} />
              </div>
            ) : (
              <ChatCanvasActionsProvider
                key={activeSessionId}
                value={chatCanvasActions}
              >
                <MessageThread
                  messages={messages}
                  accessToken={accessToken}
                  streaming={streaming}
                />
              </ChatCanvasActionsProvider>
            )}
          </div>
        </div>
      </ErrorBoundary>
      <div className="relative">
        <MessageQueueRecovery
          recovery={queueRecovery}
          busy={streaming || !connected}
        />
        {initialSendIssue && (
          <div
            role="alert"
            className="mb-2 rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm"
          >
            <p>{initialSendIssue}</p>
            <div className="mt-2 flex gap-2">
              <button
                type="button"
                className="underline"
                disabled={streaming}
                onClick={onRetryInitialSend}
              >
                重试
              </button>
              <button
                type="button"
                className="underline"
                disabled={streaming || !connected || !activeSessionId}
                onClick={onSendInitialWithDefault}
              >
                按默认模型发送
              </button>
            </div>
          </div>
        )}
        <AnimatePresence>
          {showQueuePanel && !messageQueue.isEmpty && (
            <MessageQueuePanel
              queue={messageQueue.queue}
              onRemove={messageQueue.remove}
              onEdit={handleEditQueueMessage}
              onClose={() => setShowQueuePanel(false)}
            />
          )}
        </AnimatePresence>
        <MessageQueueIndicator
          queueLength={messageQueue.length}
          expanded={showQueuePanel}
          onViewQueue={() => setShowQueuePanel((open) => !open)}
        />
        {atQuery !== null && (
          <MessageMentionPicker
            items={mentionItems}
            query={atQuery}
            onSelect={onMentionSelect}
            onClose={() => onAtQuery(null)}
          />
        )}
        {slashQuery !== null && (
          <SkillCommandPicker
            items={skillItems}
            query={slashQuery}
            onSelect={onSkillSelect}
            onClose={() => onSlashQuery(null)}
          />
        )}
        <ChatInput
          contextStatus={contextStatus}
          sessionStats={sessionStats}
          ref={inputRef}
          onSend={(text) => void onSend(text)}
          onStop={streaming && connected ? onStop : undefined}
          disabled={
            sessionsLoading || messagesLoading || !activeSessionId || !connected
          }
          streaming={streaming || queueRecovery.paused}
          messageQueue={messageQueue}
          onQueued={onQueued}
          attachments={attachments}
          activeModelInfo={props.activeModelInfo}
          thinkingEffort={props.thinkingEffort}
          onThinkingEffortChange={props.onThinkingEffortChange}
          onReorderAttachments={props.onReorderAttachments}
          onRestoreAttachments={props.onRestoreAttachments}
          highlightedAttachment={props.highlightedAttachment}
          onAddFiles={onAddFiles}
          onRemoveAttachment={onRemoveAttachment}
          onRetryAttachment={onRetryAttachment}
          isUploading={isUploading}
          onAtQuery={onAtQuery}
          onSlashQuery={onSlashQuery}
        />
      </div>
    </>
  );
}
