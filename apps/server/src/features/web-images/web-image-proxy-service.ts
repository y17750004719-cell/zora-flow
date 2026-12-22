import { createHash } from "node:crypto";
import { detectRasterImageMimeType } from "../../lib/file-validation.js";
import {
  RemoteDownloadError,
  downloadRemoteImageSafely,
} from "../jobs/safe-image-download.js";
import type { WebImageProxyRegistry } from "./proxy-token-registry.js";

const MB = 1024 * 1024;
const PREVIEW_LIMIT = 8 * MB;
const CACHE_TTL_MS = 15 * 60 * 1000;
const MAX_WAITING_DOWNLOADS = 128;

function downloadTimeout() {
  return new RemoteDownloadError(
    "download_total_timeout",
    "Web image download timed out",
  );
}

type Image = { buffer: Buffer; mimeType: string; etag: string };
export type FetchedWebImage = Image & { fallback?: "thumbnail" };
const fullFallbackCodes = new Set([
  "download_http_error",
  "download_stream_reset",
  "download_total_timeout",
  "download_headers_timeout",
  "download_idle_timeout",
]);

type Variant = "thumb" | "full";

export class WebImageProxyService {
  private readonly cache = new Map<string, { image: Image; expires: number }>();
  private readonly inflight = new Map<string, Promise<Image>>();
  private readonly waiting: (() => void)[] = [];
  private active = 0;
  private cacheBytes = 0;

  constructor(readonly registry: WebImageProxyRegistry) {}

  fetch(token: string, variant: Variant = "thumb") {
    return this.fetchRegistered(token, variant, PREVIEW_LIMIT, 15_000);
  }

  fetchForPersist(token: string) {
    return this.fetchRegistered(token, "full", 10 * MB, 20_000);
  }

  private async fetchRegistered(
    token: string,
    variant: Variant,
    maxBytes: number,
    totalTimeoutMs: number,
  ): Promise<FetchedWebImage> {
    const found = this.registry.resolve(token);
    if (found.status !== "ok" || !found.value)
      throw Object.assign(new Error(found.status), { code: found.status });
    const { imageUrl, thumbnailUrl, sourceUrl } = found.value;
    const source = publicWebUrl(sourceUrl);
    const referer = source ? new URL(source).origin : undefined;
    const deadline = performance.now() + totalTimeoutMs;
    const download = (url: string) =>
      this.fetchTarget(url, referer, maxBytes, deadline);
    if (!thumbnailUrl || thumbnailUrl === imageUrl) return download(imageUrl);
    if (variant === "full") {
      try {
        return await download(imageUrl);
      } catch (error) {
        const eligible =
          error instanceof RemoteDownloadError
            ? fullFallbackCodes.has(error.code)
            : typeof error === "object" &&
              error !== null &&
              "code" in error &&
              error.code === "unsupported_type";
        if (!eligible) throw error;
        const fallbackDeadline = Math.max(
          deadline,
          performance.now() + Math.min(totalTimeoutMs, 8_000),
        );
        try {
          const image = await this.fetchTarget(
            thumbnailUrl,
            referer,
            maxBytes,
            fallbackDeadline,
          );
          return { ...image, fallback: "thumbnail" };
        } catch (fallbackError) {
          if (
            fallbackError instanceof RemoteDownloadError &&
            fallbackError.code === "download_blocked_address"
          )
            throw fallbackError;
          throw error;
        }
      }
    }
    try {
      return await download(thumbnailUrl);
    } catch (error) {
      // A blocked address or rejected payload must remain visible to the caller.
      if (
        !(error instanceof RemoteDownloadError) ||
        !["download_http_error", "download_stream_reset"].includes(error.code)
      )
        throw error;
      return download(imageUrl);
    }
  }

  private fetchTarget(
    url: string,
    referer: string | undefined,
    maxBytes: number,
    deadline: number,
  ) {
    const key = JSON.stringify([url, referer]);
    const cached = this.cache.get(key);
    if (cached) {
      this.cache.delete(key);
      if (cached.expires > Date.now()) {
        this.cache.set(key, cached);
        return Promise.resolve(cached.image);
      }
      this.cacheBytes -= cached.image.buffer.length;
    }

    const transferKey = JSON.stringify([key, maxBytes]);
    const existing = this.inflight.get(transferKey);
    if (existing) return existing;
    const pending = this.download(url, referer, maxBytes, deadline)
      .then((image) => {
        if (image.buffer.length <= 4 * MB) this.cacheImage(key, image);
        return image;
      })
      .finally(() => this.inflight.delete(transferKey));
    this.inflight.set(transferKey, pending);
    return pending;
  }

  private async download(
    url: string,
    referer: string | undefined,
    maxBytes: number,
    deadline: number,
  ): Promise<Image> {
    if (this.active >= 6) {
      if (this.waiting.length >= MAX_WAITING_DOWNLOADS)
        throw new RemoteDownloadError(
          "download_stream_reset",
          "Web image download queue is full",
        );
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    } else this.active++;
    try {
      const totalTimeoutMs = Math.ceil(deadline - performance.now());
      if (totalTimeoutMs <= 0) throw downloadTimeout();
      const options = {
        maxBytes,
        headersTimeoutMs: totalTimeoutMs,
        totalTimeoutMs,
      };
      const controller = new AbortController();
      const timer = setTimeout(
        () => controller.abort(downloadTimeout()),
        totalTimeoutMs,
      );
      const signal = controller.signal;
      let buffer: Buffer;
      try {
        try {
          buffer = await downloadRemoteImageSafely(url, {
            ...options,
            signal,
            ...(referer ? { headers: { referer } } : {}),
          });
        } catch (error) {
          if (
            !referer ||
            !(error instanceof RemoteDownloadError) ||
            (error.statusCode !== 401 && error.statusCode !== 403)
          )
            throw error;
          buffer = await downloadRemoteImageSafely(url, { ...options, signal });
        }
      } finally {
        clearTimeout(timer);
      }
      const mimeType = await detectRasterImageMimeType(buffer);
      if (!mimeType)
        throw Object.assign(new Error("Unsupported raster image type"), {
          code: "unsupported_type",
        });
      return {
        buffer,
        mimeType,
        etag: `"${createHash("sha256").update(buffer).digest("hex")}"`,
      };
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.active--;
    }
  }

  private cacheImage(key: string, image: Image) {
    const previous = this.cache.get(key);
    if (previous) {
      this.cacheBytes -= previous.image.buffer.length;
      this.cache.delete(key);
    }
    this.cache.set(key, { image, expires: Date.now() + CACHE_TTL_MS });
    this.cacheBytes += image.buffer.length;
    for (const [oldest, entry] of this.cache) {
      if (this.cache.size <= 256 && this.cacheBytes <= 48 * MB) break;
      this.cache.delete(oldest);
      this.cacheBytes -= entry.image.buffer.length;
    }
  }
}

export function publicWebUrl(
  value: unknown,
  base?: string,
): string | undefined {
  if (typeof value !== "string" || !value || value.length > 2048) return;
  try {
    const url = new URL(value, base);
    if (
      ["http:", "https:"].includes(url.protocol) &&
      !url.username &&
      !url.password
    ) {
      url.hash = "";
      return url.href;
    }
  } catch {
    // Malformed candidate URLs are skipped before registration.
  }
}
