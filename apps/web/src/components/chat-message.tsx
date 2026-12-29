// Adapted from stablyai/orca NativeChatTurnActivityLine, revision a4f86ffa, MIT License, Copyright (c) 2026 Lovecast Inc.
"use client";

import { motion } from "framer-motion";
import React, { useMemo } from "react";

import {
  type ActivityMeta,
  type ContentBlock,
  redactMediaDetailText,
} from "@zora/shared";
import { Check, ChevronRight, Copy, LoaderCircle } from "lucide-react";
import { BotIdentityAvatar } from "./bot/bot-identity-avatar";
import {
  type ActivityStep,
  AssistantActivity,
  canceledNotice,
} from "./chat/assistant-activity";
import { ImagePill } from "./chat/image-lightbox";
import { MarkdownRenderer } from "./chat/markdown-renderer";
import { MediaDeliveryZone } from "./chat/media-delivery-zone";
import { MentionPill } from "./chat/mention-pill";
import { NativeChatMessageActions } from "./chat/native-chat-message-actions";
import { NativeChatNoticeRow } from "./chat/native-chat-notice-row";
import { NativeChatTurnStatus } from "./chat/native-chat-turn-status";
import { RememberPreferencePopover } from "./chat/remember-preference-popover";
import {
  NestedDisclosureProvider,
  TraceVisibleProvider,
  type TurnDisclosure,
  type TurnDisclosureStore,
} from "./chat/turn-disclosure-store";
import { type TraceStep, projectTurnBlocks } from "./chat/turn-timeline-model";
import {
  formatToolSourceBrand,
  getToolConfig,
  resolveWebToolAction,
} from "./chat/utils";

/* ------------------------------------------------------------------ */
/*  ChatMessage                                                        */
/* ------------------------------------------------------------------ */

