import { calculateImageSize, resolveImageOptions } from "@zora/shared";
import { structuredLogger } from "../utils/structured-logger.js";
import type { AsyncImagePrediction, ImageGenerateParams } from "./types.js";
const KNOWN_RATIOS: Record<string, { width: number; height: number }> = {
  "1:1": { width: 1024, height: 1024 },
  "16:9": { width: 1024, height: 576 },
  "9:16": { width: 576, height: 1024 },
  "4:3": { width: 1024, height: 768 },
  "3:4": { width: 768, height: 1024 },
};

function roundTo64(value: number): number {
  return Math.round(value / 64) * 64;
}

export function aspectRatioToDimensions(
  aspectRatio: string,
  baseSize = 1024,
  maxTotalPixels = Number.POSITIVE_INFINITY,
): { width: number; height: number } {
  const known = KNOWN_RATIOS[aspectRatio];
  if (known && baseSize === 1024) return known;

  const [wStr, hStr] = aspectRatio.split(":");
  const w = Number(wStr);
  const h = Number(hStr);
  if (!w || !h) return { width: baseSize, height: baseSize };

  const ratio = w / h;
  let width: number;
  let height: number;

  if (ratio >= 1) {
    width = roundTo64(baseSize);
    height = roundTo64(baseSize / ratio);
  } else {
    width = roundTo64(baseSize * ratio);
    height = roundTo64(baseSize);
  }

  // Only apply a pixel limit when the provider requests one.
  const totalPixels = width * height;
  if (totalPixels > maxTotalPixels) {
    const scaleFactor = Math.sqrt(maxTotalPixels / totalPixels);
    width = Math.floor((width * scaleFactor) / 64) * 64;
    height = Math.floor((height * scaleFactor) / 64) * 64;
    structuredLogger.warn("generation_dimensions_downscaled", {
      baseSize,
      totalPixels,
      width,
      height,
    });
  }

  return { width, height };
}

/** Sampling quality never controls the requested pixel dimensions. */
export function getImageDimensions(
  params: ImageGenerateParams,
  openai = false,
) {
  const options = resolveImageOptions(params);
  let { width, height } = calculateImageSize(
    options.ratio,
    options.resolution,
    options.customRatio,
  );
  if (openai) {
    const scale = Math.min(
      1,
      3840 / Math.max(width, height),
      Math.sqrt(8_294_400 / (width * height)),
    );
    width = Math.floor((width * scale) / 16) * 16;
    height = Math.floor((height * scale) / 16) * 16;
  }
  return { width, height };
}

/**
 * Fetches a resource from a URL (or data URI) and returns its base64
 * representation and MIME type. Used by Google providers to convert
 * input images/media into inline_data format.
 */
