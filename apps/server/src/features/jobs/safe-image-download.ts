import { lookup } from "node:dns/promises";
import { type IncomingMessage, get as httpGet } from "node:http";

import { get as httpsGet } from "node:https";
import { BlockList, isIP } from "node:net";
import { Readable } from "node:stream";
import type { ProviderProxyConfig } from "@zora/shared";
import { Agent, request } from "undici";
import {
  createProxyAgent,
  currentConnectionProxy,
  isLocalZoraTarget,
  resolveOutboundProxy,
} from "../../net/outbound-proxy.js";
import { structuredLogger } from "../../utils/structured-logger.js";

export type RemoteDownloadErrorCode =
  | "download_blocked_address"
  | "download_headers_timeout"
  | "download_idle_timeout"
  | "download_total_timeout"
  | "download_stream_reset"
  | "download_http_error"
  | "download_too_large";

export type RemoteDownloadDiagnostics = {
  targetHost: string;
  proxySource: string;
  attempt?: number;
  statusCode?: number;
  bytesReceived: number;
  dnsMs: number;
  headersMs?: number;
  firstChunkMs?: number;
  lastChunkMs?: number;
  totalMs: number;
};

export class RemoteDownloadError extends Error {
  readonly statusCode?: number;
  readonly diagnostics?: RemoteDownloadDiagnostics;

  constructor(
    readonly code: RemoteDownloadErrorCode,
    message: string,
    options?: {
      cause?: unknown;
      statusCode?: number;
      diagnostics?: RemoteDownloadDiagnostics;
    },
  ) {
    super(message, options);
    this.name = "RemoteDownloadError";
    if (options?.statusCode !== undefined) this.statusCode = options.statusCode;
    if (options?.diagnostics) this.diagnostics = options.diagnostics;
  }
}

export type SafeImageDownloadOptions = {
  maxBytes: number;
  timeoutMs?: number;
  headersTimeoutMs?: number;
  idleTimeoutMs?: number;
  totalTimeoutMs?: number;
  signal?: AbortSignal;
  allowOrigin?: string;
  proxy?: ProviderProxyConfig | undefined;
  headers?: Record<string, string>;
  contentType?: (mime: string) => void;
  logContext?: { jobId?: string; jobType?: string; attempt?: number };
};

type RemoteAssetOptions = Omit<
  SafeImageDownloadOptions,
  "maxBytes" | "contentType"
>;

const privateAddresses = new BlockList();
for (const [network, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
] as const)
  privateAddresses.addSubnet(network, bits, "ipv4");
// Local TUN proxies (e.g. Mihomo/Clash) commonly map public hostnames to RFC 2544 Fake-IPs.
const fakeIpAddresses = new BlockList();
fakeIpAddresses.addSubnet("198.18.0.0", 15, "ipv4");
const reservedIPv6 = new BlockList();
for (const [network, bits] of [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
] as const)
  reservedIPv6.addSubnet(network, bits, "ipv6");
const globalIPv6 = new BlockList();
globalIPv6.addSubnet("2000::", 3, "ipv6");

async function validatedTarget(url: URL, localOrigin?: string) {
  if (
    (url.protocol !== "https:" && url.protocol !== "http:") ||
    url.username ||
    url.password
  )
    throw new RemoteDownloadError(
      "download_blocked_address",
      "图层下载地址无效。",
    );
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const normalizedHost = host.toLowerCase().replace(/\.+$/, "");
  const isLiteralIp = isIP(host) !== 0 || isIP(normalizedHost) !== 0;
  const isLocalHostName =
    normalizedHost === "localhost" || normalizedHost.endsWith(".localhost");
  const addresses = await lookup(host, { all: true });
  const address = addresses[0];
  const loopback =
    localOrigin === url.origin &&
    !isLocalZoraTarget(url) &&
    ["127.0.0.1", "localhost", "::1"].includes(host);
  const allAllowed =
    addresses.length > 0 &&
    addresses.every(({ address, family }) =>
      loopback && (address === "127.0.0.1" || address === "::1")
        ? true
        : family === 4
          ? !privateAddresses.check(address) && !fakeIpAddresses.check(address)
          : globalIPv6.check(address, "ipv6") &&
            !reservedIPv6.check(address, "ipv6"),
    );
  if (allAllowed && address) return { host, address, loopback, fakeIp: false };
  const allFakeIp =
    !isLiteralIp &&
    !isLocalHostName &&
    addresses.length > 0 &&
    addresses.every(
      ({ address, family }) => family === 4 && fakeIpAddresses.check(address),
    );
  if (allFakeIp && address)
    return { host, address, loopback: false, fakeIp: true };
  throw new RemoteDownloadError(
    "download_blocked_address",
    "图层下载地址不可访问。",
  );
}

