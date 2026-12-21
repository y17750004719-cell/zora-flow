import type { ImageSearchEngine } from "@zora/shared";
import type { ProviderConnection } from "../../config/env.js";
import { guardedProviderProbe } from "../../features/jobs/safe-image-download.js";

export type ImageSearchProbeResult = {
  ok: boolean;
  status?: number;
  category:
    | "ok"
    | "auth_failed"
    | "rate_limited"
    | "upstream_http_error"
    | "timeout"
    | "network_error";
};
export async function testImageSearchConnection(
  connection: ProviderConnection,
  approvedLocalOrigin?: string,
  signal = AbortSignal.timeout(10_000),
): Promise<ImageSearchProbeResult> {
  const engine: ImageSearchEngine | undefined =
    connection.imageSearchConfig?.engine;
  if (!engine || !connection.apiKey)
    return { ok: false, category: "auth_failed" };
  const base = connection.baseUrl.replace(/\/+$/, "");
  const transport = guardedProviderProbe(
    connection.baseUrl,
    connection.proxy,
    approvedLocalOrigin,
  );
  let url = `${base}/images`;
  let init: RequestInit = {
    method: "POST",
    headers: { "content-type": "application/json" },
  };
  if (engine === "tavily") {
    url = `${base}/search`;
    init = {
      ...init,
      headers: {
        ...(init.headers as Record<string, string>),
        authorization: `Bearer ${connection.apiKey}`,
      },
      body: JSON.stringify({
        query: "chair",
        max_results: 1,
        include_images: true,
        search_depth: "basic",
      }),
    };
  } else if (engine === "brave") {
    url = `${base}/res/v1/images/search?q=chair&count=1`;
    init = {
      method: "GET",
      headers: {
        "X-Subscription-Token": connection.apiKey,
        accept: "application/json",
      },
    };
  } else if (engine === "serpapi") {
    url = `${base}/search.json?engine=google_images&q=chair&num=1&api_key=${encodeURIComponent(connection.apiKey)}`;
    init = { method: "GET" };
  } else {
    init = {
      ...init,
      headers: {
        ...(init.headers as Record<string, string>),
        "X-API-KEY": connection.apiKey,
      },
      body: JSON.stringify({ q: "chair", num: 1 }),
    };
  }
  try {
    const response = await transport(url, { ...init, signal });
    await response.body?.cancel();
    if (response.ok)
      return { ok: true, status: response.status, category: "ok" };
    const category =
      response.status === 401 || response.status === 403
        ? "auth_failed"
        : response.status === 429
          ? "rate_limited"
          : "upstream_http_error";
    return { ok: false, status: response.status, category };
  } catch (error) {
    return {
      ok: false,
      category:
        signal.aborted ||
        (error instanceof Error && error.name === "TimeoutError")
          ? "timeout"
          : "network_error",
    };
  }
}
