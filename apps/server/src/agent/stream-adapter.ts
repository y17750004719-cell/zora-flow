import type { AIMessage, AIMessageChunk } from "@langchain/core/messages";
import {
  AIMessageChunk as AIMessageChunkClass,
  AIMessage as AIMessageClass,
} from "@langchain/core/messages";
import type { StreamEvent } from "@zora/shared";
import { planEvent } from "./plan-events.js";
import {
  extractChunkText,
  formatToolCompletedEvent,
  formatToolStartedEvent,
  isRecord,
  parseToolOutputRecord,
} from "./tool-stream-events.js";

import { contextCompactedEventSchema, streamEventSchema } from "@zora/shared";
import {
  contextStatusSchema,
  redactMediaDetailText,
  tokenUsageSchema,
  visualCheckSummarySchema,
} from "@zora/shared";
import type { TokenUsage } from "@zora/shared";
import {
  classifyRunError,
  sanitizeErrorForClient,
} from "../utils/error-sanitizer.js";
import { structuredLogger } from "../utils/structured-logger.js";
import { PerformanceMetricsCollector } from "./performance-metrics.js";
import {
  INTERNAL_MODEL_TAGS,
  addUsage,
  extractUsage,
  sumReportedUsage,
} from "./token-usage.js";

/**
 * Shape of a LangChain v2 stream event from `streamEvents()`.
 */
type LangChainStreamEvent = {
  event: string;
  name?: string;
  data?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
  run_id?: string;
  tags?: string[];
  parent_ids?: string[];
};

type AdaptDeepAgentStreamOptions = {
  conversationId: string;
  now?: () => string;
  runId: string;
  sessionId: string;
  signal?: AbortSignal;
  stream: AsyncIterable<LangChainStreamEvent | unknown>;
  monotonicNow?: () => number;
};

/**
 * Sub-agent parent tool names whose inner tools should have their
 * artifacts suppressed (the parent re-emits the completed media result).
 */
const SUB_AGENT_PARENT_TOOLS = new Set(["video_generate"]);
/** Inner tools that may be suppressed when running inside a sub-agent. */
const INNER_SUB_AGENT_TOOLS = new Set(["generate_video"]);

function todoCallId(data: unknown): string | undefined {
  if (!isRecord(data)) return undefined;
  const input = isRecord(data.input) ? data.input : undefined;
  const call = isRecord(input?.tool_call) ? input.tool_call : undefined;
  const output = isRecord(data.output) ? data.output : undefined;
  return (
    readString(data.toolCallId) ??
    readString(data.tool_call_id) ??
    readString(call?.id) ??
    readString(input?.id) ??
    readString(output?.tool_call_id)
  );
}

function todoSnapshot(value: unknown): unknown {
  if (typeof value === "string") {
    try {
      return todoSnapshot(JSON.parse(value));
    } catch {
      return undefined;
    }
  }
  if (!isRecord(value)) return undefined;
  if (Array.isArray(value.todos)) return value.todos;
  for (const key of ["args", "input", "tool_call", "update"]) {
    const found = todoSnapshot(value[key]);
    if (found !== undefined) return found;
  }
  return undefined;
}

