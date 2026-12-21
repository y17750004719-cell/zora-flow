import type {
  AIMessage,
  AIMessageChunk,
  ToolMessage,
} from "@langchain/core/messages";
import {
  AIMessageChunk as AIMessageChunkClass,
  AIMessage as AIMessageClass,
  ToolMessage as ToolMessageClass,
} from "@langchain/core/messages";
import {
  VISUAL_REFERENCE_TOOLS,
  VISUAL_TOOL_OUTPUT_SIZE_LIMIT,
} from "../features/web-images/web-reference-images.js";

import {
  imageArtifactSchema,
  mediaGenerationDetailsSchema,
  publicMediaModel,
  readImageGenerationToolInput,
  readMediaGenerationParams,
  redactMediaDetailText,
  videoArtifactSchema,
} from "@zora/shared";
import type { StreamEvent, ToolArtifact } from "@zora/shared";

import { contextCompactedEventSchema } from "@zora/shared";
import { contextStatusSchema, tokenUsageSchema } from "@zora/shared";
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
const MEDIA_TOOLS = new Set(["generate_image", "generate_video"]);
const INNER_SUB_AGENT_TOOLS = new Set(["generate_video"]);

export async function* adaptDeepAgentStream(
  options: AdaptDeepAgentStreamOptions,
): AsyncGenerator<StreamEvent> {
  const now = options.now ?? (() => new Date().toISOString());
  const seenCompletedToolCalls = new Set<string>();
  const seenStreamedMessageIds = new Set<string>();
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
        evt.name === "zora.usage.recorded"
      ) {
        const usage = tokenUsageSchema.safeParse(evt.data?.usage);
        if (usage.success && typeof evt.data?.id === "string")
          requestUsage.set(evt.data.id, usage.data);
        if (typeof evt.data?.id === "string")
          completedRequests.add(evt.data.id);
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
        if (parsed.success) {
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

          // Skip if this was a tool call message (tool lifecycle via on_tool_*)
          if ((msg.tool_calls?.length ?? 0) > 0) continue;
          if (seenStreamedMessageIds.has(messageId)) continue;

          const delta = extractChunkText(msg);
          if (!delta) continue;

          yield {
            delta,
            messageId,
            runId: options.runId,
            timestamp: now(),
            type: "message.delta",
          };
        }
        continue;
      }

      // Tool execution started
      if (evt.event === "on_tool_start") {
        const toolName = evt.name ?? "unknown_tool";
        // Use run_id as the tool call identifier for consistent start/end pairing
        const toolCallId = readString(evt.run_id) ?? `tool_${Date.now()}`;

        if (seenStartedToolCalls.has(toolCallId)) continue;
        seenStartedToolCalls.add(toolCallId);

        // Extract tool input arguments for frontend display
        const rawInput = evt.data?.input;
        const toolInput =
          toolName === "generate_image"
            ? readImageGenerationToolInput(rawInput)
            : rawInput &&
                typeof rawInput === "object" &&
                !Array.isArray(rawInput)
              ? (rawInput as Record<string, unknown>)
              : undefined;

        // Track sub-agent parent tools so we can detect nested inner calls.
        if (SUB_AGENT_PARENT_TOOLS.has(toolName)) {
          activeSubAgentRuns.add(toolCallId);
        }

        yield {
          runId: options.runId,
          timestamp: now(),
          toolCallId,
          toolName,
          ...(toolInput
            ? {
                input: MEDIA_TOOLS.has(toolName)
                  ? mediaToolInput(toolInput)
                  : toolInput,
              }
            : {}),
          type: "tool.started",
        };
        continue;
      }

      // Tool execution completed
      if (evt.event === "on_tool_end") {
        const toolName = evt.name ?? "unknown_tool";
        // Use run_id for consistent pairing with on_tool_start
        const toolCallId = readString(evt.run_id) ?? `tool_${Date.now()}`;

        if (seenCompletedToolCalls.has(toolCallId)) continue;
        seenCompletedToolCalls.add(toolCallId);

        const output = evt.data?.output;

        // When an inner tool runs inside an active sub-agent parent,
        // suppress its artifacts because the parent will re-emit them.
        const isNestedInSubAgent =
          INNER_SUB_AGENT_TOOLS.has(toolName) && activeSubAgentRuns.size > 0;
        const visualReference = VISUAL_REFERENCE_TOOLS.has(toolName);
        const extractedArtifacts =
          isNestedInSubAgent || visualReference
            ? undefined
            : extractArtifacts(output);
        const extractedOutput = extractOutput(
          output,
          (extractedArtifacts?.length ?? 0) > 0,
          MEDIA_TOOLS.has(toolName),
          visualReference ? VISUAL_TOOL_OUTPUT_SIZE_LIMIT : OUTPUT_SIZE_LIMIT,
        );
        const outputSummary = summarizeOutput(output);
        yield {
          output: extractedOutput,
          outputSummary:
            MEDIA_TOOLS.has(toolName) && outputSummary
              ? redactMediaDetailText(outputSummary).slice(0, 1000)
              : outputSummary,
          artifacts: extractedArtifacts,
          runId: options.runId,
          timestamp: now(),
          toolCallId,
          toolName,
          type: "tool.completed",
        };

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
function unwrapCommandOutput(
  record: Record<string, unknown>,
): Record<string, unknown> {
  if (record.lg_name !== "Command") return record;
  try {
    const update = record.update;
    if (!isRecord(update)) return record;
    const messages = update.messages;
    if (!Array.isArray(messages) || messages.length === 0) return record;
    const first = messages[0];
    if (!isRecord(first)) return record;
    const kwargs = isRecord(first.kwargs) ? first.kwargs : undefined;
    const content = kwargs?.content ?? first.content;
    if (typeof content !== "string") return record;
    const inner = JSON.parse(content);
    if (inner && typeof inner === "object")
      return inner as Record<string, unknown>;
  } catch {
    // fall through
  }
  return record;
}

const ARTIFACT_KEYS = new Set([
  "url",
  "imageUrl",
  "videoUrl",
  "durationSeconds",
  "mimeType",
  "width",
  "height",
]);
const OUTPUT_SIZE_LIMIT = 10240; // 10KB

function mediaToolInput(input: Record<string, unknown>) {
  const { title, prompt, inputImages, inputVideo, keyframes, model } = input;
  const {
    svg,
    pluginOptions: _pluginOptions,
    ...params
  } = readMediaGenerationParams(input);
  return {
    ...params,
    ...(svg ? { svg: { ...svg, model: publicMediaModel(svg.model) } } : {}),
    ...(typeof title === "string"
      ? { title: redactMediaDetailText(title) }
      : {}),
    ...(typeof prompt === "string"
      ? { prompt: redactMediaDetailText(prompt) }
      : {}),
    ...(publicMediaModel(model) ? { model: publicMediaModel(model) } : {}),
    inputImageCount:
      (Array.isArray(inputImages) ? inputImages.length : 0) +
      (Array.isArray(keyframes) ? keyframes.length : 0),
    hasInputVideo: typeof inputVideo === "string" && Boolean(inputVideo),
  };
}

// Identifiers consumed by polling/artifact reconciliation are never shown in the details panel.
const mediaToolOutputKeys = new Set([
  "assetId",
  "jobId",
  "canvasNodeId",
  "jobType",
  "jobPending",
  "errorCode",
  "error",
  "canvasInsertError",
  "summary",
  "title",
]);

function extractOutput(
  output: unknown,
  hasArtifacts: boolean,
  mediaTool: boolean,
  sizeLimit: number,
): Record<string, unknown> | undefined {
  const unwrapped = parseToolOutputRecord(output);
  if (!unwrapped) return undefined;

  // Strip artifact keys if artifacts were extracted
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(unwrapped)) {
    if (mediaTool && !mediaToolOutputKeys.has(key)) continue;
    if (hasArtifacts && ARTIFACT_KEYS.has(key)) continue;
    result[key] =
      mediaTool &&
      typeof value === "string" &&
      ["error", "canvasInsertError", "summary", "title"].includes(key)
        ? redactMediaDetailText(value).slice(0, 1000)
        : value;
  }

  if (mediaTool) {
    const details = mediaGenerationDetailsSchema.safeParse(
      unwrapped.generationDetails,
    );
    if (details.success) result.generationDetails = details.data;
  }

  // Skip if empty after stripping
  if (Object.keys(result).length === 0) return undefined;

  // Size limit check
  const serialized = JSON.stringify(result);
  if (
    (sizeLimit === OUTPUT_SIZE_LIMIT
      ? serialized.length
      : Buffer.byteLength(serialized)) > sizeLimit
  )
    return undefined;

  return result;
}

