import { randomBytes } from "node:crypto";
import {
  type ContentBlock,
  type WebReferenceImage,
  webReferenceImageSchema,
} from "@zora/shared";
import type { RawImageSearchCandidate } from "../../providers/image-search/types.js";
import type { WebImageProxyRegistry } from "./proxy-token-registry.js";
import { publicWebUrl } from "./web-image-proxy-service.js";

export const VISUAL_REFERENCE_TOOLS = new Set(["image_search", "link_preview"]);
export const VISUAL_TOOL_OUTPUT_SIZE_LIMIT = 48 * 1024;

export function registerWebImage(
  registry: WebImageProxyRegistry,
  image: Pick<WebReferenceImage, "imageUrl" | "thumbnailUrl" | "sourceUrl">,
) {
  const imageUrl = publicWebUrl(image.imageUrl);
  if (!imageUrl) return;
  const thumbnailUrl = publicWebUrl(image.thumbnailUrl);
  const sourceUrl = publicWebUrl(image.sourceUrl);
  return registry.register({
    imageUrl,
    ...(thumbnailUrl ? { thumbnailUrl } : {}),
    ...(sourceUrl ? { sourceUrl } : {}),
  });
}

export function issueWebImage(
  registry: WebImageProxyRegistry,
  image: RawImageSearchCandidate,
): WebReferenceImage[] {
  const proxyToken = registerWebImage(registry, image);
  if (!proxyToken) return [];
  const id = randomBytes(12).toString("base64url");
  return [{ ...image, id, webRef: `web:${id}`, proxyToken }];
}

export function isAgentReply(id: string, role: string) {
  // Public message creation can accept the assistant role, but never assigns this ID prefix.
  return role === "assistant" && id.startsWith("reply-");
}

export function readWebImageBlock(block: ContentBlock): WebReferenceImage[] {
  if (
    block.type !== "tool" ||
    block.status !== "completed" ||
    !VISUAL_REFERENCE_TOOLS.has(block.toolName) ||
    !Array.isArray(block.output?.images)
  )
    return [];
  return block.output.images.slice(0, 12).flatMap((raw: unknown) => {
    const parsed = webReferenceImageSchema.safeParse(raw);
    return parsed.success && publicWebUrl(parsed.data.imageUrl)
      ? [parsed.data]
      : [];
  });
}

export function rehydrateWebImageTokens(
  blocks: ContentBlock[] | null,
  registry: WebImageProxyRegistry,
) {
  return (
    blocks?.map((block) => {
      const images = readWebImageBlock(block);
      if (block.type !== "tool" || !images.length) return block;
      return {
        ...block,
        output: {
          ...block.output,
          images: images.flatMap((image) => {
            const proxyToken = registerWebImage(registry, image);
            return proxyToken ? [{ ...image, proxyToken }] : [];
          }),
        },
      };
    }) ?? null
  );
}

export function fitVisualReferences<T extends { images: WebReferenceImage[] }>(
  value: T,
): T {
  while (
    value.images.length &&
    Buffer.byteLength(JSON.stringify(value)) > VISUAL_TOOL_OUTPUT_SIZE_LIMIT
  )
    value.images.pop();
  return value;
}