export async function* adaptDeepAgentStream(
  options: AdaptDeepAgentStreamOptions,
): AsyncGenerator<StreamEvent> {
  const now = options.now ?? (() => new Date().toISOString());
  const pendingVisualChecks: Array<{ ids: string[]; visualCheck: unknown }> =
    [];
  const completedImages: Array<{
    ids: string[];
    event: Extract<StreamEvent, { type: "tool.completed" }>;
  }> = [];
  const seenCompletedToolCalls = new Set<string>();
  const seenTodoSnapshots = new Set<string>();
  const seenStreamedMessageIds = new Set<string>();
  const phasedMessageIds = new Set<string>();
  let lastTextMessageId: string | undefined;
  const silentTools = new Set([
    "remember_fact",
    "forget_fact",
    "update_soul",
    "suggest_next_steps",
  ]);
  const seenStartedToolCalls = new Set<string>();
  /** Tracks active sub-agent parent runs so we can detect nested inner tools. */
  const activeSubAgentRuns = new Set<string>();
  const seenCompactions = new Set<string>();
  const metrics = new PerformanceMetricsCollector(options.monotonicNow);
  const requestUsage = new Map<string, TokenUsage>();
  const completedRequests = new Set<string>();
  const totalUsage = () => sumReportedUsage([...requestUsage.values()]);

  yield {
    conversationId: options.conversationId,
    runId: options.runId,
    sessionId: options.sessionId,
    timestamp: now(),
    type: "run.started",
  };

  if (options.signal?.aborted) {
    yield canceledEvent(options.runId, now, totalUsage());
    return;
  }

  try {
    for await (const rawEvent of options.stream) {
      if (options.signal?.aborted) {
        yield canceledEvent(options.runId, now, totalUsage());
        return;
      }

      if (!isStreamEvent(rawEvent)) {
        continue;
      }

      const evt = rawEvent;

      metrics.observe(evt);
      if (evt.event === "on_chat_model_error" && evt.run_id)
        requestUsage.delete(evt.run_id);

      if (
        evt.event === "on_custom_event" &&
        evt.name === "zora.visual_check.recorded"
      ) {
        const parsed = visualCheckSummarySchema.safeParse(
          evt.data?.visualCheck,
        );
        if (parsed.success) {
          const ids = [
            evt.data?.toolCallId,
            evt.data?.jobId,
            evt.data?.assetId,
            ...(evt.parent_ids ?? []),
          ].filter(
            (id): id is string => typeof id === "string" && id.length > 0,
          );
          const clean = (text: string) =>
            redactMediaDetailText(text).replace(
              /\/(?:Users|home|Volumes|private|tmp)\/[^\s]*/g,
              "[已隐藏]",
            );
          const visualCheck = {
            ...parsed.data,
            passedChecks: parsed.data.passedChecks.map(clean),
            objectiveIssues: parsed.data.objectiveIssues.map(clean),
            suggestedTweaks: parsed.data.suggestedTweaks.map(clean),
          };
          const index = completedImages.findIndex((item) =>
            ids.some((id) => item.ids.includes(id)),
          );
          if (index >= 0) {
            const [item] = completedImages.splice(index, 1);
            if (item) {
              const { artifacts: _artifacts, ...event } = item.event;
              yield { ...event, output: { ...item.event.output, visualCheck } };
            }
          } else pendingVisualChecks.push({ ids, visualCheck });
        }
        continue;
      }

      if (
        evt.event === "on_custom_event" &&
        evt.name === "zora.usage.recorded"
      ) {
        const usage = tokenUsageSchema.safeParse(evt.data?.usage);
        if (usage.success && typeof evt.data?.id === "string")
          requestUsage.set(evt.data.id, usage.data);
        if (typeof evt.data?.id === "string")
          completedRequests.add(evt.data.id);
        continue;
      }

      if (
        evt.event === "on_custom_event" &&
        (evt.name === "zora.user_question.requested" ||
          evt.name === "zora.user_question.resolved")
      ) {
        const requested = evt.name.endsWith("requested");
        const parsed = streamEventSchema.safeParse({
          type: requested
            ? "user_question.requested"
            : "user_question.resolved",
          runId: options.runId,
          timestamp: now(),
          [requested ? "request" : "resolution"]: evt.data,
        });
        if (parsed.success) yield parsed.data;
        continue;
      }

      if (evt.tags?.some((tag) => INTERNAL_MODEL_TAGS.has(tag))) continue;

      if (
        evt.event === "on_chat_model_stream" ||
        evt.event === "on_chat_model_end"
      ) {
        if (evt.run_id && evt.event === "on_chat_model_end")
          completedRequests.add(evt.run_id);
        const usage = extractUsage(
          evt.event === "on_chat_model_end"
            ? evt.data?.output
            : evt.data?.chunk,
        );
        if (usage && evt.run_id)
          requestUsage.set(
            evt.run_id,
            evt.event === "on_chat_model_end"
              ? usage
              : addUsage(requestUsage.get(evt.run_id), usage),
          );
      }
      if (
        evt.event === "on_custom_event" &&
        evt.name === "zora.context.updated"
      ) {
        const parsed = contextStatusSchema.safeParse(evt.data);
        if (parsed.success)
          yield {
            type: "context.updated",
            runId: options.runId,
            timestamp: now(),
            status: parsed.data,
          };
        continue;
      }

      if (
        evt.event === "on_custom_event" &&
        evt.name === "zora.context.compacted"
      ) {
        const parsed = contextCompactedEventSchema.safeParse({
          type: "context.compacted",
          runId: options.runId,
          timestamp: now(),
          metadata: evt.data,
        });
        if (parsed.success && parsed.data.metadata) {
          const key = `${parsed.data.metadata.historyVersion}:${evt.run_id}`;
          if (!seenCompactions.has(key)) {
            seenCompactions.add(key);
            yield parsed.data;
          }
        }
        continue;
      }

      // Per-token streaming from the chat model
      if (evt.event === "on_chat_model_stream") {
        const chunk = evt.data?.chunk;
        if (!chunk) continue;

        // Skip chunks that are tool calls (no text to emit)
        if (
          AIMessageChunkClass.isInstance(chunk) ||
          AIMessageClass.isInstance(chunk)
        ) {
          const msg = chunk as AIMessageChunk | AIMessage;
          if ((msg.tool_calls?.length ?? 0) > 0) continue;
        }

        const messageId =
          (chunk as { id?: string }).id ?? `message_${options.runId}`;

        const content = (chunk as { content: unknown }).content;

        // Handle array content (e.g. Gemini thinking + text blocks)
        if (Array.isArray(content)) {
          for (const part of content) {
            if (
              part &&
              typeof part === "object" &&
              (part.type === "thinking" || part.type === "reasoning")
            ) {
              const delta: unknown = part[part.type];
              if (typeof delta === "string" && delta) {
                yield {
                  type: "thinking.delta" as const,
                  runId: options.runId,
                  messageId,
                  delta,
                  timestamp: now(),
                };
              }
            } else {
              const text =
                typeof part === "string"
                  ? part
                  : part &&
                      typeof part === "object" &&
                      "text" in part &&
                      typeof (part as { text: unknown }).text === "string"
                    ? (part as { text: string }).text
                    : "";
              if (text) {
                seenStreamedMessageIds.add(messageId);
                lastTextMessageId = messageId;
                yield {
                  type: "message.delta" as const,
                  runId: options.runId,
                  messageId,
                  delta: text,
                  timestamp: now(),
                };
              }
            }
          }
          continue;
        }

        // String content (normal text)
        const delta = extractChunkText(chunk);
        if (!delta) continue;

        seenStreamedMessageIds.add(messageId);
        lastTextMessageId = messageId;
        yield {
          delta,
          messageId,
          runId: options.runId,
          timestamp: now(),
          type: "message.delta",
        };
      }

      // Fallback: complete message from non-streaming model (on_chat_model_end)
      if (evt.event === "on_chat_model_end") {
        const output = evt.data?.output;
        if (!output) continue;

        if (
          AIMessageClass.isInstance(output) ||
          AIMessageChunkClass.isInstance(output)
        ) {
          const msg = output as AIMessage | AIMessageChunk;
          const messageId = msg.id ?? `message_${options.runId}`;

          const hasWorkingTool = (msg.tool_calls ?? []).some(
            (call) => !silentTools.has(call.name),
          );
          const delta = extractChunkText(msg);
          if (!seenStreamedMessageIds.has(messageId) && delta) {
            seenStreamedMessageIds.add(messageId);
            lastTextMessageId = messageId;
            yield {
              type: "message.delta",
              delta,
              messageId,
              runId: options.runId,
              timestamp: now(),
            };
          }
          if (
            seenStreamedMessageIds.has(messageId) &&
            !phasedMessageIds.has(messageId)
          ) {
            phasedMessageIds.add(messageId);
            yield {
              type: "message.phase",
              messageId,
              phase: hasWorkingTool ? "progress" : "final",
              runId: options.runId,
              timestamp: now(),
            };
          }
        }
        continue;
      }

      // Tool execution started
      if (evt.event === "on_tool_start") {
        const toolName = evt.name ?? "unknown_tool";
        if (
          !silentTools.has(toolName) &&
          lastTextMessageId &&
          !phasedMessageIds.has(lastTextMessageId)
        ) {
          phasedMessageIds.add(lastTextMessageId);
          yield {
            type: "message.phase",
            messageId: lastTextMessageId,
            phase: "progress",
            runId: options.runId,
            timestamp: now(),
          };
        }
        // Use run_id as the tool call identifier for consistent start/end pairing
        const toolCallId =
          readString(evt.run_id) ??
          todoCallId(evt.data) ??
          `tool_${Date.now()}`;

        if (seenStartedToolCalls.has(toolCallId)) continue;
        seenStartedToolCalls.add(toolCallId);

        // Track sub-agent parent tools so we can detect nested inner calls.
        if (SUB_AGENT_PARENT_TOOLS.has(toolName)) {
          activeSubAgentRuns.add(toolCallId);
        }

        if (toolName === "write_todos") {
          const input = evt.data?.input;
          const plan = planEvent(options.runId, now(), todoSnapshot(input));
          if (plan) {
            seenTodoSnapshots.add(toolCallId);
            yield plan;
          }
          continue;
        }

        yield formatToolStartedEvent(
          { runId: options.runId, timestamp: now(), toolCallId, toolName },
          evt.data?.input,
        );
        continue;
      }

      // Tool execution completed
      if (evt.event === "on_tool_end") {
        const toolName = evt.name ?? "unknown_tool";
        // Use run_id for consistent pairing with on_tool_start
        const toolCallId =
          readString(evt.run_id) ??
          todoCallId(evt.data) ??
          `tool_${Date.now()}`;

        if (seenCompletedToolCalls.has(toolCallId)) continue;
        seenCompletedToolCalls.add(toolCallId);

        const output = evt.data?.output;
        if (toolName === "write_todos") {
          if (!seenTodoSnapshots.has(toolCallId)) {
            const plan = planEvent(options.runId, now(), todoSnapshot(output));
            if (plan) yield plan;
          }
          continue;
        }

        // When an inner tool runs inside an active sub-agent parent,
        // suppress its artifacts because the parent will re-emit them.
        const isNestedInSubAgent =
          INNER_SUB_AGENT_TOOLS.has(toolName) && activeSubAgentRuns.size > 0;
        const completed = formatToolCompletedEvent(
          { runId: options.runId, timestamp: now(), toolCallId, toolName },
          output,
          isNestedInSubAgent,
        );
        if (toolName === "generate_image") {
          const record = parseToolOutputRecord(output);
          const ids = [
            toolCallId,
            todoCallId(evt.data),
            record?.jobId,
            record?.assetId,
          ].filter((id): id is string => typeof id === "string");
          completedImages.push({ ids, event: completed });
          const index = pendingVisualChecks.findIndex((entry) =>
            ids.some((id) => entry.ids.includes(id)),
          );
          if (index >= 0) {
            const [entry] = pendingVisualChecks.splice(index, 1);
            if (entry)
              completed.output = {
                ...completed.output,
                visualCheck: entry.visualCheck,
              };
          }
        }
        yield completed;

        // Clean up sub-agent parent tracking after its tool.completed is emitted.
        if (SUB_AGENT_PARENT_TOOLS.has(toolName)) {
          activeSubAgentRuns.delete(toolCallId);
        }
      }
    }
  } catch (error) {
    if (isAbortError(error) || options.signal?.aborted) {
      yield canceledEvent(options.runId, now, totalUsage());
      return;
    }

    const message = sanitizeErrorForClient(error);
    const errorCode = classifyRunError(error);
    structuredLogger.error("agent_stream_failed", {
      runId: options.runId,
      error: message,
      errorCode,
    });

    yield {
      ...(requestUsage.size ? { usage: totalUsage() } : {}),
      error: {
        code: "run_failed",
        message,
        details: { errorCode },
      },
      runId: options.runId,
      timestamp: now(),
      type: "run.failed",
    };
    return;
  }

  if (options.signal?.aborted) {
    yield canceledEvent(options.runId, now, totalUsage());
    return;
  }

  yield {
    ...(requestUsage.size
      ? {
          usage: sumReportedUsage(
            [...requestUsage]
              .filter(([id]) => completedRequests.has(id))
              .map(([, usage]) => usage),
          ),
        }
      : {}),
    performance: metrics.snapshot(),
    runId: options.runId,
    timestamp: now(),
    type: "run.completed",
  };
}

function canceledEvent(
  runId: string,
  now: () => string,
  usage?: TokenUsage,
): StreamEvent {
  return {
    ...(usage ? { usage } : {}),
    runId,
    timestamp: now(),
    type: "run.canceled",
  };
}

/**
 * LangChain sub-agent tools return a Command object whose real payload
 * lives inside update.messages[0].kwargs.content (a JSON string).
 * Unwrap it so extractArtifacts can find the media result at the top level.
 */
function isAbortError(error: unknown) {
  return (
    error instanceof Error &&
    (error.name === "AbortError" ||
      error.message === "This operation was aborted")
  );
}

function isStreamEvent(value: unknown): value is LangChainStreamEvent {
  return (
    value !== null &&
    typeof value === "object" &&
    "event" in value &&
    typeof (value as { event: unknown }).event === "string"
  );
}

function readString(value: unknown) {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}