function parseToolOutputRecord(output: unknown) {
  const text = ToolMessageClass.isInstance(output)
    ? extractChunkText(output)
    : typeof output === "string"
      ? output
      : isRecord(output)
        ? JSON.stringify(output)
        : "";
  const parsed = tryParseJson(text);
  // LangChain Command responses carry the structured result in update.messages.
  return isRecord(parsed) && !Array.isArray(parsed)
    ? unwrapCommandOutput(parsed)
    : undefined;
}

function extractArtifacts(output: unknown): ToolArtifact[] | undefined {
  const record = parseToolOutputRecord(output);
  if (!record) return undefined;
  const artifacts: ToolArtifact[] = [];
  const metadata = Object.fromEntries(
    ["canvasNodeId", "canvasInsertError", "assetId", "jobId"].flatMap((key) =>
      typeof record[key] === "string" ? [[key, record[key]]] : [],
    ),
  );

  // New format: sub-agent structured response with a media URL.
  if (typeof record.url === "string" && record.url.length > 0) {
    const candidate: Record<string, unknown> = {
      type: "image" as const,
      ...metadata,
      url: record.url,
      mimeType: (record.mimeType as string) ?? "image/png",
      width: typeof record.width === "number" ? record.width : 512,
      height: typeof record.height === "number" ? record.height : 512,
    };
    if (typeof record.title === "string" && record.title.length > 0) {
      candidate.title = record.title;
    }
    const result = imageArtifactSchema.safeParse(candidate);
    if (result.success) {
      artifacts.push(result.data);
    }
  }

  // Legacy format: direct tool response with imageUrl
  if (artifacts.length === 0 && typeof record.imageUrl === "string") {
    const candidate: Record<string, unknown> = {
      type: "image" as const,
      ...metadata,
      url: record.imageUrl,
      mimeType: record.mimeType,
      width: record.width,
      height: record.height,
    };
    if (typeof record.title === "string" && record.title.length > 0) {
      candidate.title = record.title;
    }
    const result = imageArtifactSchema.safeParse(candidate);
    if (result.success) {
      artifacts.push(result.data);
    }
  }

  // Video format: tool response with videoUrl from generate_video
  if (typeof record.videoUrl === "string" && record.videoUrl.length > 0) {
    const candidate: Record<string, unknown> = {
      type: "video" as const,
      ...metadata,
      url: record.videoUrl,
      mimeType: (record.mimeType as string) ?? "video/mp4",
      width: typeof record.width === "number" ? record.width : 1280,
      height: typeof record.height === "number" ? record.height : 720,
    };
    if (typeof record.durationSeconds === "number") {
      candidate.durationSeconds = record.durationSeconds;
    }
    // Prefer LLM-authored title, then original prompt, then technical summary
    if (typeof record.title === "string" && record.title.length > 0) {
      candidate.title = record.title.slice(0, 120);
    } else if (typeof record.prompt === "string") {
      candidate.title = record.prompt.slice(0, 200);
    } else if (typeof record.summary === "string") {
      candidate.title = record.summary.slice(0, 100);
    }
    const result = videoArtifactSchema.safeParse(candidate);
    if (result.success) {
      artifacts.push(result.data);
    }
  }

  return artifacts.length > 0 ? artifacts : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * Extract text from a chat model stream chunk.
 */
function extractChunkText(chunk: unknown): string {
  if (!chunk || typeof chunk !== "object") return "";

  // AIMessageChunk / AIMessage with string content
  if ("content" in chunk) {
    const content = (chunk as { content: unknown }).content;
    if (typeof content === "string") return content;

    if (Array.isArray(content)) {
      return content
        .map((part) => {
          if (typeof part === "string") return part;
          if (
            part &&
            typeof part === "object" &&
            "text" in part &&
            typeof part.text === "string"
          ) {
            return part.text;
          }
          return "";
        })
        .join("");
    }
  }

  return "";
}

function summarizeOutput(output: unknown): string | undefined {
  if (ToolMessageClass.isInstance(output)) {
    const textContent = extractChunkText(output);
    const parsed = tryParseJson(textContent);
    if (
      parsed &&
      typeof parsed === "object" &&
      "summary" in parsed &&
      typeof parsed.summary === "string"
    ) {
      return parsed.summary;
    }
    return textContent || undefined;
  }

  if (output && typeof output === "object") {
    const serialized = JSON.stringify(output);
    const parsed = tryParseJson(serialized);
    if (
      parsed &&
      typeof parsed === "object" &&
      "summary" in parsed &&
      typeof parsed.summary === "string"
    ) {
      return parsed.summary;
    }
    return serialized.length > 200
      ? `${serialized.slice(0, 197)}...`
      : serialized;
  }

  if (typeof output === "string") return output || undefined;
  return undefined;
}

function tryParseJson(value: unknown) {
  if (typeof value !== "string") return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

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