type ChatMessageProps = {
  role: "user" | "assistant";
  turnKey?: string | undefined;
  disclosureStore?: TurnDisclosureStore | undefined;
  contentBlocks: ContentBlock[];
  suggestionBlocks?: ContentBlock[];
  isStreaming?: boolean;
  accessToken?: string;
  startTime?: number; // Unix timestamp when run.started
  createdAt?: string;
  activityMeta?: ActivityMeta;
  isLatest?: boolean;
  onRetry?: () => void;
  onQuote?: (text: string) => void;
  onApplySuggestion?: (text: string) => void;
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
    turnKey,
    disclosureStore,
    contentBlocks,
    suggestionBlocks,
    isStreaming,
    accessToken,
    startTime,
    createdAt,
    activityMeta,
    isLatest,
    onRetry,
    onQuote,
    onApplySuggestion,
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
        turnKey={turnKey}
        disclosureStore={disclosureStore}
        contentBlocks={contentBlocks}
        {...(suggestionBlocks ? { suggestionBlocks } : {})}
        isStreaming={isStreaming ?? false}
        {...(accessToken ? { accessToken } : {})}
        {...(startTime != null ? { startTime } : {})}
        {...(createdAt ? { createdAt } : {})}
        {...(activityMeta ? { activityMeta } : {})}
        {...(isLatest ? { isLatest } : {})}
        {...(onRetry ? { onRetry } : {})}
        {...(onQuote ? { onQuote } : {})}
        {...(onApplySuggestion ? { onApplySuggestion } : {})}
      />
    );
  },
  (prev, next) => {
    // Custom comparator: referential equality on contentBlocks is sufficient
    // because updateSessionMessages always creates a new array when content changes
    return (
      prev.turnKey === next.turnKey &&
      prev.disclosureStore === next.disclosureStore &&
      prev.role === next.role &&
      prev.contentBlocks === next.contentBlocks &&
      prev.suggestionBlocks === next.suggestionBlocks &&
      prev.isStreaming === next.isStreaming &&
      prev.accessToken === next.accessToken &&
      prev.startTime === next.startTime &&
      prev.createdAt === next.createdAt &&
      prev.activityMeta === next.activityMeta &&
      prev.isLatest === next.isLatest &&
      prev.onRetry === next.onRetry &&
      prev.onApplySuggestion === next.onApplySuggestion &&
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
  turnKey,
  disclosureStore,
  contentBlocks,
  suggestionBlocks,
  isStreaming,
  accessToken,
  startTime,
  createdAt,
  activityMeta,
  isLatest,
  onRetry,
  onQuote,
  onApplySuggestion,
}: {
  turnKey?: string | undefined;
  disclosureStore?: TurnDisclosureStore | undefined;
  contentBlocks: ContentBlock[];
  suggestionBlocks?: ContentBlock[];
  isStreaming: boolean;
  accessToken?: string;
  startTime?: number;
  createdAt?: string;
  activityMeta?: ActivityMeta;
  isLatest?: boolean;
  onRetry?: () => void;
  onQuote?: (text: string) => void;
  onApplySuggestion?: (text: string) => void;
}) {
  // Find the last text block index for streaming cursor placement
  const lastTextIdx = useMemo(() => {
    for (let i = contentBlocks.length - 1; i >= 0; i--) {
      const block = contentBlocks[i];
      if (block?.type === "text") return i;
    }
    return -1;
  }, [contentBlocks]);

  const suggestionProjection = useMemo(
    () => projectTurnBlocks(suggestionBlocks ?? contentBlocks, isStreaming),
    [suggestionBlocks, contentBlocks, isStreaming],
  );
  const lastText = contentBlocks[lastTextIdx];
  const terminalMeta =
    activityMeta ??
    (!isStreaming &&
    lastText?.type === "text" &&
    lastText.text.trimEnd().split("\n").at(-1) === canceledNotice
      ? { status: "canceled" as const }
      : undefined);

  const timedSteps = contentBlocks.filter(
    (block) => block.type === "tool" || block.type === "thinking",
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
      : Math.max(0, ...timedSteps.map((step) => step.durationMs ?? 0)) ||
        undefined);
  const projection = useMemo(
    () => projectTurnBlocks(contentBlocks, isStreaming, terminalMeta),
    [contentBlocks, isStreaming, terminalMeta],
  );
  const brands = [
    ...new Set(
      contentBlocks.flatMap((block) =>
        block.type === "tool"
          ? [
              formatToolSourceBrand(
                block.input?.source ?? block.output?.source,
              ),
            ].filter((brand): brand is string => Boolean(brand))
          : [],
      ),
    ),
  ];
  const sourceIndices = useMemo(
    () => new Map(contentBlocks.map((block, index) => [block, index])),
    [contentBlocks],
  );
  const toggleId = React.useId();
  const toggleRef = React.useRef<HTMLButtonElement>(null);
  const traceRef = React.useRef<HTMLDivElement>(null);
  const [disclosure, setDisclosure] = React.useState<TurnDisclosure>(
    () =>
      (turnKey && disclosureStore?.get(turnKey)) || {
        expanded: !projection.canAutoCollapse,
        autoCollapsedOnce: projection.canAutoCollapse,
        userLocked: false,
        nested: new Map(),
      },
  );
  React.useEffect(() => {
    if (turnKey && disclosureStore) disclosureStore.set(turnKey, disclosure);
  }, [turnKey, disclosureStore, disclosure]);
  React.useEffect(() => {
    if (
      projection.canAutoCollapse &&
      !disclosure.autoCollapsedOnce &&
      !disclosure.userLocked
    ) {
      if (
        traceRef.current?.contains(document.activeElement) &&
        document.activeElement?.closest("[data-turn-trace]")
      )
        toggleRef.current?.focus();
      setDisclosure((state) => ({
        ...state,
        expanded: false,
        autoCollapsedOnce: true,
      }));
    }
  }, [
    projection.canAutoCollapse,
    disclosure.autoCollapsedOnce,
    disclosure.userLocked,
  ]);
  const toggleAll = () => {
    if (
      disclosure.expanded &&
      traceRef.current?.contains(document.activeElement) &&
      document.activeElement?.closest("[data-turn-trace]")
    )
      toggleRef.current?.focus();
    setDisclosure((state) => ({
      ...state,
      expanded: !state.expanded,
      userLocked: true,
    }));
  };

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
          {projection.hasTrace ? (
            <button
              ref={toggleRef}
              type="button"
              aria-expanded={disclosure.expanded}
              aria-controls={projection.nodes
                .filter((node) => node.kind === "trace")
                .map((node) => `${toggleId}-${node.id}`)
                .join(" ")}
              onClick={toggleAll}
              className="inline-flex items-center gap-1 rounded px-1 py-0.5 hover:bg-foreground/[0.05]"
            >
              <span aria-live="polite">
                {projection.outcome === "pending_media"
                  ? `回复已完成 · 仍有 ${projection.pendingMediaCount} 项生成中`
                  : projection.outcome === "partial"
                    ? "部分完成"
                    : projection.outcome === "waiting_input"
                      ? "等待回答"
                      : projection.outcome === "canceled"
                        ? "已停止"
                        : projection.outcome === "failed"
                          ? "处理失败"
                          : projection.outcome === "running"
                            ? "任务响应中"
                            : "已完成"}
              </span>
              {projection.outcome === "running" && (
                <NativeChatTurnStatus
                  showPrefix={false}
                  status="running"
                  {...(startTime === undefined ? {} : { startedAt: startTime })}
                />
              )}
              {projection.outcome !== "running" && durationMs !== undefined && (
                <NativeChatTurnStatus
                  showPrefix={false}
                  status={
                    terminalMeta?.status === "canceled" ||
                    terminalMeta?.status === "failed"
                      ? terminalMeta.status
                      : "done"
                  }
                  durationMs={durationMs}
                />
              )}
              {brands.length === 1 && (
                <span className="rounded bg-muted px-1.5 py-0.5 text-[10px]">
                  {brands[0]}
                </span>
              )}
              <ChevronRight
                aria-hidden="true"
                className={`size-3.5 transition-transform duration-150 motion-reduce:transition-none ${disclosure.expanded ? "rotate-90" : ""}`}
              />
            </button>
          ) : isStreaming && !terminalMeta?.status ? (
            <NativeChatTurnStatus
              status="running"
              {...(startTime === undefined ? {} : { startedAt: startTime })}
            />
          ) : null}
        </div>
      )}
      <NestedDisclosureProvider store={disclosure.nested}>
        <div ref={traceRef} className="space-y-2.5">
          {projection.nodes.map((node) => {
            if (node.kind === "trace") {
              const expanded = disclosure.expanded;
              return (
                <div key={node.id}>
                  <div
                    id={`${toggleId}-${node.id}`}
                    data-turn-trace
                    aria-hidden={!expanded}
                    inert={!expanded}
                    className={`grid transition-[grid-template-rows,opacity] duration-150 ease-out motion-reduce:transition-none ${expanded ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"}`}
                  >
                    <div className="overflow-hidden">
                      <TraceVisibleProvider value={expanded}>
                        <TraceContent
                          steps={node.steps}
                          sourceIndices={sourceIndices}
                          running={isStreaming && !terminalMeta?.status}
                          accessToken={accessToken}
                        />
                      </TraceVisibleProvider>
                    </div>
                  </div>
                </div>
              );
            }
            if (node.kind === "error") {
              const raw =
                typeof node.block.output?.error === "string"
                  ? node.block.output.error
                  : (node.block.outputSummary ?? "工具执行失败");
              return (
                <p
                  key={node.id}
                  className="break-words text-xs text-destructive"
                >
                  {redactMediaDetailText(raw).replace(
                    /\/(?:Users|home|Volumes|private|tmp)\/[^\s]*/g,
                    "[已隐藏]",
                  )}
                </p>
              );
            }
            const { block, index } = node;
            if (block.type === "tool")
              return (
                <AssistantActivity
                  key={node.id}
                  steps={[block]}
                  running={isStreaming && !terminalMeta?.status}
                  accessToken={accessToken}
                  renderInlineMedia={false}
                />
              );
            if (block.type === "system_notice")
              return (
                <NativeChatNoticeRow
                  key={node.id}
                  title={block.message}
                  {...(block.details
                    ? {
                        detail: `整理了 ${block.details.compactedMessageCount} 条消息，约 ${block.details.beforeTokens.toLocaleString()} → ${block.details.afterTokens.toLocaleString()} tokens；保留 ${block.details.retainedMessageCount} 条近期消息。`,
                      }
                    : {})}
                />
              );
            if (block.type === "text")
              return (
                <MarkdownRenderer
                  key={node.id}
                  text={block.text}
                  showCursor={isStreaming && index === lastTextIdx}
                />
              );
            return null;
          })}
        </div>
      </NestedDisclosureProvider>
      <MediaDeliveryZone
        deliveries={projection.deliveries}
        accessToken={accessToken}
      />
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
      {isLatest &&
        !isStreaming &&
        projection.outcome !== "waiting_input" &&
        projection.outcome !== "canceled" &&
        projection.outcome !== "failed" &&
        projection.deliveries.some(({ artifact }) => artifact) &&
        onApplySuggestion &&
        suggestionProjection.suggestions.length > 0 && (
          <div className="space-y-1.5">
            <p className="text-xs text-muted-foreground">下一步建议</p>
            <div className="flex flex-wrap gap-1.5">
              {suggestionProjection.suggestions.map((suggestion, index) => (
                <button
                  type="button"
                  key={`${suggestion.id}-${index}`}
                  onClick={() => onApplySuggestion(suggestion.prompt)}
                  className="max-w-full rounded-md border border-border px-2 py-1 text-left text-xs text-foreground/85 hover:bg-foreground/[0.05] break-words [overflow-wrap:anywhere]"
                >
                  {suggestion.label}
                </button>
              ))}
            </div>
          </div>
        )}
    </motion.div>
  );
});

function TraceContent({
  steps,
  running,
  accessToken,
  sourceIndices,
}: {
  steps: TraceStep[];
  running: boolean;
  accessToken?: string | undefined;
  sourceIndices: Map<ContentBlock, number>;
}) {
  const chunks: Array<
    { text: string; key: string } | { steps: ActivityStep[]; key: string }
  > = [];
  steps.forEach((step, index) => {
    if (step.type === "text")
      chunks.push({ text: step.text, key: `text-${index}` });
    else {
      const previous = chunks.at(-1);
      if (previous && "steps" in previous) previous.steps.push(step);
      else chunks.push({ steps: [step], key: `activity-${index}` });
    }
  });
  return (
    <div className="space-y-2">
      {chunks.map((chunk) =>
        "text" in chunk ? (
          <MarkdownRenderer key={chunk.key} text={chunk.text} />
        ) : (
          <AssistantActivity
            key={chunk.key}
            steps={chunk.steps}
            segmentId={chunk.key}
            thinkingKey={(block) => `thinking-${sourceIndices.get(block)}`}
            running={running}
            accessToken={accessToken}
            renderInlineMedia={false}
            hideSource
          />
        ),
      )}
    </div>
  );
}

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