export function guardedProviderProbe(
  baseUrl: string,
  proxy: ProviderProxyConfig | undefined,
  approvedLocalOrigin?: string,
  redirectMode: "error" | "manual" = "error",
): typeof fetch {
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.origin !== new URL(baseUrl).origin)
      throw new Error("探测地址与供应商连接不匹配。");
    const { host, address, loopback, fakeIp } = await validatedTarget(
      url,
      approvedLocalOrigin,
    );
    const proxyUrl = loopback
      ? undefined
      : resolveOutboundProxy(proxy, url).url;
    if (fakeIp) {
      structuredLogger.debug("remote_asset_fake_ip_detected", {
        targetHost: url.host,
        viaProxy: Boolean(proxyUrl),
        context: "provider_probe",
      });
    }
    const dispatcher = proxyUrl
      ? createProxyAgent(proxyUrl, fakeIp || isIP(host) ? undefined : host)
      : new Agent({
          connectTimeout: 30_000,
          connect: {
            lookup: (_hostname, options, callback) => {
              if (options.all) callback(null, [address]);
              else callback(null, address.address, address.family);
            },
          },
        });
    const headers = new Headers(init?.headers);
    if (proxyUrl && !fakeIp) {
      headers.set("host", url.host);
      url.hostname =
        address.family === 6 ? `[${address.address}]` : address.address;
    }
    try {
      return await fetch(url.href, {
        ...init,
        headers,
        redirect: redirectMode,
        dispatcher,
      } as unknown as RequestInit);
    } finally {
      void dispatcher.close().catch(noop);
    }
  };
}

const noop = () => undefined;

function createSafeDisposer(
  body: Readable,
  dispatcher?: { close(): Promise<void>; destroy(): Promise<void> },
) {
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    const ended = body.readableEnded;
    // The Web stream adapter can detach its error listener before destroy emits.
    try {
      body.on("error", noop);
      if (!body.destroyed) body.destroy();
    } catch {
      // Dispatcher teardown still needs to run if destroying the stream throws.
    }
    if (dispatcher)
      void Promise.resolve()
        .then(() => (ended ? dispatcher.close() : dispatcher.destroy()))
        .catch(noop);
  };
}

async function openImage(
  url: URL,
  signal: AbortSignal,
  options: RemoteAssetOptions,
  initial: boolean,
  headersTimeoutMs: number,
  diagnostics: RemoteDownloadDiagnostics,
) {
  const dnsStart = performance.now();
  const { host, address, loopback, fakeIp } = await validatedTarget(
    url,
    initial ? options.allowOrigin : undefined,
  ).finally(() => {
    diagnostics.dnsMs += Math.round(performance.now() - dnsStart);
  });
  signal.throwIfAborted();
  const resolution = loopback
    ? { source: "local_direct_exempt", url: undefined }
    : resolveOutboundProxy(options.proxy ?? currentConnectionProxy(), url);
  diagnostics.proxySource = resolution.source;
  const proxy = resolution.url;
  if (fakeIp) {
    structuredLogger.debug("remote_asset_fake_ip_detected", {
      ...options.logContext,
      targetHost: url.host,
      proxySource: resolution.source,
      viaProxy: Boolean(proxy),
    });
  }
  if (proxy) {
    // Pin CONNECT to validated public IPs, but keep the original domain for TUN Fake-IPs so the proxy resolves it remotely.
    const target = fakeIp ? url : new URL(url.href);
    if (!fakeIp) {
      target.hostname =
        address.family === 6 ? `[${address.address}]` : address.address;
    }
    const dispatcher = createProxyAgent(
      proxy,
      fakeIp || isIP(host) ? undefined : host,
    );
    try {
      const response = await request(target, {
        dispatcher,
        signal,
        headers: {
          ...(options.headers ?? {}),
          ...(fakeIp ? {} : { host: url.host }),
        },
        headersTimeout: headersTimeoutMs,
        bodyTimeout: 0,
      });
      return {
        ...response,
        dispose: createSafeDisposer(response.body, dispatcher),
      };
    } catch (error) {
      void dispatcher.destroy().catch(noop);
      throw error;
    }
  }
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    const get = url.protocol === "https:" ? httpsGet : httpGet;
    get(
      url,
      {
        signal,
        headers: options.headers,
        agent: false,
        family: address.family,
        lookup: (_hostname, _options, callback) =>
          callback(null, address.address, address.family),
      },
      resolve,
    ).on("error", reject);
  });
  return {
    statusCode: response.statusCode ?? 0,
    headers: response.headers,
    body: response,
    dispose: createSafeDisposer(response),
  };
}

