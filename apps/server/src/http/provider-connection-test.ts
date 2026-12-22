import {
  type ProviderConnectionTestCategory,
  type ProviderConnectionTestResult,
  normalizeGeminiBaseUrl,
} from "@zora/shared";
import { getProviderAddon } from "../addons/registry.js";
import type { ProviderConnection } from "../config/env.js";
import { guardedProviderProbe } from "../features/jobs/safe-image-download.js";
import {
  MidjourneyClient,
  buildMidjourneyEndpoint,
} from "../features/midjourney/client.js";
import { resolveOutboundProxy } from "../net/outbound-proxy.js";
import { isDeepSeekConnection } from "../providers/deepseek/deepseek-config.js";
import { testImageSearchConnection } from "../providers/image-search/probe.js";

export async function testProviderConnection(
  connection: ProviderConnection,
  approvedLocalOrigin?: string,
  signal = AbortSignal.timeout(10_000),
): Promise<ProviderConnectionTestResult> {
  const base = connection.baseUrl.replace(/\/+$/, "");
  const gemini = connection.protocol === "gemini";
  const mj = connection.protocol === "midjourney-proxy";
  if (connection.protocol === "image-search") {
    const start = performance.now();
    const result = await testImageSearchConnection(
      connection,
      approvedLocalOrigin,
      signal,
    );
    const resolved = resolveOutboundProxy(connection.proxy, connection.baseUrl);
    return {
      ok: result.ok,
      proxySource:
        resolved.source === "local_direct_exempt"
          ? "connection_direct"
          : resolved.source,
      effectiveProxyLabel: resolved.label,
      latencyMs: Math.round(performance.now() - start),
      category:
        result.category === "rate_limited"
          ? "upstream_http_error"
          : result.category,
      httpStatus: result.status,
      message: result.ok ? "连接成功。" : "图片搜索连接失败。",
    };
  }
  const addon = getProviderAddon(connection);
  const target = mj
    ? buildMidjourneyEndpoint(
        base,
        connection.midjourneyConfig?.defaultSpeedMode ?? "default",
        "task/list-by-condition",
      )
    : gemini
      ? `${normalizeGeminiBaseUrl(connection.baseUrl)}/v1beta/models`
      : `${base}${addon || isDeepSeekConnection(connection) || /\/v\d+(?:beta\d*)?$/.test(base) ? "" : "/v1"}/models`;
  const proxy = resolveOutboundProxy(connection.proxy, target);
  const start = performance.now();
  let category: ProviderConnectionTestCategory = "ok";
  let httpStatus: number | undefined = 200;
  const transport = guardedProviderProbe(
    connection.baseUrl,
    connection.proxy,
    approvedLocalOrigin,
  );
  try {
    if (mj) {
      await new MidjourneyClient(
        connection,
        undefined,
        transport,
      ).testConnection(signal);
    } else if (addon?.testConnection) {
      await addon.testConnection(
        {
          ...connection,
          capabilities: connection.capabilities.filter(
            (cap): cap is Exclude<typeof cap, "search"> => cap !== "search",
          ),
          fetchImpl: transport,
        },
        signal,
      );
    } else {
      const response = await transport(target, {
        signal,
        headers: {
          Authorization: `Bearer ${connection.apiKey}`,
          ...(gemini ? { "x-goog-api-key": connection.apiKey ?? "" } : {}),
        },
      });
      await response.body?.cancel();
      if (!response.ok)
        throw Object.assign(new Error("Provider probe failed"), {
          status: response.status,
        });
      httpStatus = response.status;
    }
  } catch (error) {
    httpStatus = undefined;
    category = "network_error";
    for (
      let cause: unknown = error;
      cause instanceof Error;
      cause = cause.cause
    ) {
      const detail = cause as Error & {
        status?: number;
        statusCode?: number;
        code?: string;
      };
      const status = detail.status ?? detail.statusCode;
      if (
        signal.aborted ||
        cause.name === "TimeoutError" ||
        detail.code === "UND_ERR_CONNECT_TIMEOUT"
      ) {
        category = "timeout";
        break;
      }
      if (
        status ||
        /Proxy (response|Authentication Required)/i.test(cause.message)
      ) {
        httpStatus = status;
        category =
          proxy.url && (status === 407 || !status)
            ? "proxy_unreachable"
            : status === 401 || status === 403
              ? "auth_failed"
              : "upstream_http_error";
        break;
      }
      if (
        proxy.url &&
        [
          "ECONNREFUSED",
          "ENOTFOUND",
          "ECONNRESET",
          "EAI_AGAIN",
          "UND_ERR_SOCKET",
        ].includes(detail.code ?? "")
      )
        category = "proxy_unreachable";
    }
  }
  const message = {
    ok: "连接成功。",
    timeout: "连接超时，请检查代理或上游服务。",
    proxy_unreachable: "代理不可达或代理认证失败。",
    auth_failed: "上游鉴权失败，请检查 API Key 或鉴权方式。",
    upstream_http_error: "上游返回 HTTP 错误，请检查服务地址。",
    network_error: "网络请求失败，请检查地址、DNS 或证书。",
  }[category];
  return {
    ok: category === "ok",
    proxySource:
      proxy.source === "local_direct_exempt"
        ? "connection_direct"
        : proxy.source,
    effectiveProxyLabel: proxy.label,
    latencyMs: Math.round(performance.now() - start),
    category,
    httpStatus,
    message,
  };
}
