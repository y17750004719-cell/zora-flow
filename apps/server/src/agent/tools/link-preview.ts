import type { LinkPreviewOutput } from "@zora/shared";
import { tool } from "langchain";
import sharp from "sharp";
import { z } from "zod";
import {
  RemoteDownloadError,
  openRemoteAsset,
} from "../../features/jobs/safe-image-download.js";
import type { WebImageProxyRegistry } from "../../features/web-images/proxy-token-registry.js";
import { publicWebUrl } from "../../features/web-images/web-image-proxy-service.js";
import {
  fitVisualReferences,
  issueWebImage,
} from "../../features/web-images/web-reference-images.js";
import { detectRasterImageMimeType } from "../../lib/file-validation.js";
import { rasterCandidateUrl } from "../../providers/image-search/types.js";
import { AGENT_IMAGE_PIXEL_LIMIT } from "../image-limits.js";
import type { ImageVision } from "../image-vision.js";

const HTML_LIMIT = 512 * 1024;
const IMAGE_LIMIT = 10 * 1024 * 1024;

function decodeText(value: string) {
  const entities: Record<string, string> = {
    amp: "&",
    quot: '"',
    apos: "'",
    lt: "<",
    gt: ">",
    nbsp: " ",
  };
  return value.replace(
    /&(#x[\da-f]+|#\d+|[a-z]+);/gi,
    (whole, entity: string) => {
      if (entity.startsWith("#")) {
        const code = /^#x/i.test(entity)
          ? Number.parseInt(entity.slice(2), 16)
          : Number(entity.slice(1));
        return code > 0 &&
          code <= 0x10ffff &&
          !(code >= 0xd800 && code <= 0xdfff)
          ? String.fromCodePoint(code)
          : "";
      }
      return Object.hasOwn(entities, entity.toLowerCase())
        ? (entities[entity.toLowerCase()] ?? whole)
        : whole;
    },
  );
}

function attributes(tag: string) {
  return new Map(
    [
      ...tag.matchAll(
        /([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>\x60]+))/g,
      ),
    ].map(([, key, double, single, unquoted]) => [
      key?.toLowerCase(),
      decodeText(double ?? single ?? unquoted ?? ""),
    ]),
  );
}

function clean(value: string, length: number) {
  return decodeText(value.replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, length);
}

export function extractPreviewMetadata(html: string, finalUrl: string) {
  const host = new URL(finalUrl).hostname;
  const markup = html.replace(
    /<!--[\s\S]*?(?:-->|$)|<(script|style|template|noscript)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi,
    "",
  );
  const meta = new Map<string, string>();
  const metadataImages: string[] = [];
  const body: string[] = [];
  let imageSrc: string | undefined;
  const addCandidate = (value: string | undefined) => {
    const candidate = rasterCandidateUrl(value, finalUrl);
    return candidate &&
      !/(?:favicon|sprite|pixel|tracker|1x1|badge|emoji)/i.test(
        new URL(candidate).pathname,
      )
      ? candidate
      : undefined;
  };
  for (const [tag, kind] of markup.matchAll(
    /<(meta|link|img)\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi,
  )) {
    const attrs = attributes(tag);
    if (kind?.toLowerCase() === "meta") {
      const key = (attrs.get("property") ?? attrs.get("name"))?.toLowerCase();
      const content = attrs.get("content")?.trim();
      if (!key || !content) continue;
      if (key === "og:image" || key === "og:image:secure_url") {
        const candidate = addCandidate(content);
        if (candidate) {
          if (key === "og:image:secure_url") metadataImages.unshift(candidate);
          else metadataImages.push(candidate);
        }
      }
      if (!meta.has(key)) meta.set(key, content);
    } else if (
      kind?.toLowerCase() === "link" &&
      attrs.get("rel")?.toLowerCase().split(/\s+/).includes("image_src")
    ) {
      imageSrc ??= addCandidate(attrs.get("href"));
    } else if (kind?.toLowerCase() === "img" && body.length < 3) {
      const tooSmall = [attrs.get("width"), attrs.get("height")].some(
        (value) =>
          value &&
          /^\d+(?:px)?$/i.test(value) &&
          Number.parseInt(value, 10) < 120,
      );
      const candidate = tooSmall
        ? undefined
        : addCandidate(attrs.get("data-src") ?? attrs.get("src"));
      if (candidate && !body.includes(candidate)) body.push(candidate);
    }
  }
  const title =
    clean(
      meta.get("og:title") ??
        meta.get("twitter:title") ??
        markup.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i)?.[1] ??
        host,
      300,
    ) || host;
  const description = clean(
    meta.get("og:description") ??
      meta.get("twitter:description") ??
      meta.get("description") ??
      "",
    500,
  );
  const siteName =
    clean(meta.get("og:site_name") ?? host, 120) || host.slice(0, 120);
  const images = [
    ...new Set(
      [
        ...metadataImages,
        addCandidate(
          meta.get("twitter:image") ?? meta.get("twitter:image:src"),
        ),
        imageSrc,
        ...body,
      ].flatMap((url) => (url ? [url] : [])),
    ),
  ].slice(0, 4);
  return { title, description, siteName, images };
}

