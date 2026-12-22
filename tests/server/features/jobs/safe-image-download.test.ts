import { lookup } from "node:dns/promises";
import { EventEmitter, once } from "node:events";
import { type IncomingMessage, createServer, get as httpGet } from "node:http";
import { createServer as createTcpServer } from "node:net";
import { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { expect, it, vi } from "vitest";
import {
  downloadRemoteImageSafely,
  guardedProviderProbe,
  openRemoteAsset,
} from "../../../../apps/server/src/features/jobs/safe-image-download.js";
import { setRuntimeGlobalOutboundProxy } from "../../../../apps/server/src/net/outbound-proxy.js";
import { structuredLogger } from "../../../../apps/server/src/utils/structured-logger.js";

vi.mock("node:dns/promises", async (importOriginal) => {
  const dns = await importOriginal<typeof import("node:dns/promises")>();
  return { ...dns, lookup: vi.fn(dns.lookup) };
});

vi.mock("node:http", async (importOriginal) => {
  const http = await importOriginal<typeof import("node:http")>();
  return { ...http, get: vi.fn(http.get) };
});

const { proxyRequest } = vi.hoisted(() => ({
  proxyRequest:
    vi.fn<
      (
        target: URL,
        options: {
          dispatcher: { close(): Promise<void>; destroy(): Promise<void> };
        },
      ) => Promise<{
        body: Readable;
        statusCode: number;
        headers: Record<string, string>;
      }>
    >(),
}));
vi.mock("undici", async (importOriginal) => {
  const undici = await importOriginal<
    Record<string, unknown> & { request: typeof proxyRequest }
  >();
  proxyRequest.mockImplementation(undici.request);
  return { ...undici, request: proxyRequest };
});

it("allows only the explicitly configured loopback origin and checks redirect destinations", async () => {
  const server = createServer((request, response) => {
    if (request.url === "/redirect") {
      response.writeHead(302, {
        location: "/image",
      });
      response.end();
      return;
    }
    if (request.url === "/headers") {
      response.end(request.headers.referer ?? "missing");
      return;
    }
    if (request.url === "/forbidden") response.statusCode = 403;
    if (request.url === "/large-header")
      response.setHeader("content-length", "100");
    if (request.url === "/large-stream") response.write("large");
    if (request.url === "/expired") response.statusCode = 410;
    response.end("image");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Missing fixture port");
  const origin = `http://127.0.0.1:${address.port}`;
  try {
    await expect(
      downloadRemoteImageSafely(`${origin}/image`, { maxBytes: 10 }),
    ).rejects.toThrow("不可访问");
    await expect(
      downloadRemoteImageSafely(`${origin}/image`, {
        maxBytes: 10,
        allowOrigin: `${origin}1`,
      }),
    ).rejects.toThrow("不可访问");
    await expect(
      downloadRemoteImageSafely(`${origin}/image`, {
        maxBytes: 10,
        allowOrigin: origin,
      }),
    ).resolves.toEqual(Buffer.from("image"));
    await expect(
      downloadRemoteImageSafely(`${origin}/headers`, {
        maxBytes: 100,
        allowOrigin: origin,
        headers: { referer: "https://source.example" },
      }),
    ).resolves.toEqual(Buffer.from("https://source.example"));
    await expect(
      downloadRemoteImageSafely(`${origin}/redirect`, {
        maxBytes: 10,
        allowOrigin: origin,
      }),
    ).rejects.toThrow("不可访问");
    const options = { allowOrigin: origin, maxBytes: 8 };
    const forbidden = await openRemoteAsset(`${origin}/forbidden`, options);
    expect(forbidden.status).toBe(403);
    await expect(
      downloadRemoteImageSafely(`${origin}/forbidden`, options),
    ).rejects.toMatchObject({ code: "download_http_error" });
    for (const route of ["large-header", "large-stream"])
      await expect(
        downloadRemoteImageSafely(`${origin}/${route}`, options),
      ).rejects.toMatchObject({ code: "download_too_large" });
    const canceled = await openRemoteAsset(`${origin}/image`, options);
    await canceled.body?.getReader().cancel();
    const expired = await openRemoteAsset(`${origin}/expired`, {
      allowOrigin: origin,
    });
    expect(expired.status).toBe(410);
    await expired.body?.cancel();
    setRuntimeGlobalOutboundProxy(
      { managed: false, enabled: false },
      address.port,
    );
    await expect(
      downloadRemoteImageSafely(`${origin}/image`, { maxBytes: 10 }),
    ).rejects.toThrow("不可访问");
    await expect(
      downloadRemoteImageSafely(`${origin}/image`, {
        maxBytes: 10,
        allowOrigin: origin,
      }),
    ).rejects.toThrow("不可访问");
    setRuntimeGlobalOutboundProxy({ managed: false, enabled: false });
    await expect(
      downloadRemoteImageSafely(`${origin}/image`, {
        maxBytes: 2,
        allowOrigin: origin,
      }),
    ).rejects.toThrow("大小限制");
  } finally {
    setRuntimeGlobalOutboundProxy({ managed: false, enabled: false });
    server.close();
    await once(server, "close");
  }
});

it("pins HTTPS CONNECT targets to validated IPs and keeps proxy credentials on the proxy hop", async () => {
  const requests: string[] = [];
  const proxy = createTcpServer((socket) => {
    socket.on("data", (chunk) => {
      requests.push(chunk.toString("latin1"));
      socket.end(
        "HTTP/1.1 407 Proxy Authentication Required\r\nConnection: close\r\n\r\n",
      );
    });
  });
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  const address = proxy.address();
  if (!address || typeof address === "string")
    throw new Error("Missing proxy fixture port");
  const lookupAll = lookup as unknown as ReturnType<typeof vi.fn>;
  lookupAll.mockResolvedValueOnce([{ address: "93.184.216.34", family: 4 }]);
  try {
    await expect(
      downloadRemoteImageSafely("https://cdn.example.test/image.png", {
        maxBytes: 100,
        proxy: {
          mode: "custom",
          url: `http://user:secret@127.0.0.1:${address.port}`,
        },
      }),
    ).rejects.toThrow();
    expect(requests.join("")).toMatch(
      /CONNECT 93\.184\.216\.34:443 HTTP\/1\.1/i,
    );
    expect(requests.join("")).toMatch(
      /proxy-authorization: Basic dXNlcjpzZWNyZXQ=/i,
    );
    expect(requests.join("")).not.toContain("CONNECT cdn.example.test:443");
  } finally {
    proxy.close();
    await once(proxy, "close");
  }
});

it.each([
  ["blocked", [{ address: "198.51.100.1", family: 4 }]],
  [
    "mixed",
    [
      { address: "93.184.216.34", family: 4 },
      { address: "10.0.0.5", family: 4 },
    ],
  ],
])(
  "rejects a %s DNS answer before downloading or probing",
  async (_kind, records) => {
    const connection = vi.fn((socket: import("node:net").Socket) =>
      socket.destroy(),
    );
    const proxy = createTcpServer(connection);
    proxy.listen(0, "127.0.0.1");
    await once(proxy, "listening");
    const address = proxy.address();
    if (!address || typeof address === "string")
      throw new Error("Missing proxy fixture port");
    const lookupAll = lookup as unknown as ReturnType<typeof vi.fn>;
    lookupAll.mockResolvedValueOnce(records).mockResolvedValueOnce(records);
    const fetch = vi.spyOn(globalThis, "fetch");
    const warn = vi.spyOn(structuredLogger, "warn");
    const base = "https://cdn.example.test";
    const target = `${base}/private.png?token=signed-secret`;
    const options = {
      mode: "custom",
      url: `http://127.0.0.1:${address.port}`,
    } as const;
    const blocked = {
      name: "RemoteDownloadError",
      code: "download_blocked_address",
      message: "图层下载地址不可访问。",
    };
    try {
      await expect(
        downloadRemoteImageSafely(target, { maxBytes: 100, proxy: options }),
      ).rejects.toMatchObject(blocked);
      await expect(
        guardedProviderProbe(base, options)(target),
      ).rejects.toMatchObject(blocked);
      expect(connection).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith(
        "remote_asset_download_failed",
        expect.objectContaining({
          errorCode: blocked.code,
          causeChain: [{ code: blocked.code }],
        }),
      );
      expect(JSON.stringify(warn.mock.calls)).not.toMatch(
        /private.png|signed-secret/,
      );
    } finally {
      fetch.mockRestore();
      warn.mockRestore();
      proxy.close();
      await once(proxy, "close");
    }
  },
);

it.each([
  "ftp://cdn.example.test/image.png",
  "https://user:secret@cdn.example.test/image.png",
])(
  "preserves the invalid-address message before DNS or transport",
  async (target) => {
    const lookupAll = vi.mocked(lookup);
    lookupAll.mockClear();
    const fetch = vi.spyOn(globalThis, "fetch");
    const invalid = {
      name: "RemoteDownloadError",
      code: "download_blocked_address",
      message: "图层下载地址无效。",
    };
    try {
      await expect(
        downloadRemoteImageSafely(target, { maxBytes: 100 }),
      ).rejects.toMatchObject(invalid);
      await expect(
        guardedProviderProbe(target, undefined)(target),
      ).rejects.toMatchObject(invalid);
      expect(lookupAll).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      fetch.mockRestore();
    }
  },
);

it("does not cap a caller-supplied longer signal at 30 seconds", async () => {
  const server = createServer((_request, response) => response.end("image"));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Missing fixture port");
  const origin = `http://127.0.0.1:${address.port}`;
  const log = vi.spyOn(structuredLogger, "info");
  try {
    const controller = new AbortController();
    const response = await openRemoteAsset(`${origin}/image`, {
      allowOrigin: origin,
      signal: controller.signal,
    });
    await response.arrayBuffer();
    expect(log).toHaveBeenCalledWith(
      "remote_asset_download_attempt",
      expect.objectContaining({ totalTimeoutMs: 300_000 }),
    );
    const explicit = await openRemoteAsset(`${origin}/image`, {
      allowOrigin: origin,
      timeoutMs: 240_000,
    });
    await explicit.arrayBuffer();
    expect(log).toHaveBeenCalledWith(
      "remote_asset_download_attempt",
      expect.objectContaining({ totalTimeoutMs: 240_000 }),
    );
  } finally {
    log.mockRestore();
    server.close();
    await once(server, "close");
  }
});

it.each([
  ["slow", undefined],
  ["headers", "download_headers_timeout"],
  ["idle", "download_idle_timeout"],
  ["total", "download_total_timeout"],
  ["reset", "download_stream_reset"],
  ["cancel", undefined],
] as const)("classifies a local streaming download: %s", async (mode, code) => {
  const cancellation = new AbortController();
  const reason = new Error("local cancellation");
  const log = vi.spyOn(structuredLogger, "info");
  const warn = vi.spyOn(structuredLogger, "warn");
  const server = createServer(async (_request, response) => {
    if (mode === "headers") await delay(350);
    response.write("a");
    if (mode === "reset") {
      await delay(40);
      response.socket?.destroy();
    } else if (mode === "cancel") {
      await delay(40);
      cancellation.abort(reason);
    } else if (mode === "idle") {
      await delay(350);
      response.end("b");
    } else {
      for (let i = 0; i < 6 && !response.destroyed; i++) {
        await delay(40);
        response.write("b");
      }
      response.end("c");
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Missing fixture port");
  const origin = `http://127.0.0.1:${address.port}`;
  try {
    const result = downloadRemoteImageSafely(
      `${origin}/private.png?token=signed-secret`,
      {
        maxBytes: 20,
        allowOrigin: origin,
        headersTimeoutMs: 180,
        idleTimeoutMs: 160,
        totalTimeoutMs: mode === "total" ? 190 : 1200,
        signal: cancellation.signal,
        logContext: { attempt: 1 },
      },
    );
    if (mode === "slow") {
      await expect(result).resolves.toEqual(Buffer.from("abbbbbbc"));
      expect(log).toHaveBeenCalledWith(
        "remote_asset_download_succeeded",
        expect.objectContaining({
          targetHost: new URL(origin).host,
          proxySource: "local_direct_exempt",
          bytesReceived: 8,
          dnsMs: expect.any(Number),
          headersMs: expect.any(Number),
          firstChunkMs: expect.any(Number),
          lastChunkMs: expect.any(Number),
          totalMs: expect.any(Number),
          attempt: 1,
        }),
      );
    } else if (mode === "cancel") await expect(result).rejects.toBe(reason);
    else {
      await expect(result).rejects.toMatchObject({
        name: "RemoteDownloadError",
        code,
      });
      expect(warn).toHaveBeenCalledWith(
        "remote_asset_download_failed",
        expect.objectContaining({
          errorCode: code,
          causeChain: expect.any(Array),
        }),
      );
    }
    expect(JSON.stringify([...log.mock.calls, ...warn.mock.calls])).not.toMatch(
      /private.png|signed-secret/,
    );
  } finally {
    log.mockRestore();
    warn.mockRestore();
    server.closeAllConnections();
    server.close();
    await once(server, "close");
  }
});

it("preserves original hostname in HTTPS CONNECT through proxy when public DNS returns TUN Fake-IP", async () => {
  const requests: string[] = [];
  const proxy = createTcpServer((socket) => {
    socket.on("data", (chunk) => {
      requests.push(chunk.toString("latin1"));
      socket.end(
        "HTTP/1.1 407 Proxy Authentication Required\r\nConnection: close\r\n\r\n",
      );
    });
  });
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  const address = proxy.address();
  if (!address || typeof address === "string")
    throw new Error("Missing proxy fixture port");
  const lookupAll = lookup as unknown as ReturnType<typeof vi.fn>;
  lookupAll.mockResolvedValueOnce([{ address: "198.18.0.124", family: 4 }]);
  try {
    await expect(
      downloadRemoteImageSafely("https://cdn.example.test/image.png", {
        maxBytes: 100,
        proxy: {
          mode: "custom",
          url: `http://user:secret@127.0.0.1:${address.port}`,
        },
      }),
    ).rejects.toThrow();
    const transcript = requests.join("");
    expect(transcript).toMatch(/CONNECT cdn\.example\.test:443 HTTP\/1\.1/i);
    expect(transcript).toMatch(/proxy-authorization: Basic dXNlcjpzZWNyZXQ=/i);
    expect(transcript).not.toContain("198.18.0.124");
  } finally {
    proxy.close();
    await once(proxy, "close");
  }
});

it("preserves original hostname in guardedProviderProbe proxy CONNECT when public DNS returns TUN Fake-IP", async () => {
  const requests: string[] = [];
  const proxy = createTcpServer((socket) => {
    socket.on("data", (chunk) => {
      requests.push(chunk.toString("latin1"));
      socket.end(
        "HTTP/1.1 407 Proxy Authentication Required\r\nConnection: close\r\n\r\n",
      );
    });
  });
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  const address = proxy.address();
  if (!address || typeof address === "string")
    throw new Error("Missing proxy fixture port");
  const lookupAll = lookup as unknown as ReturnType<typeof vi.fn>;
  lookupAll.mockResolvedValueOnce([{ address: "198.18.0.124", family: 4 }]);
  try {
    await expect(
      guardedProviderProbe("https://api.example.test", {
        mode: "custom",
        url: `http://user:secret@127.0.0.1:${address.port}`,
      })("https://api.example.test/v1/status"),
    ).rejects.toThrow();
    const transcript = requests.join("");
    expect(transcript).toMatch(/CONNECT api\.example\.test:443 HTTP\/1\.1/i);
    expect(transcript).toMatch(/proxy-authorization: Basic dXNlcjpzZWNyZXQ=/i);
    expect(transcript).not.toContain("198.18.0.124");
  } finally {
    proxy.close();
    await once(proxy, "close");
  }
});

it("allows a Fake-IP DNS answer in direct mode for TUN routing without blocking", async () => {
  const lookupAll = lookup as unknown as ReturnType<typeof vi.fn>;
  lookupAll
    .mockResolvedValueOnce([{ address: "198.18.0.124", family: 4 }])
    .mockResolvedValueOnce([{ address: "198.18.0.124", family: 4 }]);
  let capturedUrl: URL | undefined;
  let resolvedTarget: { address: string; family: number } | undefined;
  const mockedHttpGet = vi.mocked(httpGet);
  mockedHttpGet.mockImplementationOnce(((
    url: URL,
    options: {
      lookup?: (
        hostname: string,
        opts: unknown,
        cb: (err: Error | null, address: string, family: number) => void,
      ) => void;
    },
    callback?: (response: IncomingMessage) => void,
  ) => {
    capturedUrl = url;
    options.lookup?.(url.hostname, {}, (_err, address, family) => {
      resolvedTarget = { address, family };
    });
    const body = Object.assign(Readable.from([Buffer.from("tun-direct-ok")]), {
      statusCode: 200,
      headers: { "content-type": "image/png" },
    }) as unknown as IncomingMessage;
    queueMicrotask(() => callback?.(body));
    return new EventEmitter() as unknown as ReturnType<typeof httpGet>;
  }) as unknown as typeof httpGet);
  const fetchSpy = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(new Response("probe-ok", { status: 200 }));
  try {
    await expect(
      downloadRemoteImageSafely("http://cdn.example.test/image.png", {
        maxBytes: 100,
        proxy: { mode: "direct" },
      }),
    ).resolves.toEqual(Buffer.from("tun-direct-ok"));
    expect(capturedUrl?.href).toBe("http://cdn.example.test/image.png");
    expect(resolvedTarget).toEqual({ address: "198.18.0.124", family: 4 });

    const probeResponse = await guardedProviderProbe(
      "https://api.example.test",
      { mode: "direct" },
    )("https://api.example.test/health");
    expect(probeResponse.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledWith(
      "https://api.example.test/health",
      expect.objectContaining({ redirect: "error" }),
    );
  } finally {
    fetchSpy.mockRestore();
  }
});

it.each([
  [
    "literal Fake-IP",
    "http://198.18.0.124",
    "http://198.18.0.124/image.png",
    [{ address: "198.18.0.124", family: 4 }],
  ],
  [
    "localhost resolving to Fake-IP",
    "http://localhost",
    "http://localhost/image.png",
    [{ address: "198.18.0.124", family: 4 }],
  ],
  [
    "subdomain of localhost resolving to Fake-IP",
    "http://foo.localhost",
    "http://foo.localhost/image.png",
    [{ address: "198.18.0.124", family: 4 }],
  ],
  [
    "mixed Fake-IP and private IP",
    "https://cdn.example.test",
    "https://cdn.example.test/image.png",
    [
      { address: "198.18.0.124", family: 4 },
      { address: "10.0.0.5", family: 4 },
    ],
  ],
  [
    "mixed Fake-IP and loopback IP",
    "https://cdn.example.test",
    "https://cdn.example.test/image.png",
    [
      { address: "198.18.0.124", family: 4 },
      { address: "127.0.0.1", family: 4 },
    ],
  ],
  [
    "mixed Fake-IP and public IP",
    "https://cdn.example.test",
    "https://cdn.example.test/image.png",
    [
      { address: "198.18.0.124", family: 4 },
      { address: "93.184.216.34", family: 4 },
    ],
  ],
])(
  "rejects %s in direct and proxy modes without touching the proxy",
  async (_label, base, target, records) => {
    const connection = vi.fn((socket: import("node:net").Socket) =>
      socket.destroy(),
    );
    const proxy = createTcpServer(connection);
    proxy.listen(0, "127.0.0.1");
    await once(proxy, "listening");
    const address = proxy.address();
    if (!address || typeof address === "string")
      throw new Error("Missing proxy fixture port");
    const lookupAll = lookup as unknown as ReturnType<typeof vi.fn>;
    lookupAll
      .mockResolvedValueOnce(records)
      .mockResolvedValueOnce(records)
      .mockResolvedValueOnce(records)
      .mockResolvedValueOnce(records);
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const proxyConfig = {
      mode: "custom",
      url: `http://127.0.0.1:${address.port}`,
    } as const;
    const blocked = {
      name: "RemoteDownloadError",
      code: "download_blocked_address",
      message: "图层下载地址不可访问。",
    };
    try {
      await expect(
        downloadRemoteImageSafely(target, {
          maxBytes: 100,
          proxy: { mode: "direct" },
        }),
      ).rejects.toMatchObject(blocked);
      await expect(
        downloadRemoteImageSafely(target, {
          maxBytes: 100,
          proxy: proxyConfig,
        }),
      ).rejects.toMatchObject(blocked);
      await expect(
        guardedProviderProbe(base, { mode: "direct" })(target),
      ).rejects.toMatchObject(blocked);
      await expect(
        guardedProviderProbe(base, proxyConfig)(target),
      ).rejects.toMatchObject(blocked);
      expect(connection).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
      proxy.close();
      await once(proxy, "close");
    }
  },
);

it.each([
  "redirect",
  "forbidden",
  "large header",
  "large stream",
  "cancel",
  "abort",
  "eof",
] as const)(
  "disposes proxy streams safely on %s, including rejected dispatcher teardown",
  async (scenario) => {
    vi.mocked(lookup).mockResolvedValue([
      { address: "198.18.0.24", family: 4 },
    ] as never);
    setRuntimeGlobalOutboundProxy({
      managed: true,
      enabled: true,
      url: "http://127.0.0.1:9",
    });
    const close = vi.fn().mockRejectedValue(new Error("close fixture"));
    const destroy = vi.fn().mockRejectedValue(new Error("destroy fixture"));
    let sent = false;
    const body = new Readable({
      read() {
        if (scenario === "large stream") this.push(Buffer.alloc(8));
        else if (scenario === "eof") this.push(null);
        else if (scenario === "abort" || scenario === "cancel") {
          if (!sent) {
            sent = true;
            this.push(Buffer.from("x"));
          }
        }
      },
      destroy(error, callback) {
        callback(
          error ??
            (this.readableEnded
              ? null
              : Object.assign(new Error("aborted fixture"), {
                  code: "UND_ERR_ABORTED",
                })),
        );
      },
    });
    const errors: unknown[] = [];
    const onError = (error: unknown) => errors.push(error);
    process.on("uncaughtException", onError);
    process.on("unhandledRejection", onError);
    proxyRequest.mockImplementationOnce(async (_target, options) => {
      Object.assign(options?.dispatcher ?? {}, { close, destroy });
      return {
        body,
        statusCode:
          scenario === "redirect" ? 302 : scenario === "forbidden" ? 403 : 200,
        headers:
          scenario === "redirect"
            ? { location: "/next" }
            : scenario === "large header"
              ? { "content-length": "100" }
              : {},
      };
    });
    if (scenario === "redirect") {
      proxyRequest.mockImplementationOnce(async (_target, options) => {
        Object.assign(options?.dispatcher ?? {}, { close, destroy });
        return {
          body: Readable.from([Buffer.from("ok")]),
          statusCode: 200,
          headers: {},
        };
      });
    }
    const url = "http://cdn.example.test/image";
    const controller = new AbortController();
    const options = { signal: controller.signal, maxBytes: 4 };
    try {
      if (scenario === "large header" || scenario === "large stream")
        await expect(
          downloadRemoteImageSafely(url, options),
        ).rejects.toMatchObject({ code: "download_too_large" });
      else {
        const response = await openRemoteAsset(url, options);
        if (scenario === "forbidden") expect(response.status).toBe(403);
        else if (scenario === "cancel")
          await response.body?.getReader().cancel();
        else if (scenario === "abort") {
          const reader = response.body?.getReader();
          await reader?.read();
          controller.abort(new Error("caller canceled"));
          await expect(reader?.read()).rejects.toThrow("caller canceled");
        } else {
          expect(await response.text()).toBe(
            scenario === "redirect" ? "ok" : "",
          );
        }
      }
      await delay(0);
      expect(errors).toEqual([]);
      expect(close).toHaveBeenCalledTimes(
        scenario === "redirect" || scenario === "eof" ? 1 : 0,
      );
      expect(destroy).toHaveBeenCalledTimes(scenario === "eof" ? 0 : 1);
    } finally {
      process.off("uncaughtException", onError);
      process.off("unhandledRejection", onError);
      vi.mocked(lookup).mockReset();
      setRuntimeGlobalOutboundProxy({ managed: false, enabled: false });
    }
  },
);
