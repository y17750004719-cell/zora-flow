import { createHash } from "node:crypto";
import { AIMessage, type BaseMessage } from "@langchain/core/messages";
import type { ModelContext } from "@zora/shared";
import sharp from "sharp";
import { AGENT_IMAGE_PIXEL_LIMIT } from "./image-limits.js";

export const IMAGE_TOKEN_ESTIMATE = 1_844;

type ImageDimensions = { width?: number; height?: number };
const imageDimensionsCache = new WeakMap<
  object,
  { url: string; dimensions: Promise<ImageDimensions | undefined> }
>();
const sharedImageDimensions = new Map<
  string,
  Promise<ImageDimensions | undefined>
>();

// shortcut: Token counts are estimates; use provider usage for billing and calibrate when changing models.
export function estimateTokens(value: unknown): number {
  const text =
    typeof value === "string" ? value : (JSON.stringify(value) ?? "");
  return Math.ceil((Buffer.byteLength(text, "utf8") / 4) * 1.1);
}

export function estimateMessageTokens(message: BaseMessage): number {
  const output = nativeOutput(message);
  // Responses replays its native output, rather than the accumulated stream chunks.
  if (output)
    return (
      4 +
      output.reduce((sum, item: Record<string, unknown>) => {
        if (item.type === "message") return sum + estimateContent(item.content);
        if (item.type === "reasoning")
          return (
            sum + estimateContent(item.summary) + estimateContent(item.content)
          );
        if (item.type === "function_call")
          return (
            sum + estimateTokens({ name: item.name, arguments: item.arguments })
          );
        return sum + estimateTokens(item);
      }, 0)
    );
  return (
    4 +
    estimateContent(message.content) +
    (AIMessage.isInstance(message) && message.tool_calls?.length
      ? estimateTokens(message.tool_calls)
      : 0)
  );
}

function nativeOutput(
  message: BaseMessage,
): Record<string, unknown>[] | undefined {
  const output =
    AIMessage.isInstance(message) &&
    message.response_metadata.output_version !== "v1"
      ? message.response_metadata.output
      : undefined;
  return Array.isArray(output) &&
    output.length > 0 &&
    output.every(
      (item) =>
        item && typeof item === "object" && typeof item.type === "string",
    )
    ? output
    : undefined;
}

function estimateContent(content: unknown): number {
  if (content === undefined || content === null) return 0;
  if (typeof content === "string") return estimateTokens(content);
  if (!Array.isArray(content)) return estimateTokens(content);
  let text = "";
  let other = 0;
  for (const block of content) {
    if (typeof block === "string") text += block;
    else if (block && typeof block === "object") {
      if (
        block.type === "image_url" ||
        block.type === "image" ||
        block.type === "input_image"
      )
        other += IMAGE_TOKEN_ESTIMATE;
      else if (
        [
          "text",
          "input_text",
          "output_text",
          "summary_text",
          "reasoning_text",
        ].includes(block.type) &&
        typeof block.text === "string"
      )
        text += block.text;
      else if (
        block.type === "reasoning" &&
        typeof block.reasoning === "string"
      )
        text += block.reasoning;
      else if (block.type === "thinking" && typeof block.thinking === "string")
        text += block.thinking;
      else other += estimateTokens(block);
    } else other += estimateTokens(block);
  }
  return other + estimateTokens(text);
}

/** These are model-family heuristics, not billing formulas for compatible gateways. */
export function estimateImageTokens(
  width?: number,
  height?: number,
  mode: ModelContext["imageTokenCalculation"] = "fixed",
  detail?: string,
) {
  if (!width || !height || mode === "fixed") return IMAGE_TOKEN_ESTIMATE;
  if (mode === "gemini-tiles") {
    if (width <= 384 && height <= 384) return 258;
    return Math.ceil(width / 768) * Math.ceil(height / 768) * 258;
  }
  if (detail === "low") return 85;
  const fit = Math.min(1, 2048 / Math.max(width, height));
  const scale = Math.min(1, 768 / (Math.min(width, height) * fit));
  return (
    85 +
    170 *
      Math.ceil((width * fit * scale) / 512) *
      Math.ceil((height * fit * scale) / 512)
  );
}

// Image metadata is read only for inline request pixels; URLs are never fetched to count tokens.
export async function estimateRequestMessage(
  message: BaseMessage,
  profile: ModelContext,
): Promise<number> {
  let tokens = estimateMessageTokens(message);
  // Native replay can differ from content; its images retain the generic fallback.
  if (nativeOutput(message)) return tokens;
  if (!Array.isArray(message.content)) return tokens;
  for (const block of message.content) {
    if (block.type !== "image_url" && block.type !== "image") continue;
    const image = block.image_url;
    const info =
      typeof image === "object" && image !== null
        ? (image as { url?: string; detail?: string })
        : {};
    const url = typeof image === "string" ? image : info.url;
    if (!url?.startsWith("data:image/") || !profile.imageTokenCalculation)
      continue;
    let cached = imageDimensionsCache.get(block);
    if (!cached || cached.url !== url) {
      // Request-only image blocks are recreated each model call; retain only hashes and dimensions.
      const key = createHash("sha256").update(url).digest("hex");
      const dimensions =
        sharedImageDimensions.get(key) ??
        Promise.resolve()
          .then(() =>
            sharp(Buffer.from(url.slice(url.indexOf(",") + 1), "base64"), {
              limitInputPixels: AGENT_IMAGE_PIXEL_LIMIT,
            }).metadata(),
          )
          .then(({ width, height }) => ({ width, height }))
          .catch(() => undefined);
      sharedImageDimensions.delete(key);
      sharedImageDimensions.set(key, dimensions);
      if (sharedImageDimensions.size > 128) {
        const oldest = sharedImageDimensions.keys().next().value;
        if (oldest) sharedImageDimensions.delete(oldest);
      }
      cached = { url, dimensions };
      imageDimensionsCache.set(block, cached);
    }
    const metadata = await cached.dimensions;
    if (metadata) {
      tokens +=
        estimateImageTokens(
          metadata.width,
          metadata.height,
          profile.imageTokenCalculation,
          info.detail,
        ) - IMAGE_TOKEN_ESTIMATE;
    }
  }
  return tokens;
}