export async function openRemoteAsset(
  value: string,
  options: RemoteAssetOptions,
): Promise<Response> {
  return openManagedAsset(value, options);
}

async function openManagedAsset(
  value: string,
  options: RemoteAssetOptions,
  maxBytes?: number,
): Promise<Response> {
  let url = new URL(value);
  const startedAt = performance.now();
  const elapsed = () => Math.round(performance.now() - startedAt);
  const headersTimeoutMs = options.headersTimeoutMs ?? 30_000;
  const idleTimeoutMs = options.idleTimeoutMs ?? 45_000;
  const totalTimeoutMs = options.totalTimeoutMs ?? options.timeoutMs ?? 300_000;
  const controller = new AbortController();
  const signal = options.signal
    ? AbortSignal.any([options.signal, controller.signal])
    : controller.signal;
  const diagnostics: RemoteDownloadDiagnostics = {
    targetHost: url.host,
    proxySource: "unresolved",
    bytesReceived: 0,
    dnsMs: 0,
    totalMs: 0,
    ...(options.logContext?.attempt !== undefined
      ? { attempt: options.logContext.attempt }
      : {}),
  };
  const totalTimer = setTimeout(
    () =>
      controller.abort(
        new RemoteDownloadError(
          "download_total_timeout",
          "远端素材下载超过总时长上限。",
        ),
      ),
    totalTimeoutMs,
  );
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  const logFields = () => ({
    ...options.logContext,
    ...diagnostics,
    totalMs: elapsed(),
  });
  structuredLogger.info("remote_asset_download_attempt", {
    ...options.logContext,
    targetHost: url.host,
    headersTimeoutMs,
    idleTimeoutMs,
    totalTimeoutMs,
  });
  const cleanup = () => {
    clearTimeout(totalTimer);
    clearTimeout(idleTimer);
  };
  const failure = (raw: unknown) => {
    cleanup();
    const reason = signal.aborted ? signal.reason : raw;
    const chain = downloadCauseChain(reason);
    let error = reason;
    if (!options.signal?.aborted) {
      if (reason instanceof RemoteDownloadError) {
        error = new RemoteDownloadError(reason.code, reason.message, {
          cause: reason.cause,
          ...(reason.statusCode === undefined
            ? {}
            : { statusCode: reason.statusCode }),
          diagnostics: logFields(),
        });
      } else if (
        chain.some(
          ({ code }) =>
            code === "UND_ERR_HEADERS_TIMEOUT" ||
            code === "UND_ERR_CONNECT_TIMEOUT",
        )
      ) {
        error = new RemoteDownloadError(
          "download_headers_timeout",
          "连接远端图源或等待响应头超时。",
          { cause: reason, diagnostics: logFields() },
        );
      } else if (
        chain.some(({ code }) =>
          [
            "ECONNRESET",
            "UND_ERR_SOCKET",
            "ERR_STREAM_PREMATURE_CLOSE",
            "stream_closed",
          ].includes(code),
        )
      ) {
        error = new RemoteDownloadError(
          "download_stream_reset",
          "远端图源连接提前断开。",
          { cause: reason, diagnostics: logFields() },
        );
      }
    }
    structuredLogger.warn("remote_asset_download_failed", {
      ...logFields(),
      errorCode: downloadCauseChain(error)[0]?.code,
      causeChain: chain,
    });
    return error;
  };
  try {
    for (let redirects = 0; redirects < 4; redirects++) {
      signal.throwIfAborted();
      diagnostics.targetHost = url.host;
      diagnostics.proxySource = "unresolved";
      const response = await new Promise<Awaited<ReturnType<typeof openImage>>>(
        (resolve, reject) => {
          const onAbort = () => reject(signal.reason);
          signal.addEventListener("abort", onAbort, { once: true });
          const timer = setTimeout(
            () =>
              controller.abort(
                new RemoteDownloadError(
                  "download_headers_timeout",
                  "连接远端图源或等待响应头超时。",
                ),
              ),
            headersTimeoutMs,
          );
          void openImage(
            url,
            signal,
            options,
            redirects === 0,
            headersTimeoutMs,
            diagnostics,
          )
            .then((response) => {
              if (signal.aborted) response.dispose();
              else resolve(response);
            }, reject)
            .finally(() => {
              clearTimeout(timer);
              signal.removeEventListener("abort", onAbort);
            });
        },
      );
      const status = response.statusCode;
      diagnostics.statusCode = status;
      diagnostics.headersMs = elapsed();
      const location = response.headers.location;
      if (status >= 300 && status < 400 && typeof location === "string") {
        response.dispose();
        url = new URL(location, url);
        continue;
      }
      const headers = new Headers();
      for (const key of ["content-length", "content-type"] as const) {
        const value = response.headers[key];
        if (typeof value === "string") headers.set(key, value);
      }
      if (status < 200 || status >= 300) {
        response.dispose();
        const error = new RemoteDownloadError(
          "download_http_error",
          `无法下载远端素材（HTTP ${status}）。`,
          { statusCode: status },
        );
        if (maxBytes !== undefined) throw error;
        failure(error);
        return new Response(null, { status, headers });
      }
      if (
        maxBytes !== undefined &&
        Number(headers.get("content-length")) > maxBytes
      ) {
        response.dispose();
        throw new RemoteDownloadError(
          "download_too_large",
          "图层文件超过大小限制。",
        );
      }
      if ([204, 205].includes(status)) {
        response.dispose();
        cleanup();
        structuredLogger.info("remote_asset_download_succeeded", logFields());
        return new Response(null, { status, headers });
      }
      const reader = (
        Readable.toWeb(response.body, {
          strategy: { highWaterMark: 0 },
        }) as ReadableStream<Uint8Array>
      ).getReader();
      return withRemoteUrl(
        new Response(
          new ReadableStream<Uint8Array>({
            async pull(stream) {
              idleTimer = setTimeout(
                () =>
                  controller.abort(
                    new RemoteDownloadError(
                      "download_idle_timeout",
                      "远端素材下载流长时间无新数据。",
                    ),
                  ),
                idleTimeoutMs,
              );
              try {
                signal.throwIfAborted();
                const { done, value } = await reader.read();
                signal.throwIfAborted();
                if (done) {
                  cleanup();
                  response.dispose();
                  structuredLogger.info(
                    "remote_asset_download_succeeded",
                    logFields(),
                  );
                  stream.close();
                  return;
                }
                diagnostics.bytesReceived += value.byteLength;
                diagnostics.lastChunkMs = elapsed();
                diagnostics.firstChunkMs ??= diagnostics.lastChunkMs;
                if (
                  maxBytes !== undefined &&
                  diagnostics.bytesReceived > maxBytes
                )
                  throw new RemoteDownloadError(
                    "download_too_large",
                    "图层文件超过大小限制。",
                  );
                stream.enqueue(value);
              } catch (error) {
                response.dispose();
                stream.error(failure(error));
              } finally {
                clearTimeout(idleTimer);
              }
            },
            cancel() {
              cleanup();
              response.dispose();
              void reader.cancel().catch(noop);
            },
          }),
          { status, headers },
        ),
        url,
      );
    }
    throw new Error("图层下载重定向次数过多。");
  } catch (error) {
    throw failure(error);
  }
}

