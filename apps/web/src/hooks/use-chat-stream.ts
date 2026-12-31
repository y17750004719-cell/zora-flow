"use client";

import { useCallback } from "react";

import {
  type StreamEvent,
  type ToolBlock,
  accountSwitchNotice,
  compactionNotice,
  normalizeZoraError,
} from "@zora/shared";
import { sanitizeErrorMessage } from "../lib/error-message";
import type { Message } from "./use-chat-sessions";

type MessageUpdater = (
  targetSessionId: string,
  updater: (prev: Message[]) => Message[],
) => void;

/**
 * Extracts the stream event handling logic into a reusable hook.
 * Used by both the main send flow and the reconnection resume flow,
 * eliminating the ~70 lines of duplicated event-handling code.
 */
export function useChatStream(updateSessionMessages: MessageUpdater) {
  /**
   * Apply a single StreamEvent to the assistant message identified by assistantId
   * in the given session. This is the single source of truth for how events
   * mutate the message list.
   *
   * Edge case handling:
   * - Empty deltas are ignored to prevent unnecessary re-renders
   * - Missing assistantId in message list is tolerated (logged, not thrown)
   * - Duplicate tool.started events for the same toolCallId are safely deduplicated
   * - Unknown event types from newer server versions are silently ignored
   */
  const applyStreamEvent = useCallback(
    (event: StreamEvent, assistantId: string, sessionId: string) => {
      if (!assistantId || !sessionId) {
        console.warn(
          "[chat-stream] applyStreamEvent called with missing ids:",
          {
            assistantId,
            sessionId,
            eventType: event.type,
          },
        );
        return;
      }

      const update = (updater: (prev: Message[]) => Message[]) =>
        updateSessionMessages(sessionId, updater);

      switch (event.type) {
        case "context.updated": {
          update((prev) =>
            prev.map((message) =>
              message.id !== assistantId
                ? message
                : {
                    ...message,
                    contentBlocks: [
                      { type: "context_status", status: event.status },
                      ...message.contentBlocks.filter(
                        (block) => block.type !== "context_status",
                      ),
                    ],
                  },
            ),
          );
          break;
        }
        case "account.switched": {
          update((prev) =>
            prev.map((message) => {
              if (
                message.id !== assistantId ||
                message.contentBlocks.some(
                  (block) =>
                    block.type === "system_notice" &&
                    block.noticeType === "account_switched" &&
                    block.timestamp === event.timestamp,
                )
              )
                return message;
              return {
                ...message,
                contentBlocks: [
                  ...message.contentBlocks,
                  accountSwitchNotice(event),
                ],
              };
            }),
          );
          break;
        }
        case "context.compacted": {
          update((prev) =>
            prev.map((m) => {
              if (
                m.id !== assistantId ||
                m.contentBlocks.some(
                  (block) =>
                    block.type === "system_notice" &&
                    block.timestamp === event.timestamp,
                )
              )
                return m;
              return {
                ...m,
                contentBlocks: [...m.contentBlocks, compactionNotice(event)],
              };
            }),
          );
          break;
        }
        case "run.started": {
          // Use the server start time for the activity clock.
          update((prev) =>
            prev.map((m) => {
              if (m.id !== assistantId) return m;
              const startedAt = Date.parse(event.timestamp);
              if (!Number.isFinite(startedAt)) return m;
              return {
                ...m,
                startTime: Math.min(m.startTime ?? startedAt, startedAt),
              };
            }),
          );
          break;
        }

        case "message.delta": {
          // Skip truly empty deltas -- they cause unnecessary re-renders
          const delta = event.delta;
          if (delta === undefined || delta === null) break;

          update((prev) =>
            prev.map((m) => {
              if (m.id !== assistantId) return m;
              const blocks = [...m.contentBlocks];
              const last = blocks[blocks.length - 1];
              if (
                last &&
                last.type === "text" &&
                last.phase === event.phase &&
                (last.sourceMessageId === event.messageId ||
                  (event.phase === undefined &&
                    (!last.sourceMessageId || !event.messageId)))
              ) {
                blocks[blocks.length - 1] = {
                  ...last,
                  text: last.text + delta,
                };
              } else {
                if (last?.type === "thinking" && last.startedAt !== undefined) {
                  blocks[blocks.length - 1] = {
                    ...last,
                    durationMs: Math.max(
                      0,
                      Date.parse(event.timestamp) - last.startedAt,
                    ),
                  };
                }
                blocks.push({
                  type: "text",
                  text: delta,
                  sourceMessageId: event.messageId,
                  ...(event.phase ? { phase: event.phase } : {}),
                });
              }
              return { ...m, contentBlocks: blocks };
            }),
          );
          break;
        }

        case "message.phase": {
          update((prev) =>
            prev.map((m) =>
              m.id !== assistantId
                ? m
                : {
                    ...m,
                    contentBlocks: m.contentBlocks.map((block) =>
                      block.type === "text" &&
                      block.sourceMessageId === event.messageId
                        ? { ...block, phase: event.phase }
                        : block,
                    ),
                  },
            ),
          );
          break;
        }

        case "thinking.delta": {
          const delta = event.delta;
          if (delta === undefined || delta === null) break;

          update((prev) =>
            prev.map((m) => {
              if (m.id !== assistantId) return m;
              const blocks = [...m.contentBlocks];
              const last = blocks[blocks.length - 1];
              if (last && last.type === "thinking") {
                blocks[blocks.length - 1] = {
                  ...last,
                  thinking: last.thinking + delta,
                };
              } else {
                blocks.push({
                  type: "thinking",
                  thinking: delta,
                  startedAt: Date.parse(event.timestamp),
                });
              }
              return { ...m, contentBlocks: blocks };
            }),
          );
          break;
        }

        case "tool.started":
          update((prev) =>
            prev.map((m) => {
              if (m.id !== assistantId) return m;
              // Guard against duplicate tool.started events for the same toolCallId
              const alreadyExists = m.contentBlocks.some(
                (b) => b.type === "tool" && b.toolCallId === event.toolCallId,
              );
              if (alreadyExists) {
                const startedAt = Date.parse(event.timestamp);
                return {
                  ...m,
                  contentBlocks: m.contentBlocks.map((block) => {
                    if (
                      block.type !== "tool" ||
                      block.toolCallId !== event.toolCallId
                    )
                      return block;
                    const start = block.startedAt ?? startedAt;
                    return {
                      ...block,
                      ...(event.input
                        ? { input: { ...event.input, ...block.input } }
                        : {}),
                      startedAt: start,
                      ...(block.startedAt === undefined &&
                      block.completedAt !== undefined
                        ? { durationMs: Math.max(0, block.completedAt - start) }
                        : {}),
                    };
                  }),
                };
              }
              const newBlock: ToolBlock = {
                type: "tool",
                toolCallId: event.toolCallId,
                toolName: event.toolName,
                status: "running",
                startedAt: Date.parse(event.timestamp),
                ...(event.input ? { input: event.input } : {}),
              };
              const blocks = [...m.contentBlocks];
              const last = blocks.at(-1);
              if (last?.type === "thinking" && last.startedAt !== undefined) {
                blocks[blocks.length - 1] = {
                  ...last,
                  durationMs: Math.max(
                    0,
                    Date.parse(event.timestamp) - last.startedAt,
                  ),
                };
              }
              return { ...m, contentBlocks: [...blocks, newBlock] };
            }),
          );
          break;

        case "tool.updated":
          update((prev) =>
            prev.map((message) =>
              message.id !== assistantId
                ? message
                : {
                    ...message,
                    contentBlocks: message.contentBlocks.map((block) =>
                      block.type === "tool" &&
                      block.toolCallId === event.toolCallId &&
                      block.status === "running"
                        ? {
                            ...block,
                            toolName: event.toolName,
                            input: { ...block.input, ...event.input },
                          }
                        : block,
                    ),
                  },
            ),
          );
          break;

        case "tool.completed":
          update((prev) =>
            prev.map((m) => {
              if (m.id !== assistantId) return m;
              const found = m.contentBlocks.some(
                (block) =>
                  block.type === "tool" &&
                  block.toolCallId === event.toolCallId,
              );
              if (!found) {
                const completedAt = Date.parse(event.timestamp);
                const blocks = [...m.contentBlocks];
                const last = blocks.at(-1);
                if (last?.type === "thinking" && last.startedAt !== undefined)
                  blocks[blocks.length - 1] = {
                    ...last,
                    durationMs: Math.max(0, completedAt - last.startedAt),
                  };
                blocks.push({
                  type: "tool",
                  toolCallId: event.toolCallId,
                  toolName: event.toolName,
                  status: "completed",
                  completedAt,
                  input: event.input,
                  ...(event.durationMs !== undefined
                    ? { durationMs: event.durationMs }
                    : {}),
                  ...(event.output ? { output: event.output } : {}),
                  ...(event.outputSummary !== undefined
                    ? { outputSummary: event.outputSummary }
                    : {}),
                  ...(event.artifacts?.length
                    ? { artifacts: event.artifacts }
                    : {}),
                });
                return { ...m, contentBlocks: blocks };
              }
              return {
                ...m,
                contentBlocks: m.contentBlocks.map((block) => {
                  if (
                    block.type === "tool" &&
                    block.toolCallId === event.toolCallId
                  ) {
                    return {
                      ...block,
                      status: "completed" as const,
                      ...(event.input && Object.keys(event.input).length
                        ? { input: { ...block.input, ...event.input } }
                        : {}),
                      completedAt: Date.parse(event.timestamp),
                      ...(block.startedAt !== undefined
                        ? {
                            durationMs: Math.max(
                              0,
                              Date.parse(event.timestamp) - block.startedAt,
                            ),
                          }
                        : {}),
                      ...(event.output !== undefined
                        ? { output: event.output }
                        : {}),
                      ...(event.outputSummary !== undefined
                        ? { outputSummary: event.outputSummary }
                        : {}),
                      ...(event.artifacts?.length
                        ? { artifacts: event.artifacts }
                        : {}),
                    };
                  }
                  return block;
                }),
              };
            }),
          );
          break;

        case "run.failed":
        case "run.canceled":
        case "run.completed": {
          const completedAt = Date.parse(event.timestamp);
          const status =
            event.type === "run.failed"
              ? "failed"
              : event.type === "run.canceled"
                ? "canceled"
                : "completed";
          const error =
            event.type === "run.failed"
              ? normalizeZoraError(event.error)
              : null;
          const reason = error
            ? sanitizeErrorMessage(
                error.message,
                "处理过程中遇到问题，请重试。",
              )
            : null;
          if (error)
            console.error("[chat-stream] run.failed:", {
              code: error.code,
              message: error.message,
            });
          const notice =
            status === "canceled"
              ? "已停止生成。"
              : reason
                ? `抱歉，处理失败：${reason}`
                : null;
          const interruptedTool =
            status === "canceled"
              ? "已停止生成。"
              : reason
                ? `处理失败：${reason}`
                : "处理失败：Agent 已结束，但未收到工具结果。";
          update((prev) =>
            prev.map((message) => {
              if (message.id !== assistantId || message.activityMeta?.status)
                return message;
              const activityMeta = {
                status,
                completedAt,
                ...(message.startTime !== undefined
                  ? {
                      startedAt: message.startTime,
                      durationMs: Math.max(0, completedAt - message.startTime),
                    }
                  : {}),
              } as const;
              const blocks = message.contentBlocks.map((block) => {
                const durationMs =
                  "startedAt" in block && block.startedAt !== undefined
                    ? Math.max(0, completedAt - block.startedAt)
                    : undefined;
                if (block.type === "tool" && block.status === "running")
                  return {
                    ...block,
                    status: "completed" as const,
                    outputSummary: interruptedTool,
                    completedAt,
                    ...(durationMs !== undefined ? { durationMs } : {}),
                  };
                if (
                  block.type === "thinking" &&
                  block.durationMs === undefined &&
                  durationMs !== undefined
                )
                  return { ...block, durationMs };
                return block;
              });
              if (
                notice &&
                !blocks.some(
                  (block) =>
                    block.type === "text" && block.text.includes(notice),
                )
              ) {
                const last = blocks.at(-1);
                if (status === "failed" && last?.type === "text") {
                  blocks[blocks.length - 1] = {
                    ...last,
                    text: `${last.text}\n\n${notice}`,
                  };
                } else {
                  blocks.push({ type: "text", text: notice });
                }
              }
              return { ...message, contentBlocks: blocks, activityMeta };
            }),
          );
          break;
        }

        default:
          // Unknown event types are silently ignored -- new event types may be
          // added server-side before the frontend is updated
          break;
      }

      if (
        (event.type === "run.completed" ||
          event.type === "run.canceled" ||
          event.type === "run.failed") &&
        event.assistantMessageId
      ) {
        const savedId = event.assistantMessageId;
        update((messages) => {
          // Reconnect may have fetched the saved reply before replaying its terminal event.
          if (messages.some((message) => message.id === savedId)) {
            const optimistic = messages.find(
              (message) => message.id === assistantId,
            );
            return messages
              .filter(
                (message) =>
                  message.id !== assistantId || message.id === savedId,
              )
              .map((message) =>
                message.id === savedId && optimistic && savedId !== assistantId
                  ? {
                      ...message,
                      clientKey: optimistic.clientKey ?? optimistic.id,
                      ...(optimistic.startTime === undefined
                        ? {}
                        : { startTime: optimistic.startTime }),
                      ...(optimistic.activityMeta === undefined
                        ? {}
                        : { activityMeta: optimistic.activityMeta }),
                    }
                  : message,
              );
          }
          return messages.map((message) =>
            message.id === assistantId
              ? {
                  ...message,
                  clientKey: message.clientKey ?? message.id,
                  id: savedId,
                  pending: false,
                }
              : message,
          );
        });
      }
    },
    [updateSessionMessages],
  );

  return { applyStreamEvent };
}