async function readPreview(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Empty response");
  const mime = response.headers
    .get("content-type")
    ?.split(";")[0]
    ?.trim()
    .toLowerCase();
  const html = mime === "text/html" || mime === "application/xhtml+xml";
  let isImage = mime?.startsWith("image/") ?? false;
  try {
    if (mime === "image/svg+xml") throw new Error("Unsupported image type");
    const chunks: Uint8Array[] = [];
    let total = 0;
    let typeChecked = isImage;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!typeChecked) {
        const prefix = Buffer.concat([...chunks, value.subarray(0, 64)]);
        isImage = Boolean(await detectRasterImageMimeType(prefix));
        typeChecked = isImage || prefix.length >= 32;
        if (typeChecked && !isImage && !html)
          throw new Error("Unsupported content type");
      }
      if (isImage && total + value.byteLength > IMAGE_LIMIT)
        throw new Error("Image is too large");
      const consumed = isImage ? value : value.subarray(0, HTML_LIMIT - total);
      chunks.push(consumed);
      total += consumed.byteLength;
      if (!isImage && total >= HTML_LIMIT) break;
    }
    if (!isImage && !html) throw new Error("Unsupported content type");
    return { buffer: Buffer.concat(chunks, total), isImage };
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export function createLinkPreviewTool(deps: {
  registry: WebImageProxyRegistry;
  imageVision: Pick<ImageVision, "rememberWebImages">;
}) {
  return tool(
    async ({ url: requestedUrl }, runtime): Promise<LinkPreviewOutput> => {
      const url = publicWebUrl(requestedUrl);
      if (!url) throw new Error("请输入公开的 HTTP 或 HTTPS 链接。");
      const hostname = new URL(url).hostname;
      try {
        const response = await openRemoteAsset(url, {
          headersTimeoutMs: 8_000,
          totalTimeoutMs: 12_000,
        });
        if (!response.ok) {
          await response.body?.cancel();
          throw new Error("Upstream HTTP request failed");
        }
        const finalUrl = publicWebUrl(response.url) ?? url;
        const { buffer, isImage } = await readPreview(response);
        let output: LinkPreviewOutput;
        if (isImage) {
          if (!(await detectRasterImageMimeType(buffer)))
            throw new Error("Unsupported image type");
          const { width, height } = await sharp(buffer, {
            limitInputPixels: AGENT_IMAGE_PIXEL_LIMIT,
          }).metadata();
          if (!width || !height || width * height > AGENT_IMAGE_PIXEL_LIMIT)
            throw new Error("Invalid image dimensions");
          output = {
            url,
            finalUrl,
            kind: "image",
            title: hostname,
            summary: "已获取直链图片预览。",
            images: issueWebImage(deps.registry, {
              imageUrl: finalUrl,
              title: hostname.slice(0, 200),
              width,
              height,
            }),
          };
        } else {
          const { title, description, siteName, images } =
            extractPreviewMetadata(buffer.toString("utf8"), finalUrl);
          output = {
            url,
            finalUrl,
            kind: "webpage",
            title,
            siteName,
            ...(description ? { description } : {}),
            summary: description || title,
            images: images.flatMap((imageUrl) =>
              issueWebImage(deps.registry, {
                imageUrl,
                sourceUrl: finalUrl,
                title: title.slice(0, 200),
                sourceName: siteName,
              }),
            ),
          };
        }
        const fitted = fitVisualReferences(output);
        deps.imageVision.rememberWebImages(runtime, fitted.images);
        return fitted;
      } catch (error) {
        const degradedReason =
          error instanceof RemoteDownloadError &&
          error.code === "download_blocked_address"
            ? "安全限制阻止了对该地址的访问。"
            : "网页或图片无法预览。";
        return {
          url,
          kind: "webpage",
          title: hostname,
          images: [],
          degraded: true,
          degradedReason,
          summary: degradedReason,
        };
      }
    },
    {
      name: "link_preview",
      description:
        "Preview a public HTTP(S) page or image URL supplied by the user. Returns page metadata and web: references to candidate preview images.",
      schema: z.object({ url: z.string().trim().min(1).max(2048) }),
    },
  );
}