export async function fetchAsBase64(
  providerName: string,
  url: string,
  signal?: AbortSignal,
): Promise<{ data: string; mimeType: string }> {
  signal?.throwIfAborted();
  // Already a data URI — extract inline.
  if (url.startsWith("data:")) {
    const match = url.match(/^data:([^;]+);base64,(.+)$/);
    if (!match) {
      throw new GenerationError(
        providerName,
        "input_fetch_error",
        `Invalid data URI format: ${url.slice(0, 80)}`,
      );
    }
    const [, mimeType, data] = match;
    if (!mimeType || !data) {
      throw new GenerationError(
        providerName,
        "input_fetch_error",
        "Invalid data URI format",
      );
    }
    return { mimeType, data };
  }

  // HTTP(S) URL — fetch and convert.
  let response: Response;
  try {
    response = await fetch(url, signal ? { signal } : undefined);
  } catch (err) {
    signal?.throwIfAborted();
    throw new GenerationError(
      providerName,
      "input_fetch_error",
      `Failed to fetch input: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  if (!response.ok) {
    throw new GenerationError(
      providerName,
      "input_fetch_error",
      `Failed to fetch input (HTTP ${response.status}): ${url}`,
    );
  }

  const buffer = await response.arrayBuffer();
  signal?.throwIfAborted();
  const data = Buffer.from(buffer).toString("base64");
  const mimeType =
    response.headers.get("content-type") ?? "application/octet-stream";

  return { data, mimeType };
}

/** Read a generated image from either a hosted URL or a provider data URL. */
export async function downloadImageBuffer(
  sourceUrl: string,
  failureContext: string,
  signal?: AbortSignal,
  validateMimeType?: (mimeType: string) => void,
): Promise<Buffer> {
  signal?.throwIfAborted();
  if (sourceUrl.startsWith("data:")) {
    const match = sourceUrl.match(
      /^data:([^;,]+);base64,([a-z0-9+/]+={0,2})$/i,
    );
    if (!match?.[1] || !match[2] || match[2].length % 4 === 1) {
      throw new Error(`${failureContext}: generated image data is invalid.`);
    }
    validateMimeType?.(match[1]);
    return Buffer.from(match[2], "base64");
  }

  const controller = new AbortController();
  const timeoutMs = 120_000;
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(sourceUrl, {
      signal: signal
        ? AbortSignal.any([signal, controller.signal])
        : controller.signal,
    });
    if (!response.ok) {
      throw new Error(
        `${failureContext}: ${response.status} ${response.statusText}`,
      );
    }
    const mimeType = response.headers.get("content-type");
    if (mimeType) validateMimeType?.(mimeType);
    return Buffer.from(await response.arrayBuffer());
  } catch (error) {
    signal?.throwIfAborted();
    if (controller.signal.aborted) {
      throw new Error(
        `${failureContext}: image download timed out after ${timeoutMs / 1000} seconds.`,
      );
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

export function extractProviderErrorStatus(error: unknown): number | undefined {
  let current = error;
  const seen = new Set<unknown>();
  let messageStatus: number | undefined;
  while (current != null && seen.size < 6 && !seen.has(current)) {
    seen.add(current);
    const item =
      typeof current === "object"
        ? (current as {
            status?: unknown;
            statusCode?: unknown;
            response?: { status?: unknown; statusCode?: unknown };
            message?: unknown;
            cause?: unknown;
          })
        : undefined;
    for (const raw of [
      item?.status,
      item?.statusCode,
      item?.response?.status,
      item?.response?.statusCode,
    ]) {
      const status =
        typeof raw === "string" && /^\d{3}$/.test(raw) ? Number(raw) : raw;
      if (
        typeof status === "number" &&
        Number.isInteger(status) &&
        status >= 100 &&
        status <= 599
      )
        return status;
    }
    const message = item?.message ?? current;
    const match =
      typeof message === "string"
        ? message.match(/\b(?:HTTP\s*|status[:=\s]+)([45]\d{2})\b/i)
        : undefined;
    if (match?.[1]) messageStatus ??= Number(match[1]);
    current = item?.cause;
  }
  return messageStatus;
}

export function isDeterministicProviderRejection(
  status: number | undefined,
): boolean {
  return (
    status !== undefined && status >= 400 && status < 500 && status !== 408
  );
}

export const providerRouteNotFound =
  "接口路径或模型不存在（HTTP 404），请求未被受理且不会扣费。请检查连接地址（Base URL）与模型名称。";

export class GenerationError extends Error {
  readonly statusCode?: number;

  constructor(
    public readonly provider: string,
    public readonly code: string,
    message: string,
    options?: { cause?: unknown; statusCode?: number },
  ) {
    super(
      message,
      options?.cause !== undefined ? { cause: options.cause } : undefined,
    );
    this.name = "GenerationError";
    if (options?.statusCode !== undefined) this.statusCode = options.statusCode;
  }
}

/** Stop waiting locally even when an adapter cannot interrupt its remote request. */
export async function invokeProvider<T>(
  signal: AbortSignal | undefined,
  invoke: () => Promise<T>,
): Promise<T> {
  signal?.throwIfAborted();
  if (!signal) return invoke();
  let onAbort!: () => void;
  const stopped = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([invoke(), stopped]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

export async function providerDelay(
  ms: number,
  signal?: AbortSignal,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await invokeProvider(
      signal,
      () =>
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, ms);
        }),
    );
  } finally {
    clearTimeout(timer);
  }
}

export function getPredictionOutputUrl(
  output: AsyncImagePrediction["output"],
): string | undefined {
  const value = Array.isArray(output) ? output[0] : output;
  return typeof value === "string" && value ? value : undefined;
}

export function formatProviderHttpError(
  provider: "OpenAI" | "Gemini",
  error: unknown,
  apiKey: string,
  describe?: (error: unknown, status: number | undefined) => string,
): string {
  const status = extractProviderErrorStatus(error);

  if (status === 401 || status === 403) {
    return `${provider} image API rejected the credentials (HTTP ${status}).`;
  }
  if (status === 404) {
    return `${provider} ${providerRouteNotFound}`;
  }
  if (status === 429) {
    return `${provider} image API rate limit exceeded (HTTP 429).`;
  }

  let message =
    describe?.(error, status) ??
    (error instanceof Error ? error.message : String(error));
  message = message
    .replace(/(?:https?|socks5?|wss?):\/\/[^\s)]+/gi, "[redacted-url]")
    .replace(
      /(["']?(?:api[-_ ]?key|authorization)["']?\s*[:=]\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|(?:(?:bearer|basic)\s+)?[^,\s}]+)/gi,
      "$1[redacted]",
    );
  if (apiKey) message = message.split(apiKey).join("[redacted]");
  return `${provider} image API error${status ? ` (HTTP ${status})` : ""}: ${message}`;
}
