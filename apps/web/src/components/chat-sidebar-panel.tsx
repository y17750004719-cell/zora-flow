"use client";
import {
  type AddWebImageToCanvas,
  ChatCanvasActionsProvider,
} from "@/components/chat/chat-canvas-actions-context";

import type {
  ChatSessionSummary,
  MessageMention,
  SessionStats,
  UserQuestionAnswerItem,
  UserQuestionRequest,
} from "@zora/shared";
import { AnimatePresence } from "framer-motion";
import React from "react";

import { BotIdentityAvatar } from "@/components/bot/bot-identity-avatar";
import { BotQuickDrawer } from "@/components/chat/bot-quick-drawer";
import { useBotWorkspace } from "@/hooks/use-bot-workspace";
import type { CanvasImageItem } from "@/lib/canvas-transform";
import { MessageSquarePlus, Settings, X } from "lucide-react";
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
import {
  distanceFromBottom,
  isNearBottom,
} from "./chat/native-chat-autoscroll";
import { NativeChatJumpToLatest } from "./chat/native-chat-jump-to-latest";
import { NativeChatNoticeRow } from "./chat/native-chat-notice-row";
import { NativeChatQuestionCard } from "./chat/native-chat-question-card";
import { NativeChatQueueTray } from "./chat/native-chat-queue-tray";
import { NativeChatSelectionQuote } from "./chat/native-chat-selection-quote";
import { OpenPencilBottomChatDock } from "./chat/open-pencil-bottom-chat-dock";
import { ErrorBoundary } from "./error-boundary";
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

type ChatSidebarPanelProps = Pick<
  React.ComponentProps<typeof ChatInput>,
  | "activeModelInfo"
  | "agentRunners"
  | "agentModelDirectory"
  | "thinkingEffort"
  | "onThinkingEffortChange"
  | "onReorderAttachments"
  | "onRestoreAttachments"
  | "highlightedAttachment"
> & {
  dock?: React.ComponentProps<typeof OpenPencilBottomChatDock>["editor"];
  pendingQuestion?: UserQuestionRequest | null;
  onQuestionAnswer?: (
    action: "submit" | "cancel",
    answers?: UserQuestionAnswerItem[],
  ) => Promise<void>;
  messageQueue: MessageQueueAPI;
  queueRecovery: QueueRecovery;
  onQueued: () => void;
  accessToken: string;
  canvasId: string;
  // biome-ignore lint/suspicious/noConfusingVoidType: legacy callbacks may return void.
  onFocusCanvasNode?: ((id: string) => boolean | void) | undefined;
  onRequestCanvasImages?: (() => CanvasImageItem[]) | undefined;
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
  billingError?: { message: string; detail?: string } | null;
  onRetryMessage?: (id: string) => void;
  onInterruptAndSendQueued?: (id: string) => void;
};

