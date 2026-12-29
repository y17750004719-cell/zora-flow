"use client";

import { ProviderIcon } from "@/components/settings/provider-accounts/provider-icon";
import { ProviderModelLogo } from "@/components/ui/motif/provider-model-logo";

import {
  forwardRef,
  useCallback,
  useImperativeHandle,
  useRef,
  useState,
} from "react";

import type { useAgentModel } from "@/hooks/use-agent-model";
import type { useAgentRunners } from "@/hooks/use-agent-runners";
import { supportsAgentNativeImageGeneration } from "@zora/shared";
import type {
  ContextStatus,
  DraftMessage,
  MessageMention,
  ModelInfo,
  SessionStats,
  ThinkingEffort,
} from "@zora/shared";
import {
  type ImageAttachmentState,
  type ReadyAttachment,
  getReadyAttachments,
} from "../hooks/use-image-attachments";
import { useImageModelPreference } from "../hooks/use-image-model-preference";
import type { MessageQueueAPI } from "../hooks/use-message-queue";
import { useVideoModelPreference } from "../hooks/use-video-model-preference";
import { buildChatDraft } from "../lib/chat-message-draft";
import { AgentModelSelector } from "./agent-model-selector";
import { ContextRing } from "./chat/context-ring";
import { NativeChatReplyStrip } from "./chat/native-chat-reply-strip";
import { ImageAttachmentBar } from "./image-attachment-bar";
import { ImageModelPreferencePopover } from "./image-model-preference";
import { RichTextInput, type RichTextInputHandle } from "./rich-text-input";
import { useToast } from "./toast";
import {
  PromptInputFooter,
  PromptInputHeader,
  PromptInputShell,
} from "./ui/motif/prompt-input-shell";

type ChatInputProps = {
  contextStatus?: ContextStatus | undefined;
  sessionStats?: SessionStats | undefined;
  onSend: (message: string) => void;
  activeModelInfo?: ModelInfo | Pick<ModelInfo, "thinking"> | undefined;
  agentModelDirectory?: ReturnType<typeof useAgentModel> | undefined;
  agentRunners?: ReturnType<typeof useAgentRunners> | undefined;
  thinkingEffort?: ThinkingEffort | undefined;
  onThinkingEffortChange?: ((value: ThinkingEffort) => void) | undefined;
  onReorderAttachments?: ((from: number, to: number) => void) | undefined;
  onRestoreAttachments?: ((attachments: ReadyAttachment[]) => void) | undefined;
  highlightedAttachment?: { id: string; revision: number } | undefined;
  onStop?: (() => void) | undefined;
  disabled?: boolean;
  streaming?: boolean;
  messageQueue?: MessageQueueAPI;
  onQueued?: () => void;
  attachments?: ImageAttachmentState[];
  onAddFiles?: (files: File[]) => ImageAttachmentState[] | undefined;
  onRemoveAttachment?: (id: string) => void;
  onRetryAttachment?: (id: string) => void;
  isUploading?: boolean;
  onAtQuery?: (query: string | null) => void;
  onSlashQuery?: (query: string | null) => void;
  replyTarget?: { text: string; author: string } | undefined;
  onCancelReply?: (() => void) | undefined;
  composerCardRef?: React.RefObject<HTMLDivElement | null> | undefined;
};

export type ChatInputHandle = {
  restoreDraft: (draft: DraftMessage) => boolean;
  hasDraftText: () => boolean;
  setSuggestionDraft: (text: string) => void;
  /** Insert a mention at cursor position */
  insertMention: (mention: MessageMention) => void;
  replaceTriggerWithMention: (
    mention: MessageMention,
    trigger: "@" | "/",
  ) => void;
  clearTrigger: (trigger: "@" | "/") => void;
  getReadyAttachments: () => ReadyAttachment[];
  /** Get all mentions from the rich text input */
  getMentions: () => MessageMention[];
  getInlineBlocks: () => import("@zora/shared").ContentBlock[];
  /** Clear the entire input (text and mentions) */
  clearInput: () => void;
  insertQuote: (quote: { text: string; author: "user" | "assistant" }) => void;
};

