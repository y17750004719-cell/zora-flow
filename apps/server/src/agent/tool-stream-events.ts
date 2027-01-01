import { ToolMessage as ToolMessageClass } from "@langchain/core/messages";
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

const MEDIA_TOOLS = new Set(["generate_image", "generate_video"]);

type ToolEventIdentity = Pick<
  Extract<StreamEvent, { type: "tool.started" }>,
  "runId" | "timestamp" | "toolCallId" | "toolName"
>;

export function formatToolStartedEvent(
  identity: ToolEventIdentity,
  rawInput: unknown,
): Extract<StreamEvent, { type: "tool.started" }> {
  const { toolName } = identity;
  // Extract tool input arguments for frontend display
  const toolInput =
    toolName === "generate_image"
      ? readImageGenerationToolInput(rawInput)
      : rawInput && typeof rawInput === "object" && !Array.isArray(rawInput)
        ? (rawInput as Record<string, unknown>)
        : undefined;

  return {
    ...identity,
    ...(toolInput
      ? {
          input: MEDIA_TOOLS.has(toolName)
            ? mediaToolInput(toolInput)
            : toolInput,
        }
      : {}),
    type: "tool.started",
  };
}

export function formatToolCompletedEvent(
  identity: ToolEventIdentity,
  output: unknown,
  isNestedInSubAgent = false,
): Extract<StreamEvent, { type: "tool.completed" }> {
  const { toolName } = identity;
  const visualReference = VISUAL_REFERENCE_TOOLS.has(toolName);
  const extractedArtifacts =
    isNestedInSubAgent ||
    visualReference ||
    toolName === "web_search" ||
    toolName === "web_fetch"
      ? undefined
      : extractArtifacts(output);
  const extractedOutput = extractOutput(
    output,
    (extractedArtifacts?.length ?? 0) > 0,
    MEDIA_TOOLS.has(toolName),
    visualReference
      ? VISUAL_TOOL_OUTPUT_SIZE_LIMIT
      : toolName === "web_search"
        ? 48 * 1024
        : toolName === "web_fetch"
          ? 64 * 1024
          : toolName === "ask_user"
            ? 100_000
            : OUTPUT_SIZE_LIMIT,
    toolName,
  );
  const outputSummary = summarizeOutput(output);
  return {
    output: extractedOutput,
    outputSummary:
      MEDIA_TOOLS.has(toolName) && outputSummary
        ? redactMediaDetailText(outputSummary).slice(0, 1000)
        : outputSummary,
    artifacts: extractedArtifacts,
    ...identity,
    type: "tool.completed",
  };
}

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
  "source",
  "revisedPrompt",
]);

function extractOutput(
  output: unknown,
  hasArtifacts: boolean,
  mediaTool: boolean,
  sizeLimit: number,
  toolName: string,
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
      [
        "error",
        "canvasInsertError",
        "summary",
        "title",
        "revisedPrompt",
      ].includes(key)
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

  // Preserve bounded structure for rich result renderers.
  if (
    toolName === "web_fetch" &&
    typeof result.content === "string" &&
    Buffer.byteLength(JSON.stringify(result)) > sizeLimit
  ) {
    result.content = result.content.slice(0, 12000);
    result.truncated = true;
  }
  if (
    [
      "web_search",
      "web_fetch",
      "inspect_canvas",
      "design_get_page_tree",
      "design_get_jsx",
      "design_find_nodes",
      "list_images",
      "read_skill",
      "read_memory_topic",
    ].includes(toolName) &&
    Buffer.byteLength(JSON.stringify(result)) > sizeLimit
  ) {
    const shrink = (value: unknown, depth = 0): unknown => {
      if (typeof value === "string") return value.slice(0, 500);
      if (Array.isArray(value))
        return value.slice(0, 10).map((v) => shrink(v, depth + 1));
      if (isRecord(value) && depth < 3)
        return Object.fromEntries(
          Object.entries(value)
            .slice(0, 20)
            .map(([k, v]) => [k, shrink(v, depth + 1)]),
        );
      return depth >= 3 ? undefined : value;
    };
    const bounded = shrink(result) as Record<string, unknown>;
    if (Buffer.byteLength(JSON.stringify(bounded)) <= sizeLimit)
      return { ...bounded, truncated: true };
    return { truncated: true };
  }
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

export function parseToolOutputRecord(output: unknown) {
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

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function extractChunkThinking(chunk: unknown): string {
  if (!chunk || typeof chunk !== "object") return "";
  const { content, additional_kwargs } = chunk as {
    content?: unknown;
    additional_kwargs?: Record<string, unknown>;
  };
  if (Array.isArray(content)) {
    const thinking = content
      .map((value) => {
        if (!value || typeof value !== "object") return "";
        const part = value as Record<string, unknown>;
        const delta =
          part.type === "thinking"
            ? (part.thinking ?? part.text)
            : part.type === "reasoning"
              ? (part.reasoning ?? part.text)
              : part.thought === true
                ? part.text
                : undefined;
        return typeof delta === "string" ? delta : "";
      })
      .join("");
    if (thinking) return thinking;
  }
  const reasoning = additional_kwargs?.reasoning_content;
  return typeof reasoning === "string" ? reasoning : "";
}

/**
 * Extract text from a chat model stream chunk.
 */
export function extractChunkText(chunk: unknown): string {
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
            part.type !== "thinking" &&
            part.type !== "reasoning" &&
            part.thought !== true &&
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