// Remote error messages can contain arbitrary credentials and signed URLs.
function withRemoteUrl(response: Response, url: URL) {
  // The response wraps a checked Node stream, so Fetch cannot populate url automatically.
  Object.defineProperty(response, "url", { value: url.href });
  return response;
}

function downloadCauseChain(raw: unknown) {
  const chain: { code: string }[] = [];
  for (
    let error = raw;
    error instanceof Error && chain.length < 5;
    error = error.cause
  ) {
    const code = (error as { code?: unknown }).code;
    const known =
      typeof code === "string" &&
      /^(?:E[A-Z_]+|UND_ERR_[A-Z_]+|ABORT_ERR|download_[a-z_]+)$/.test(code)
        ? code
        : undefined;
    chain.push({
      code:
        known ??
        (/aborted|socket hang up|premature close/i.test(error.message)
          ? "stream_closed"
          : error.name === "AbortError" || error.name === "TimeoutError"
            ? error.name
            : "Error"),
    });
  }
  return chain;
}

export async function downloadRemoteImageSafely(
  value: string,
  options: SafeImageDownloadOptions,
): Promise<Buffer> {
  const response = await openManagedAsset(value, options, options.maxBytes);
  const reader = response.body?.getReader();
  try {
    if (!reader)
      throw new RemoteDownloadError(
        "download_http_error",
        "远端素材响应没有内容。",
        { statusCode: response.status },
      );
    options.contentType?.(response.headers.get("content-type") ?? "");
    const chunks: Buffer[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks, total);
  } finally {
    if (reader)
      await reader.cancel().catch((error) => {
        // A failed stream already reported the transfer error.
        if (!(error instanceof RemoteDownloadError) && !options.signal?.aborted)
          structuredLogger.debug("remote_asset_download_cancel_failed", {
            causeChain: downloadCauseChain(error),
          });
      });
    reader?.releaseLock();
  }
}
