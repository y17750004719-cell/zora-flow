// Adapted from stablyai/orca NativeChatTurnActivityLine, revision a4f86ffa, MIT License, Copyright (c) 2026 Lovecast Inc.
"use client";

import { motion } from "framer-motion";
import React, { useMemo } from "react";

import type { ActivityMeta, ContentBlock } from "@zora/shared";
import { Check, Copy, LoaderCircle } from "lucide-react";
import { BotIdentityAvatar } from "./bot/bot-identity-avatar";
import {
  type ActivityStep,
  AssistantActivity,
  canceledNotice,
} from "./chat/assistant-activity";
import { ImagePill } from "./chat/image-lightbox";
import { MarkdownRenderer } from "./chat/markdown-renderer";
import { MentionPill } from "./chat/mention-pill";
import { NativeChatMessageActions } from "./chat/native-chat-message-actions";
import { NativeChatNoticeRow } from "./chat/native-chat-notice-row";
import { NativeChatTurnStatus } from "./chat/native-chat-turn-status";
import { RememberPreferencePopover } from "./chat/remember-preference-popover";
import { getToolConfig, resolveWebToolAction } from "./chat/utils";

/* ------------------------------------------------------------------ */
/*  ChatMessage                                                        */
/* ------------------------------------------------------------------ */

type ChatMessageProps = {
  role: "user" | "assistant";
  contentBlocks: ContentBlock[];
  isStreaming?: boolean;
  accessToken?: string;
  startTime?: number; // Unix timestamp when run.started
  createdAt?: string;
  activityMeta?: ActivityMeta;
  isLatest?: boolean;
  onRetry?: () => void;
  onQuote?: (text: string) => void;
};

/**
 * Top-level chat message component.
 *
 * Memoized with a custom comparator: skips re-render when contentBlocks
 * reference and isStreaming flag are unchanged. During streaming, only the
 * actively-streaming message receives new contentBlocks arrays; all prior
 * messages keep the same reference and skip rendering entirely.
 *
 * Sub-components are
 * each independently memoized for fine-grained update control.
 */
