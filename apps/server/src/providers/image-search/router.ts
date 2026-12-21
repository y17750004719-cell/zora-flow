import { createHash } from "node:crypto";
import { IMAGE_SEARCH_ENGINES, type ImageSearchEngine } from "@zora/shared";
import type { ProviderConnection } from "../../config/env.js";
import { structuredLogger } from "../../utils/structured-logger.js";
import { searchBrave } from "./drivers/brave.js";
import { searchSerpApi } from "./drivers/serpapi.js";
import { searchSerper } from "./drivers/serper.js";
import { searchTavily } from "./drivers/tavily.js";
import {
  type ImageSearchDriver,
  ImageSearchProviderError,
  type ImageSearchQuery,
  type RawImageSearchCandidate,
  type SearchConnection,
} from "./types.js";

const MAX_CONNECTION_ATTEMPTS = 3;
const CACHE_TTL_MS = 5 * 60_000;
const CACHE_SIZE = 128;
const drivers: Record<ImageSearchEngine, ImageSearchDriver> = {
  serper: searchSerper,
  tavily: searchTavily,
  brave: searchBrave,
  serpapi: searchSerpApi,
};

type Result = {
  images: RawImageSearchCandidate[];
  site?: string;
  provider?: ImageSearchEngine;
  connectionId?: string;
  cached?: boolean;
  degraded?: boolean;
  degradedReason?: string;
  error?: string;
};

export function isImageSearchConnection(
  connection: ProviderConnection,
): connection is SearchConnection {
  return (
    connection.protocol === "image-search" &&
    connection.enabled &&
    !!connection.apiKey?.trim() &&
    !!connection.imageSearchConfig
  );
}

export function searchSite(value?: string) {
  if (!value) return undefined;
  const host = value
    .trim()
    .replace(/^https?:\/\//i, "")
    .split(/[/?#]/, 1)[0]
    ?.toLowerCase();
  if (
    host &&
    /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(
      host,
    )
  )
    return host;
}

export class ImageSearchRouter {
  private readonly cache = new Map<
    string,
    { result: Result; expiresAt: number }
  >();
  private readonly inflight = new Map<string, Promise<Result>>();

  constructor(private readonly driverByEngine = drivers) {}

  async search(
    connections: readonly ProviderConnection[],
    input: ImageSearchQuery,
  ): Promise<Result> {
    const candidates = connections
      .filter(isImageSearchConnection)
      .filter(
        ({ imageSearchConfig }) =>
          !input.provider || imageSearchConfig.engine === input.provider,
      )
      .sort(
        (a, b) =>
          a.imageSearchConfig.priority - b.imageSearchConfig.priority ||
          IMAGE_SEARCH_ENGINES.indexOf(a.imageSearchConfig.engine) -
            IMAGE_SEARCH_ENGINES.indexOf(b.imageSearchConfig.engine) ||
          a.connectionId.localeCompare(b.connectionId),
      )
      .slice(0, MAX_CONNECTION_ATTEMPTS);
    const site = searchSite(input.site);
    const { query, count, provider } = input;
    const normalized = {
      query: query.trim(),
      count,
      ...(site ? { site } : {}),
      ...(provider ? { provider } : {}),
    };
    const key = createHash("sha256")
      .update(JSON.stringify([normalized, candidates]))
      .digest("hex");
    const hit = this.cache.get(key);
    if (hit) {
      this.cache.delete(key);
      if (hit.expiresAt > Date.now()) {
        this.cache.set(key, hit);
        return { ...hit.result, cached: true };
      }
    }
    const existing = this.inflight.get(key);
    if (existing) return existing;
    const pending = this.searchCandidates(candidates, normalized)
      .then((result) => {
        if (!result.error) {
          this.cache.set(key, { result, expiresAt: Date.now() + CACHE_TTL_MS });
          for (const oldest of this.cache.keys()) {
            if (this.cache.size <= CACHE_SIZE) break;
            this.cache.delete(oldest);
          }
        }
        return result;
      })
      .finally(() => this.inflight.delete(key));
    this.inflight.set(key, pending);
    return pending;
  }

  private async searchCandidates(
    candidates: SearchConnection[],
    input: ImageSearchQuery,
  ): Promise<Result> {
    const context = input.site ? { site: input.site } : {};
    let failures = 0;
    for (const connection of candidates) {
      const { engine } = connection.imageSearchConfig;
      try {
        const items = await this.driverByEngine[engine](connection, input);
        const unique = new Map<string, RawImageSearchCandidate>();
        for (const item of items) {
          if (!unique.has(item.imageUrl)) unique.set(item.imageUrl, item);
          if (unique.size >= input.count) break;
        }
        return {
          ...context,
          images: [...unique.values()],
          provider: engine,
          connectionId: connection.connectionId,
          ...(failures
            ? { degraded: true, degradedReason: "已切换至备用图片搜索连接。" }
            : {}),
        };
      } catch (error) {
        failures++;
        const failure =
          error instanceof ImageSearchProviderError
            ? error
            : new ImageSearchProviderError("network");
        structuredLogger.warn("image_search_provider_failed", {
          engine,
          connectionId: connection.connectionId,
          category: failure.category,
          status: failure.status,
        });
        if (!failure.retryable) break;
      }
    }
    const reason = failures
      ? "图片搜索连接暂时不可用。"
      : "没有可用的图片搜索连接。";
    return {
      ...context,
      images: [],
      degraded: true,
      degradedReason: reason,
      error: reason,
    };
  }
}
