import type { ImageSearchEngine } from "@zora/shared";
import type { ProviderConnection } from "../../config/env.js";
import { guardedProviderProbe } from "../../features/jobs/safe-image-download.js";
import { publicWebUrl } from "../../features/web-images/web-image-proxy-service.js";

export type ImageSearchQuery = {
  query: string;
  count: number;
  site?: string;
  provider?: ImageSearchEngine;
};
export type SearchConnection = ProviderConnection & {
  apiKey: string;
  imageSearchConfig: NonNullable<ProviderConnection["imageSearchConfig"]>;
};
export type RawImageSearchCandidate = {
  imageUrl: string;
  title: string;
  thumbnailUrl?: string;
  sourceUrl?: string;
  sourceName?: string;
  width?: number;
  height?: number;
};
export type ImageSearchDriver = (
  connection: SearchConnection,
  input: ImageSearchQuery,
) => Promise<RawImageSearchCandidate[]>;

export class ImageSearchProviderError extends Error {
  constructor(
    readonly category: "timeout" | "network" | "http" | "invalid_response",
    readonly status?: number,
  ) {
    super("Image search provider request failed");
  }
  get retryable() {
    return (
      this.category === "timeout" ||
      this.category === "network" ||
      this.category === "invalid_response" ||
      (this.status !== undefined &&
        ([401, 402, 403, 429].includes(this.status) || this.status >= 500))
    );
  }
}

export async function requestSearch(
  connection: SearchConnection,
  path: string,
  init?: RequestInit,
): Promise<unknown> {
  const signal = AbortSignal.timeout(8_000);
  try {
    const base = connection.baseUrl.replace(/\/+$/, "");
    const transport = guardedProviderProbe(base, connection.proxy);
    const response = await transport(base + path, { ...init, signal });
    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined);
      throw new ImageSearchProviderError("http", response.status);
    }
    const reader = response.body?.getReader();
    if (!reader) throw new ImageSearchProviderError("invalid_response");
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > 2 * 1024 * 1024)
          throw new ImageSearchProviderError("invalid_response");
        chunks.push(value);
      }
      return JSON.parse(
        Buffer.concat(chunks, total).toString("utf8"),
      ) as unknown;
    } finally {
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  } catch (error) {
    // Transport errors can contain credential-bearing URLs. Only propagate a fixed category.
    if (error instanceof ImageSearchProviderError) throw error;
    if (
      signal.aborted ||
      (error instanceof Error && error.name === "TimeoutError")
    )
      throw new ImageSearchProviderError("timeout");
    throw new ImageSearchProviderError(
      error instanceof SyntaxError ? "invalid_response" : "network",
    );
  }
}

export function searchTerms({ query, site }: ImageSearchQuery) {
  return site ? `${query} site:${site}` : query;
}

export function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function rows(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.map(asRecord) : [];
}

export function rasterCandidateUrl(value: unknown, base?: string) {
  const url = publicWebUrl(value, base);
  if (!url || /\.(?:svgz?|ico)$/i.test(new URL(url).pathname)) return undefined;
  return url;
}

export function normalizeCandidate(
  raw: Partial<Record<keyof RawImageSearchCandidate, unknown>>,
): RawImageSearchCandidate[] {
  const imageUrl = rasterCandidateUrl(raw.imageUrl);
  if (!imageUrl) return [];
  const thumbnailUrl = rasterCandidateUrl(raw.thumbnailUrl);
  const sourceUrl = publicWebUrl(raw.sourceUrl);
  const sourceName =
    typeof raw.sourceName === "string"
      ? raw.sourceName.trim().slice(0, 120)
      : undefined;
  const size = (value: unknown) =>
    typeof value === "number" && Number.isSafeInteger(value) && value > 0
      ? value
      : undefined;
  const width = size(raw.width);
  const height = size(raw.height);
  return [
    {
      imageUrl,
      title:
        typeof raw.title === "string" ? raw.title.trim().slice(0, 200) : "",
      ...(thumbnailUrl ? { thumbnailUrl } : {}),
      ...(sourceUrl ? { sourceUrl } : {}),
      ...(sourceName ? { sourceName } : {}),
      ...(width ? { width } : {}),
      ...(height ? { height } : {}),
    },
  ];
}