export function ChatSidebarPanel(props: ChatSidebarPanelProps) {
  const {
    messageQueue,
    queueRecovery,
    onQueued,
    accessToken,
    canvasId,
    onFocusCanvasNode,
    onRequestCanvasImages,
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
    billingError,
    onRetryMessage,
    onInterruptAndSendQueued,
  } = props;
  const [botDrawerOpen, setBotDrawerOpen] = React.useState(false);
  const botWorkspace = useBotWorkspace(accessToken, canvasId);
  const [replyTarget, setReplyTarget] = React.useState<
    { text: string; author: string } | undefined
  >();
  const handleQuote = React.useCallback((text: string, author: string) => {
    setReplyTarget({ text, author });
  }, []);
  const handleAssistantQuote = React.useCallback(
    (text: string) => handleQuote(text, "助手"),
    [handleQuote],
  );
  const composerCardRef = React.useRef<HTMLDivElement>(null);
  const [collapsedQuestionId, setCollapsedQuestionId] = React.useState<
    string | null
  >(null);
  const messageViewportRef = React.useRef<HTMLDivElement>(null);
  const messageContentRef = React.useRef<HTMLDivElement>(null);
  const [showJumpToLatest, setShowJumpToLatest] = React.useState(false);
  const messageScroll = React.useRef({
    top: 0,
    following: true,
  });
  const userScroll = React.useRef({ until: 0, pointer: false });
  const pendingPlacement = React.useRef(false);
  const scrollUpdates = React.useRef({
    streaming,
    loading: sessionsLoading || messagesLoading,
  });
  scrollUpdates.current = {
    streaming,
    loading: sessionsLoading || messagesLoading,
  };
  const readingAnchor = React.useRef<{ element: Element; y: number } | null>(
    null,
  );
  React.useEffect(() => {
    const releasePointer = () => {
      if (userScroll.current.pointer) {
        userScroll.current.pointer = false;
        userScroll.current.until = Date.now() + 1200;
      }
    };
    window.addEventListener("pointerup", releasePointer);
    window.addEventListener("pointercancel", releasePointer);
    return () => {
      window.removeEventListener("pointerup", releasePointer);
      window.removeEventListener("pointercancel", releasePointer);
    };
  }, []);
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
  });
  const { confirm, dialog: confirmDialog } = useConfirmDialog();
  const { toast } = useToast();
  const { model } = useAgentModel();
  const contextStatus = useContextStatus(
    messages,
    props.agentRunners?.selectedEngine === "codex" ? "codex" : model,
  );
  const disclosureStore = React.useRef(new Map()).current;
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
      canvasId,
      botMemoryState: botWorkspace.memory,
      onRefreshBotMemory: botWorkspace.refresh,
      addedWebImages,
      onAddWebImageToCanvas,
      onFocusCanvasNode,
      toolMessageIds,
    };
  }, [
    activeSessionId,
    addedWebImages,
    messages,
    onAddWebImageToCanvas,
    onFocusCanvasNode,
    canvasId,
    botWorkspace.memory,
    botWorkspace.refresh,
  ]);
  const applySuggestion = React.useCallback(
    async (text: string) => {
      if (inputRef.current?.hasDraftText()) {
        const accepted = await confirm({
          title: "替换当前输入框草稿？",
          description:
            "输入框中已有未发送内容。点击替换草稿将替换文字并保留附件，不会自动发送。",
          confirmLabel: "替换草稿",
          cancelLabel: "保留原草稿",
          neutral: true,
        });
        if (!accepted) return;
      }
      inputRef.current?.setSuggestionDraft(text);
    },
    [confirm, inputRef],
  );
  const confirmQueueClear = React.useCallback(() => {
    const clear = () => {
      queueRecovery.clear();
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
    pendingPlacement.current = scrollUpdates.current.loading;
    userScroll.current = { until: 0, pointer: false };
    readingAnchor.current = null;
    const followBottom = (initial = false) => {
      const anchor = readingAnchor.current;
      if (anchor) {
        readingAnchor.current = null;
        if (anchor.element.isConnected) {
          viewport.scrollTop +=
            anchor.element.getBoundingClientRect().top - anchor.y;
          scroll.top = viewport.scrollTop;
        }
      }
      if (!scroll.following) {
        setShowJumpToLatest(!isNearBottom(distanceFromBottom(viewport)));
        return;
      }
      if (
        !initial &&
        !scrollUpdates.current.streaming &&
        !pendingPlacement.current
      )
        return;
      viewport.scrollTop = viewport.scrollHeight;
      scroll.top = viewport.scrollTop;
      if (!scrollUpdates.current.loading) pendingPlacement.current = false;
    };
    followBottom(true);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => followBottom());
    observer.observe(content);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [activeSessionId]);
  const jumpToLatest = React.useCallback(() => {
    const viewport = messageViewportRef.current;
    if (!viewport) return;
    messageScroll.current.following = true;
    readingAnchor.current = null;
    viewport.scrollTop = viewport.scrollHeight;
    messageScroll.current.top = viewport.scrollTop;
    setShowJumpToLatest(false);
  }, []);

  const sendMessage = (text: string) => {
    pendingPlacement.current = true;
    jumpToLatest();
    void onSend(text);
  };

  const history = (
    <>
      {confirmDialog}
      {botDrawerOpen && (
        <BotQuickDrawer
          token={accessToken}
          canvasId={canvasId}
          images={onRequestCanvasImages?.() ?? []}
          onClose={() => setBotDrawerOpen(false)}
          onFocusCanvasNode={onFocusCanvasNode}
        />
      )}
      <div
        className={
          props.dock
            ? "hidden"
            : "flex items-center justify-between gap-3 border-b border-border/50 px-3.5 py-2.5"
        }
      >
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-xl bg-foreground/[0.08]">
            <BotIdentityAvatar
              size={22}
              imageSize={36}
              working={streaming}
              profile={botWorkspace.profile}
            />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-sm font-semibold leading-5 text-foreground">
              {botWorkspace.profile?.profile.name ?? "Zora"}
            </h2>
            {!sessionsLoading && (
              <SessionSelector
                compact
                sessions={sessions}
                activeSessionId={activeSessionId}
                onSelect={selectSession}
                onNewChat={newChat}
                onDelete={deleteSession}
              />
            )}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            aria-label="新建对话"
            title="New Chat"
            onClick={newChat}
            className="inline-flex size-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-foreground/[0.08] hover:text-foreground"
          >
            <MessageSquarePlus className="size-4" />
          </button>
          <button
            type="button"
            aria-label="助手记忆设置"
            onClick={() => setBotDrawerOpen(true)}
            className="inline-flex size-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-foreground/[0.08] hover:text-foreground"
          >
            <Settings className="size-4" />
          </button>
          <button
            type="button"
            aria-label="Collapse panel"
            title="Collapse panel"
            onClick={onToggle}
            className="inline-flex size-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-foreground/[0.08] hover:text-foreground"
          >
            <X className="size-4" />
          </button>
        </div>
      </div>
      {!connected && (
        <div className="flex items-center gap-2 border-b border-border bg-muted px-4 py-2">
          <div className="h-2 w-2 animate-pulse rounded-full bg-red-500" />
          <span className="text-[11px] text-muted-foreground">
            连接已断开，正在重连...
          </span>
        </div>
      )}
      <div className="relative flex min-h-0 flex-1 flex-col">
        <NativeChatJumpToLatest
          visible={showJumpToLatest}
          onJump={jumpToLatest}
        />
        <ErrorBoundary
          onError={(error) =>
            console.error("[chat-sidebar] message area render crashed:", error)
          }
        >
          {billingError && (
            <NativeChatNoticeRow
              title={billingError.message}
              {...(billingError.detail ? { detail: billingError.detail } : {})}
              tone="error"
            />
          )}
          <div
            ref={messageViewportRef}
            data-message-viewport="true"
            className="flex min-h-0 flex-1 flex-col overflow-y-auto overflow-x-hidden [overflow-anchor:none]"
            aria-live="polite"
            aria-relevant="additions"
            onWheel={(event) => {
              if (event.deltaY === 0) return;
              userScroll.current.until = Date.now() + 1200;
              readingAnchor.current = null;
              if (event.deltaY < 0) messageScroll.current.following = false;
            }}
            onPointerDownCapture={() => {
              userScroll.current.pointer = true;
              userScroll.current.until = Date.now() + 1200;
            }}
            onPointerUpCapture={() => {
              userScroll.current.pointer = false;
              userScroll.current.until = Date.now() + 1200;
            }}
            onPointerCancelCapture={() => {
              userScroll.current.pointer = false;
            }}
            onKeyDownCapture={(event) => {
              if (
                [
                  "ArrowUp",
                  "ArrowDown",
                  "PageUp",
                  "PageDown",
                  "Home",
                  "End",
                  " ",
                ].includes(event.key)
              )
                userScroll.current.until = Date.now() + 1200;
            }}
            onClickCapture={(event) => {
              const target = event.target as Element;
              const control = target.closest("[aria-expanded], summary");
              if (!control || !event.currentTarget.contains(control)) return;
              messageScroll.current.following = false;
              userScroll.current = { until: 0, pointer: false };
              const anchor = {
                element: control,
                y: control.getBoundingClientRect().top,
              };
              readingAnchor.current = anchor;
              window.setTimeout(() => {
                if (readingAnchor.current === anchor)
                  readingAnchor.current = null;
              }, 300);
            }}
            onScroll={({ currentTarget }) => {
              const { scrollTop } = currentTarget;
              const scroll = messageScroll.current;
              const previousTop = scroll.top;
              const distance = distanceFromBottom(currentTarget);
              const fromUser =
                userScroll.current.pointer ||
                Date.now() <= userScroll.current.until;
              if (fromUser && scrollTop < previousTop) scroll.following = false;
              else if (fromUser && scrollTop > previousTop && distance <= 4)
                scroll.following = true;
              setShowJumpToLatest(!isNearBottom(distance));
              if (
                fromUser &&
                scrollTop < previousTop &&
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
                  <ChatSkills onSend={sendMessage} />
                </div>
              ) : (
                <ChatCanvasActionsProvider
                  key={activeSessionId}
                  value={chatCanvasActions}
                >
                  <MessageThread
                    disclosureStore={disclosureStore}
                    sessionId={activeSessionId}
                    messages={messages}
                    accessToken={accessToken}
                    streaming={streaming}
                    {...(onRetryMessage ? { onRetryMessage } : {})}
                    onQuote={handleAssistantQuote}
                    onApplySuggestion={applySuggestion}
                  />
                </ChatCanvasActionsProvider>
              )}
            </div>
          </div>
        </ErrorBoundary>
      </div>
      <NativeChatSelectionQuote
        rootRef={messageViewportRef}
        onQuote={handleQuote}
      />
      <div
        className={
          props.dock ? "shrink-0 max-h-[145px] overflow-y-auto" : "relative"
        }
      >
        <NativeChatQueueTray
          queue={messageQueue.queue}
          onRemove={messageQueue.remove}
          onPromoteToFront={messageQueue.moveToFront}
          onEdit={handleEditQueueMessage}
          {...(onInterruptAndSendQueued
            ? { onInterruptAndSend: onInterruptAndSendQueued }
            : {})}
        />
        <MessageQueueRecovery
          recovery={queueRecovery}
          busy={streaming || !connected}
        />
        {props.pendingQuestion && props.onQuestionAnswer && (
          <NativeChatQuestionCard
            key={props.pendingQuestion.questionId}
            request={props.pendingQuestion}
            connected={connected}
            onAnswer={props.onQuestionAnswer}
            onCollapsedChange={(collapsed) =>
              setCollapsedQuestionId(
                collapsed ? (props.pendingQuestion?.questionId ?? null) : null,
              )
            }
          />
        )}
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
      </div>
    </>
  );

  return (
    <OpenPencilBottomChatDock
      editor={props.dock}
      busy={streaming || Boolean(props.pendingQuestion)}
      history={history}
    >
      {atQuery !== null && (
        <MessageMentionPicker
          items={mentionItems}
          query={atQuery}
          anchorRef={composerCardRef}
          onSelect={onMentionSelect}
          onClose={() => onAtQuery(null)}
        />
      )}
      {slashQuery !== null && (
        <SkillCommandPicker
          items={skillItems}
          query={slashQuery}
          anchorRef={composerCardRef}
          onSelect={onSkillSelect}
          onClose={() => onSlashQuery(null)}
        />
      )}
      <div
        hidden={Boolean(
          props.pendingQuestion &&
            collapsedQuestionId !== props.pendingQuestion.questionId,
        )}
      >
        <ChatInput
          composerCardRef={composerCardRef}
          replyTarget={replyTarget}
          onCancelReply={() => setReplyTarget(undefined)}
          contextStatus={contextStatus}
          sessionStats={sessionStats}
          ref={inputRef}
          onSend={sendMessage}
          onStop={streaming && connected ? onStop : undefined}
          disabled={
            sessionsLoading || messagesLoading || !activeSessionId || !connected
          }
          streaming={streaming || queueRecovery.paused}
          messageQueue={messageQueue}
          onQueued={onQueued}
          attachments={attachments}
          activeModelInfo={props.activeModelInfo}
          agentRunners={props.agentRunners}
          agentModelDirectory={props.agentModelDirectory}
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
    </OpenPencilBottomChatDock>
  );
}
