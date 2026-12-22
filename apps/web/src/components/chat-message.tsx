"use client";

import { motion } from "framer-motion";
import React, { useMemo } from "react";

import type { ActivityMeta, ContentBlock } from "@zora/shared";
import {
  type ActivityStep,
  AssistantActivity,
  canceledNotice,
} from "./chat/assistant-activity";
import { ImagePill } from "./chat/image-lightbox";
import { MarkdownRenderer } from "./chat/markdown-renderer";
import { MentionPill } from "./chat/mention-pill";
import { isToolFailure } from "./chat/utils";

/* ------------------------------------------------------------------ */
/*  ChatMessage                                                        */
/* ------------------------------------------------------------------ */

type ChatMessageProps = {
  role: "user" | "assistant";
  contentBlocks: ContentBlock[];
  isStreaming?: boolean;
  accessToken?: string;
  startTime?: number; // Unix timestamp when run.started
  activityMeta?: ActivityMeta;
};

/**
 * Top-level chat message component.
 *
 * Memoized with a custom comparator: skips re-render when contentBlocks
 * reference and isStreaming flag are unchanged. During streaming, only the
 * actively-streaming message receives new contentBlocks arrays; all prior
 * messages keep the same reference and skip rendering entirely.
 *
 * Sub-components (MarkdownRenderer, ToolBlockView, ThinkingBlockView) are
 * each independently memoized for fine-grained update control.
 */
export const ChatMessage = React.memo(
  function ChatMessage({
    role,
    contentBlocks,
    isStreaming,
    accessToken,
    startTime,
    activityMeta,
  }: ChatMessageProps) {
    const isUser = role === "user";

    if (isUser) {
      return (
        <UserMessage
          contentBlocks={contentBlocks}
          {...(accessToken ? { accessToken } : {})}
        />
      );
    }

    return (
      <AssistantMessage
        contentBlocks={contentBlocks}
        isStreaming={isStreaming ?? false}
        {...(accessToken ? { accessToken } : {})}
        {...(startTime != null ? { startTime } : {})}
        {...(activityMeta ? { activityMeta } : {})}
      />
    );
  },
  (prev, next) => {
    // Custom comparator: referential equality on contentBlocks is sufficient
    // because updateSessionMessages always creates a new array when content changes
    return (
      prev.role === next.role &&
      prev.contentBlocks === next.contentBlocks &&
      prev.isStreaming === next.isStreaming &&
      prev.accessToken === next.accessToken &&
      prev.startTime === next.startTime &&
      prev.activityMeta === next.activityMeta
    );
  },
);

/* ------------------------------------------------------------------ */
/*  UserMessage                                                        */
/* ------------------------------------------------------------------ */

const UserMessage = React.memo(function UserMessage({
  contentBlocks,
  accessToken,
}: {
  contentBlocks: ContentBlock[];
  accessToken?: string;
}) {
  const attachments = contentBlocks.filter((block) => block.type === "image");
  const editorBlocks = contentBlocks.filter(
    (block) => block.type === "text" || block.type === "mention",
  );
  return (
    <motion.div
      initial={{ opacity: 0, x: 12 }}
      animate={{ opacity: 1, x: 0 }}
      transition={{ duration: 0.3, ease: "easeOut" }}
      className="flex w-full flex-col items-end gap-2 pl-10"
    >
      {attachments.length > 0 && (
        <div className="flex max-w-full flex-wrap justify-end gap-1.5">
          {attachments.map((image, index) => (
            <ImagePill
              key={`${image.assetId}-${index}`}
              name={image.name ?? `image-${index + 1}`}
              src={image.url}
              badge={index + 1}
              {...(image.source !== "canvas-ref"
                ? { assetId: image.assetId }
                : {})}
              {...(accessToken ? { accessToken } : {})}
            />
          ))}
        </div>
      )}
      {editorBlocks.length > 0 && (
        <div className="inline-block max-w-full cursor-text select-text rounded-xl bg-muted px-3 py-2.5 whitespace-pre-wrap break-words text-sm font-medium leading-6 text-foreground [word-break:break-word]">
          {editorBlocks.map((block) => {
            if (block.type === "text") return block.text;
            if (block.type === "mention")
              return (
                <MentionPill
                  key={`mention-${block.id}`}
                  mention={block}
                  {...(accessToken ? { accessToken } : {})}
                />
              );
            return null;
          })}
        </div>
      )}
    </motion.div>
  );
});

/* ------------------------------------------------------------------ */
/*  AssistantMessage                                                    */
/* ------------------------------------------------------------------ */