export const ChatInput = forwardRef<ChatInputHandle, ChatInputProps>(
  function ChatInput(
    {
      onSend,
      activeModelInfo,
      agentRunners,
      agentModelDirectory,
      thinkingEffort = "default",
      onThinkingEffortChange,
      onReorderAttachments,
      onRestoreAttachments,
      highlightedAttachment,
      onStop,
      contextStatus,
      sessionStats,
      disabled,
      streaming = false,
      messageQueue,
      onQueued,
      attachments,
      onAddFiles,
      onRemoveAttachment,
      onRetryAttachment,
      isUploading,
      onAtQuery,
      onSlashQuery,
      replyTarget,
      onCancelReply,
      composerCardRef,
    },
    ref,
  ) {
    const [value, setValue] = useState("");
    const { toast } = useToast();
    const [inlineBlockCount, setInlineBlockCount] = useState(0);
    const richTextInputRef = useRef<RichTextInputHandle>(null);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const { preference, selectedModel } = useImageModelPreference(
      false,
      true,
      supportsAgentNativeImageGeneration(agentRunners?.selectedEngine),
    );
    const { preference: videoPreference } = useVideoModelPreference(
      false,
      false,
    );
    const [modelPopoverOpen, setModelPopoverOpen] = useState(false);
    const modelBtnRef = useRef<HTMLButtonElement>(null);

    useImperativeHandle(ref, () => ({
      hasDraftText() {
        const editor = richTextInputRef.current;
        return Boolean(
          editor?.getValue().trim() || editor?.getMentions().length,
        );
      },
      setSuggestionDraft(text) {
        const editor = richTextInputRef.current;
        editor?.restoreDraft([{ type: "text", text }]);
        editor?.focus();
      },
      restoreDraft(draft) {
        const editor = richTextInputRef.current;
        if (!editor) return false;
        if (editor.getInlineBlocks().length > 0 || attachments?.length) {
          toast(
            "Send or clear your current draft before editing a queued message",
          );
          return false;
        }
        const restored = buildChatDraft(
          draft.text,
          draft.contentBlocks,
          draft.attachments.length ? draft.attachments : undefined,
        );
        if (restored.attachments.length && !onRestoreAttachments) return false;
        onRestoreAttachments?.(restored.attachments);
        editor.restoreDraft(restored.contentBlocks);
        return true;
      },
      insertMention(mention: MessageMention) {
        richTextInputRef.current?.insertMention(mention);
      },
      replaceTriggerWithMention(mention: MessageMention, trigger: "@" | "/") {
        richTextInputRef.current?.replaceTriggerWithMention(mention, trigger);
      },
      clearTrigger(trigger) {
        richTextInputRef.current?.clearTrigger(trigger);
      },
      getReadyAttachments() {
        return getReadyAttachments(attachments ?? []);
      },
      getMentions() {
        return richTextInputRef.current?.getMentions() || [];
      },
      getInlineBlocks() {
        return richTextInputRef.current?.getInlineBlocks() || [];
      },
      clearInput() {
        richTextInputRef.current?.clear();
      },
      insertQuote(quote) {
        const input = richTextInputRef.current;
        if (!input) return;
        const blocks = input.getInlineBlocks();
        blocks.push({ type: "text", text: `\n> ${quote.text}\n\n` });
        input.restoreDraft(blocks);
        richTextInputRef.current?.focus();
      },
    }));

    const handleSubmit = useCallback(() => {
      const editor = richTextInputRef.current;
      const trimmed = editor?.getValue().trim() ?? value.trim();
      const blocks = editor?.getInlineBlocks() ?? [];
      const quotedBlocks = replyTarget
        ? [
            ...blocks,
            {
              type: "text" as const,
              text: `\n\n回复${replyTarget.author}：\n> ${replyTarget.text}\n\n`,
            },
          ]
        : blocks;
      const hasInlineContent = quotedBlocks.some(
        (block) => block.type !== "text" || block.text.trim(),
      );
      const ready = getReadyAttachments(attachments ?? []);
      if (
        (!trimmed && !hasInlineContent && !ready.length && !replyTarget) ||
        disabled ||
        isUploading
      )
        return;
      if (attachments?.some((attachment) => attachment.error)) {
        toast("Retry or remove failed uploads before sending", "error");
        return;
      }
      if (streaming || (messageQueue && !messageQueue.isEmpty)) {
        if (!messageQueue) return;
        try {
          messageQueue.enqueue(buildChatDraft(trimmed, quotedBlocks, ready));
        } catch (error) {
          toast(
            error instanceof Error ? error.message : "Unable to queue message",
            "error",
          );
          return;
        }
        onQueued?.();
        toast("Message queued", "success");
        editor?.clear();
        onCancelReply?.();
      } else {
        if (replyTarget) editor?.restoreDraft(quotedBlocks);
        onSend(editor?.getValue().trim() ?? trimmed);
        onCancelReply?.();
      }
    }, [
      value,
      disabled,
      isUploading,
      onSend,
      attachments,
      streaming,
      messageQueue,
      onQueued,
      toast,
      replyTarget,
      onCancelReply,
    ]);

    const handleKeyDown = useCallback(
      (e: React.KeyboardEvent) => {
        if (e.target !== e.currentTarget || e.nativeEvent.keyCode === 229)
          return;
        // Ignore Enter during IME composition (e.g. Chinese input confirming a candidate)
        if (
          (e.key === "Enter" || e.key === "Tab") &&
          !e.shiftKey &&
          !e.nativeEvent.isComposing &&
          !e.ctrlKey &&
          !e.metaKey &&
          !e.altKey
        ) {
          // Empty Tab keeps normal keyboard focus navigation available.
          if (
            e.key === "Tab" &&
            !value.trim() &&
            inlineBlockCount === 0 &&
            !getReadyAttachments(attachments ?? []).length
          )
            return;
          e.preventDefault();
          handleSubmit();
        }
      },
      [handleSubmit, value, inlineBlockCount, attachments],
    );

    const handleFileChange = useCallback(
      (e: React.ChangeEvent<HTMLInputElement>) => {
        const files = e.target.files;
        if (files && files.length > 0 && onAddFiles) {
          onAddFiles(Array.from(files));
          // The file dialog restores focus after change handlers finish.
          queueMicrotask(() => richTextInputRef.current?.focus());
        }
        e.target.value = "";
      },
      [onAddFiles],
    );

    const handleDrop = useCallback(
      (e: React.DragEvent) => {
        e.preventDefault();
        if (!onAddFiles) return;
        const files = Array.from(e.dataTransfer.files).filter((f) =>
          f.type.startsWith("image/"),
        );
        if (files.length > 0) {
          onAddFiles(files);
        }
      },
      [onAddFiles],
    );

    const handleDragOver = useCallback((e: React.DragEvent) => {
      e.preventDefault();
    }, []);

    const handlePaste = useCallback(
      (e: React.ClipboardEvent) => {
        if (!onAddFiles) return;
        const files = Array.from(e.clipboardData.items)
          .filter((item) => item.type.startsWith("image/"))
          .map((item) => item.getAsFile())
          .filter((file): file is File => file !== null);
        if (files.length > 0) {
          e.preventDefault();
          onAddFiles(files);
        }
      },
      [onAddFiles],
    );

    const hasContent =
      value.trim().length > 0 ||
      inlineBlockCount > 0 ||
      Boolean(
        attachments?.some(
          (attachment) =>
            attachment.assetId && attachment.url && !attachment.error,
        ),
      );

    return (
      <div className="px-2 pb-2">
        <PromptInputShell
          ref={composerCardRef}
          className="@container/chat-input min-h-[120px] flex-col justify-between gap-2 rounded-xl border-[0.5px] border-border bg-card p-2 transition-[border] focus-within:border-border"
          onDrop={handleDrop}
          onDragOver={handleDragOver}
        >
          <PromptInputHeader>
            {replyTarget && onCancelReply ? (
              <NativeChatReplyStrip
                target={replyTarget}
                onCancel={onCancelReply}
              />
            ) : null}
            {attachments?.length ? (
              <ImageAttachmentBar
                attachments={attachments}
                highlighted={highlightedAttachment}
                onRemove={onRemoveAttachment}
                onRetry={onRetryAttachment}
                onReorder={onReorderAttachments}
              />
            ) : null}
          </PromptInputHeader>
          <RichTextInput
            ref={richTextInputRef}
            disabled={Boolean(disabled)}
            onChange={setValue}
            onAtQuery={onAtQuery}
            onSlashQuery={onSlashQuery}
            onInlineBlocksChange={(blocks) =>
              setInlineBlockCount(blocks.length)
            }
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            placeholder="输入想法，@ 引用画布资产，/ 调用技能"
            className="min-h-[48px]"
          />
          <PromptInputFooter className="@max-xs/chat-input:gap-1">
            <div className="flex min-w-0 items-center gap-1 @max-xs/chat-input:gap-0.5">
              {onAddFiles && (
                <>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/gif"
                    multiple
                    className="hidden"
                    onChange={handleFileChange}
                  />
                  <button
                    type="button"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => fileInputRef.current?.click()}
                    className="flex size-8 shrink-0 items-center justify-center rounded-full border-[0.5px] border-border text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                    title="Attach images"
                  >
                    <svg
                      aria-hidden="true"
                      className="h-[14px] w-[14px]"
                      viewBox="0 0 24 24"
                      fill="currentColor"
                    >
                      <path d="M16 1.1A4.9 4.9 0 0 1 20.9 6a4.9 4.9 0 0 1-1.429 3.457h.001l-8.414 8.587-.007.006a2.9 2.9 0 0 1-3.887.193l-.213-.192a2.9 2.9 0 0 1-.007-4.095l8.414-8.586a.9.9 0 0 1 1.286 1.26L8.23 15.216l-.007.006a1.1 1.1 0 0 0 1.556 1.555l8.407-8.579.007-.007a3.1 3.1 0 0 0 .105-4.271l-.105-.112a3.1 3.1 0 0 0-4.384 0L5.4 12.387l-.007.006a5.1 5.1 0 0 0 7.214 7.213l7.749-7.934a.9.9 0 0 1 1.288 1.256l-7.753 7.938q-.005.007-.012.014a6.9 6.9 0 0 1-9.758-9.76l8.408-8.578.007-.007A4.9 4.9 0 0 1 16 1.1" />
                    </svg>
                  </button>
                </>
              )}
              {/* Agent model selector */}
              <AgentModelSelector
                compact
                runners={agentRunners}
                directory={agentModelDirectory}
                activeModelInfo={activeModelInfo}
                thinkingEffort={thinkingEffort}
                onThinkingEffortChange={onThinkingEffortChange}
              />
              {/* Model preference button */}
              <div className="relative shrink-0">
                <button
                  ref={modelBtnRef}
                  type="button"
                  onClick={() => setModelPopoverOpen((prev) => !prev)}
                  title={
                    preference.mode === "agent-native"
                      ? agentRunners?.selectedEngine === "antigravity-acp"
                        ? "Antigravity 原生生图"
                        : "Codex 原生生图"
                      : ((preference.mode === "manual"
                          ? selectedModel?.displayName
                          : undefined) ?? "设置偏好")
                  }
                  aria-label={
                    preference.mode === "agent-native"
                      ? agentRunners?.selectedEngine === "antigravity-acp"
                        ? "Antigravity 原生生图"
                        : "Codex 原生生图"
                      : ((preference.mode === "manual"
                          ? selectedModel?.displayName
                          : undefined) ?? "设置偏好")
                  }
                  aria-haspopup="dialog"
                  aria-expanded={modelPopoverOpen}
                  className={`flex h-8 w-8 items-center justify-center rounded-full border-[0.5px] transition-colors ${
                    preference.mode === "manual" ||
                    videoPreference.mode === "manual"
                      ? "border-foreground/35 bg-foreground/10 text-foreground"
                      : "border-border text-muted-foreground hover:bg-muted hover:text-foreground"
                  }`}
                >
                  {preference.mode === "agent-native" &&
                  supportsAgentNativeImageGeneration(
                    agentRunners?.selectedEngine,
                  ) ? (
                    <ProviderIcon
                      id={agentRunners?.selectedEngine ?? "codex"}
                      className="size-4"
                    />
                  ) : selectedModel && preference.mode === "manual" ? (
                    <ProviderModelLogo model={selectedModel} />
                  ) : (
                    <svg
                      aria-hidden="true"
                      className="h-[14px] w-[14px]"
                      viewBox="0 0 24 24"
                      fill="currentColor"
                    >
                      <path d="M10.8 1.307a2.33 2.33 0 0 1 2.4 0l7.67 4.602A2.33 2.33 0 0 1 22 7.907v8.361a2.33 2.33 0 0 1-1.13 1.998l-7.67 4.602-.141.078a2.33 2.33 0 0 1-2.258-.078l-7.67-4.602A2.33 2.33 0 0 1 2 16.268V7.907a2.33 2.33 0 0 1 1.003-1.915l.128-.083z" />
                    </svg>
                  )}
                </button>
                <ImageModelPreferencePopover
                  open={modelPopoverOpen}
                  onClose={() => setModelPopoverOpen(false)}
                  anchorRef={modelBtnRef}
                  nativeEngine={
                    agentRunners?.selectedEngine === "antigravity-acp"
                      ? "antigravity-acp"
                      : "codex"
                  }
                  nativeAvailable={supportsAgentNativeImageGeneration(
                    agentRunners?.selectedEngine,
                  )}
                />
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1 @max-xs/chat-input:gap-0.5">
              <ContextRing status={contextStatus} stats={sessionStats} />
              {onStop && (
                <button
                  type="button"
                  onClick={onStop}
                  aria-label="Stop current task"
                  title="Stop current task"
                  className="flex size-8 shrink-0 items-center justify-center rounded-full bg-foreground text-background transition-colors hover:bg-foreground/85 active:bg-foreground/75"
                >
                  <span
                    aria-hidden="true"
                    className="size-2.5 rounded-sm bg-current"
                  />
                </button>
              )}
              {(!onStop || hasContent) && (
                <button
                  type="button"
                  onClick={handleSubmit}
                  aria-label={streaming ? "Queue message" : "Send message"}
                  disabled={disabled || !hasContent || isUploading}
                  className="flex h-8 min-w-8 shrink-0 items-center justify-center rounded-full bg-foreground text-background transition-colors hover:bg-foreground/85 active:bg-foreground/75 disabled:opacity-20 disabled:cursor-not-allowed"
                >
                  <svg
                    aria-hidden="true"
                    className="h-[14px] w-[14px]"
                    viewBox="0 0 14 14"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={1.6}
                    strokeLinecap="round"
                  >
                    <path d="M7 11.5V2.5" />
                    <path d="M3 6.5L7 2.5L11 6.5" />
                  </svg>
                </button>
              )}
            </div>
          </PromptInputFooter>
        </PromptInputShell>
      </div>
    );
  },
);