export const ChatMessage = React.memo(
  function ChatMessage({
    role,
    contentBlocks,
    isStreaming,
    accessToken,
    startTime,
    createdAt,
    activityMeta,
    isLatest,
    onRetry,
    onQuote,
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
        {...(createdAt ? { createdAt } : {})}
        {...(activityMeta ? { activityMeta } : {})}
        {...(isLatest ? { isLatest } : {})}
        {...(onRetry ? { onRetry } : {})}
        {...(onQuote ? { onQuote } : {})}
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
      prev.createdAt === next.createdAt &&
      prev.activityMeta === next.activityMeta &&
      prev.isLatest === next.isLatest &&
      prev.onRetry === next.onRetry &&
      prev.onQuote === next.onQuote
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
  const [copied, setCopied] = React.useState(false);
  const attachments = contentBlocks.filter((block) => block.type === "image");
  const editorBlocks = contentBlocks.filter(
    (block) => block.type === "text" || block.type === "mention",
  );
  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.3, ease: "easeOut" }}
      data-message-role="user"
      className="group/message flex w-full flex-col items-end gap-2 pl-10"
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
        <div className="flex flex-row-reverse items-center gap-1">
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
          <button
            type="button"
            aria-label={copied ? "已复制" : "复制用户消息"}
            title={copied ? "已复制" : "复制"}
            className="rounded p-1 text-muted-foreground opacity-0 transition-opacity hover:bg-foreground/[0.08] group-hover/message:opacity-100 focus:opacity-100"
            onClick={() => {
              void navigator.clipboard.writeText(
                editorBlocks
                  .map((block) =>
                    block.type === "text"
                      ? block.text
                      : block.type === "mention"
                        ? `@${block.label}`
                        : "",
                  )
                  .join(""),
              );
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1500);
            }}
          >
            {copied ? (
              <Check className="size-3.5" />
            ) : (
              <Copy className="size-3.5" />
            )}
          </button>
          <span className="opacity-0 transition-opacity group-hover/message:opacity-100 focus-within:opacity-100">
            <RememberPreferencePopover
              text={editorBlocks
                .map((block) =>
                  block.type === "text" ? block.text : `@${block.label}`,
                )
                .join("")}
            />
          </span>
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
  createdAt,
  activityMeta,
  isLatest,
  onRetry,
  onQuote,
}: {
  contentBlocks: ContentBlock[];
  isStreaming: boolean;
  accessToken?: string;
  startTime?: number;
  createdAt?: string;
  activityMeta?: ActivityMeta;
  isLatest?: boolean;
  onRetry?: () => void;
  onQuote?: (text: string) => void;
}) {
  // Find the last text block index for streaming cursor placement
  const lastTextIdx = useMemo(() => {
    for (let i = contentBlocks.length - 1; i >= 0; i--) {
      const block = contentBlocks[i];
      if (block?.type === "text") return i;
    }
    return -1;
  }, [contentBlocks]);

  const blocksWithKeys = useMemo(() => {
    const occurrences = new Map<ContentBlock["type"], number>();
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
    return items;
  }, [contentBlocks]);

  const lastText = contentBlocks[lastTextIdx];
  const terminalMeta =
    activityMeta ??
    (!isStreaming &&
    lastText?.type === "text" &&
    lastText.text.trimEnd().split("\n").at(-1) === canceledNotice
      ? { status: "canceled" as const }
      : undefined);

  const timedSteps = contentBlocks.filter(
    (block): block is ActivityStep =>
      block.type === "tool" || block.type === "thinking",
  );
  const firstStart = Math.min(
    ...timedSteps.map((step) => step.startedAt ?? Number.POSITIVE_INFINITY),
  );
  const lastEnd = Math.max(
    ...timedSteps.map((step) =>
      Math.max(
        step.startedAt !== undefined && step.durationMs !== undefined
          ? step.startedAt + step.durationMs
          : Number.NEGATIVE_INFINITY,
        "completedAt" in step
          ? (step.completedAt ?? Number.NEGATIVE_INFINITY)
          : Number.NEGATIVE_INFINITY,
      ),
    ),
  );
  const durationMs =
    terminalMeta?.durationMs ??
    (Number.isFinite(firstStart) && Number.isFinite(lastEnd)
      ? Math.max(0, lastEnd - firstStart)
      : undefined);

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.3, ease: "easeOut" }}
      data-message-role="assistant"
      className="group/message flex w-full min-w-0 flex-col gap-2.5 pr-2"
    >
      {!(
        contentBlocks.some((block) => block.type === "system_notice") &&
        !contentBlocks.some(
          (block) =>
            block.type === "text" ||
            block.type === "thinking" ||
            block.type === "tool",
        ) &&
        !isStreaming
      ) && (
        <div className="inline-flex items-center gap-2 text-xs text-muted-foreground">
          <span
            data-assistant-avatar
            className="inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-foreground/10"
          >
            <BotIdentityAvatar
              size={16}
              imageSize={24}
              working={isStreaming && !terminalMeta?.status}
            />
          </span>
          {isStreaming && !terminalMeta?.status ? (
            <NativeChatTurnStatus
              status="running"
              {...(startTime === undefined ? {} : { startedAt: startTime })}
            />
          ) : durationMs !== undefined ||
            terminalMeta?.status === "canceled" ||
            terminalMeta?.status === "failed" ? (
            <NativeChatTurnStatus
              status={
                terminalMeta?.status === "canceled" ||
                terminalMeta?.status === "failed"
                  ? terminalMeta.status
                  : "done"
              }
              {...(durationMs === undefined ? {} : { durationMs })}
            />
          ) : null}
        </div>
      )}
      {blocksWithKeys.map(({ block, key, index: idx, steps }) => {
        if (steps) {
          return (
            <AssistantActivity
              key={key}
              steps={steps}
              running={isStreaming && !terminalMeta?.status}
              accessToken={accessToken}
            />
          );
        }
        if (block.type === "context_status") return null;
        if (block.type === "system_notice") {
          return (
            <NativeChatNoticeRow
              key={key}
              title={block.message}
              {...(block.details
                ? {
                    detail: `整理了 ${block.details.compactedMessageCount} 条消息，约 ${block.details.beforeTokens.toLocaleString()} → ${block.details.afterTokens.toLocaleString()} tokens；保留 ${block.details.retainedMessageCount} 条近期消息。`,
                  }
                : {})}
            />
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
      {isStreaming && !terminalMeta?.status && (
        <TurnActivityLine blocks={contentBlocks} />
      )}
      <NativeChatMessageActions
        text={contentBlocks
          .filter(
            (b): b is Extract<ContentBlock, { type: "text" }> =>
              b.type === "text",
          )
          .map((b) => b.text)
          .join("\n")}
        isLatest={isLatest ?? false}
        isStreaming={isStreaming}
        {...(createdAt ? { createdAt } : {})}
        {...(onRetry ? { onRetry } : {})}
        {...(onQuote
          ? {
              onQuote: () =>
                onQuote(
                  contentBlocks
                    .filter(
                      (b): b is Extract<ContentBlock, { type: "text" }> =>
                        b.type === "text",
                    )
                    .map((b) => b.text)
                    .join("\n"),
                ),
            }
          : {})}
      />
    </motion.div>
  );
});

function TurnActivityLine({ blocks }: { blocks: ContentBlock[] }) {
  const tool = [...blocks]
    .reverse()
    .find(
      (block) =>
        block.type === "tool" &&
        (block.status === "running" || block.output?.jobPending === true),
    );
  let label = "正在思考…";
  let source: string | undefined;
  if (tool?.type === "tool") {
    const web = resolveWebToolAction(tool.toolName, tool.input, tool.output);
    const names: Record<string, string> = {
      generate_image: "正在生成图片…",
      generate_video: "正在生成视频…",
      web_search: "正在搜索网页…",
      inspect_canvas: "正在读取画布…",
      view_images: "正在查看图片…",
      step_progress: "正在规划步骤…",
      collab_agent:
        tool.input?.action === "wait" ? "正在等待子代理…" : "正在协同子代理…",
    };
    label =
      tool.toolName === "generate_image" &&
      (tool.input?.model === "codex/native-image" ||
        tool.input?.model === "antigravity/native-image" ||
        tool.input?.title === "Codex 原生生图" ||
        tool.input?.title === "Antigravity 原生生图")
        ? `正在使用 ${tool.input?.model === "antigravity/native-image" ? "Antigravity 原生生图" : tool.input?.model === "codex/native-image" ? "Codex 原生生图" : tool.input?.title}…`
        : (names[tool.toolName] ??
          `正在调用${getToolConfig(tool.toolName).label}…`);
    if (web) {
      const target =
        web.kind === "search"
          ? web.query?.slice(0, 48)
          : web.kind === "find_in_page"
            ? web.pattern?.slice(0, 40)
            : web.domain;
      label = `${web.kind === "search" ? "正在联网搜索" : web.kind === "find_in_page" ? "正在页内查找" : "正在浏览网页"}${target ? `：${target}` : ""}…`;
      source = web.source;
    }
  } else {
    const plan = blocks.at(-1);
    if (plan?.type === "tool" && plan.toolName === "step_progress")
      label = "正在规划步骤…";
    const last = [...blocks]
      .reverse()
      .find((block) => block.type === "text" || block.type === "thinking");
    if (
      !(plan?.type === "tool" && plan.toolName === "step_progress") &&
      last?.type === "text" &&
      last.text
    )
      label = "正在输出回复…";
  }
  return (
    <output
      data-turn-activity
      className="mt-1.5 flex items-center gap-2 text-xs text-muted-foreground"
    >
      <LoaderCircle
        aria-hidden="true"
        className="size-3.5 motion-safe:animate-spin"
      />
      <span className="shimmer">{label}</span>
      {source && (
        <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
          {source}
        </span>
      )}
    </output>
  );
}