const AssistantMessage = React.memo(function AssistantMessage({
  contentBlocks,
  isStreaming,
  accessToken,
  startTime,
  activityMeta,
}: {
  contentBlocks: ContentBlock[];
  isStreaming: boolean;
  accessToken?: string;
  startTime?: number;
  activityMeta?: ActivityMeta;
}) {
  // Find the last text block index for streaming cursor placement
  const lastTextIdx = useMemo(() => {
    for (let i = contentBlocks.length - 1; i >= 0; i--) {
      const block = contentBlocks[i];
      if (block?.type === "text") return i;
    }
    return -1;
  }, [contentBlocks]);

  const { items: blocksWithKeys, lastActivity } = useMemo(() => {
    const occurrences = new Map<ContentBlock["type"], number>();
    let lastActivity = -1;
    const items: {
      block: ContentBlock;
      key: string;
      index: number;
      steps?: ActivityStep[];
    }[] = [];

    for (const [index, block] of contentBlocks.entries()) {
      if (block.type === "context_status") continue;
      if (block.type === "thinking" || block.type === "tool") {
        const previous = items.at(-1);
        if (previous?.steps) previous.steps.push(block);
        else {
          const ordinal = occurrences.get("thinking") ?? 0;
          occurrences.set("thinking", ordinal + 1);
          lastActivity = items.length;
          items.push({
            block,
            key: `activity-${ordinal}`,
            index,
            steps: [block],
          });
        }
        continue;
      }
      if (block.type === "image") {
        items.push({ block, key: `image-${block.assetId}`, index });
        continue;
      }
      if (block.type === "mention") {
        items.push({ block, key: `mention-${block.id}`, index });
        continue;
      }

      const occurrence = occurrences.get(block.type) ?? 0;
      occurrences.set(block.type, occurrence + 1);
      items.push({ block, key: `${block.type}-${occurrence}`, index });
    }
    return { items, lastActivity };
  }, [contentBlocks]);

  const lastText = contentBlocks[lastTextIdx];
  const terminalMeta =
    activityMeta ??
    (!isStreaming &&
    lastText?.type === "text" &&
    lastText.text.trimEnd().split("\n").at(-1) === canceledNotice
      ? { status: "canceled" as const }
      : undefined);

  return (
    <motion.div
      initial={{ opacity: 0, x: -12 }}
      animate={{ opacity: 1, x: 0 }}
      transition={{ duration: 0.3, ease: "easeOut" }}
      className="flex w-full min-w-0 flex-col gap-2 pr-10"
    >
      {blocksWithKeys.map(({ block, key, index: idx, steps }, position) => {
        if (steps) {
          const interrupted = steps.some(
            (step) =>
              step.type === "tool" &&
              ((terminalMeta?.status === "canceled" &&
                (step.status === "running" ||
                  step.outputSummary === canceledNotice)) ||
                (terminalMeta?.status === "failed" &&
                  (step.status === "running" || isToolFailure(step)))),
          );
          const running =
            isStreaming &&
            !terminalMeta?.status &&
            position === blocksWithKeys.length - 1;
          return (
            <AssistantActivity
              key={key}
              steps={steps}
              running={running}
              activityMeta={
                position === lastActivity
                  ? terminalMeta
                  : interrupted
                    ? { status: terminalMeta?.status }
                    : undefined
              }
              startedAt={running ? startTime : undefined}
              accessToken={accessToken}
            />
          );
        }
        if (block.type === "context_status") return null;
        if (block.type === "system_notice") {
          if (block.details)
            return (
              <details
                key={key}
                className="text-xs leading-5 text-muted-foreground"
              >
                <summary className="cursor-pointer">{block.message}</summary>
                <p>
                  整理了 {block.details.compactedMessageCount} 条消息，约{" "}
                  {block.details.beforeTokens.toLocaleString()} →{" "}
                  {block.details.afterTokens.toLocaleString()} tokens；保留{" "}
                  {block.details.retainedMessageCount} 条近期消息。
                </p>
              </details>
            );
          return (
            <output
              key={key}
              className="text-xs leading-5 text-muted-foreground"
            >
              {block.message}
            </output>
          );
        }
        if (block.type === "text") {
          const showCursor = isStreaming && idx === lastTextIdx;
          return (
            <MarkdownRenderer
              key={key}
              text={block.text}
              showCursor={showCursor}
            />
          );
        }

        // ImageBlock -- skip in assistant messages (user-side only)
        return null;
      })}
      {((isStreaming &&
        !terminalMeta?.status &&
        !blocksWithKeys.at(-1)?.steps) ||
        (terminalMeta?.status && lastActivity < 0)) && (
        <AssistantActivity
          running={isStreaming && !terminalMeta?.status}
          activityMeta={terminalMeta}
          startedAt={startTime}
          label={lastTextIdx >= 0 ? "正在生成回复" : "思考中"}
        />
      )}
    </motion.div>
  );
});
