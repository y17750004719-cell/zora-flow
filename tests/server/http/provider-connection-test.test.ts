import { lookup } from "node:dns/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProviderConnection } from "../../../apps/server/src/config/env.js";
import { testProviderConnection } from "../../../apps/server/src/http/provider-connection-test.js";
import { setRuntimeGlobalOutboundProxy } from "../../../apps/server/src/net/outbound-proxy.js";

vi.mock("node:dns/promises", () => ({
  lookup: vi.fn().mockResolvedValue([{ address: "93.184.216.34", family: 4 }]),
}));

const connection: ProviderConnection = {
  providerId: "example",
  connectionId: "example",
  protocol: "responses",
  baseUrl: "https://provider.example/v1",
  capabilities: ["chat"],
  models: [],
  enabled: true,
  apiKey: "top-secret",
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  setRuntimeGlobalOutboundProxy({ managed: false, enabled: false });
});

describe("fixed provider connection diagnostics", () => {
  it.each([
    [401, "auth_failed"],
    [403, "auth_failed"],
    [429, "upstream_http_error"],
    [500, "upstream_http_error"],
  ] as const)(
    "classifies fixed model probe HTTP %s",
    async (status, category) => {
      const fetch = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValue(new Response(null, { status }));
      vi.stubGlobal("fetch", fetch);
      const result = await testProviderConnection(connection);
      expect(result).toMatchObject({ ok: false, category, httpStatus: status });
      expect(JSON.stringify(result)).not.toContain("top-secret");
      expect(fetch.mock.calls[0]?.[0]).toBe(
        "https://provider.example/v1/models",
      );
    },
  );

  it("reports timeout and the selected proxy source without forwarding caller URLs", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockRejectedValue(
        Object.assign(new Error("timed out"), { name: "TimeoutError" }),
      );
    vi.stubGlobal("fetch", fetch);
    setRuntimeGlobalOutboundProxy({
      managed: true,
      enabled: true,
      url: "http://proxy.example:8080",
    });
    const result = await testProviderConnection(connection);
    expect(result).toMatchObject({
      ok: false,
      category: "timeout",
      proxySource: "global_setting",
    });
    expect(result.effectiveProxyLabel).not.toContain("top-secret");
    expect(fetch.mock.calls[0]?.[0]).toBe("https://93.184.216.34/v1/models");
    expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get("host")).toBe(
      "provider.example",
    );
  });
});

it("admits only an approved loopback supplier before handing credentials to transport", async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValue(new Response(null, { status: 200 }));
  vi.stubGlobal("fetch", fetch);
  vi.mocked(lookup).mockImplementationOnce(
    async () => [{ address: "127.0.0.1", family: 4 }] as never,
  );
  const local = { ...connection, baseUrl: "http://127.0.0.1:43119" };
  expect((await testProviderConnection(local)).ok).toBe(false);
  expect(fetch).not.toHaveBeenCalled();
  vi.mocked(lookup).mockImplementationOnce(
    async () => [{ address: "127.0.0.1", family: 4 }] as never,
  );
  expect((await testProviderConnection(local, local.baseUrl)).ok).toBe(true);
  expect(
    new Headers(fetch.mock.calls[0]?.[1]?.headers).get("authorization"),
  ).toBe("Bearer top-secret");
});

it.each([
  ["serper", "/images", "x-api-key"],
  ["tavily", "/search", "authorization"],
] as const)(
  "probes %s with guarded mock transport and redacts credentials",
  async (engine, path, header) => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    vi.stubGlobal("fetch", fetch);
    const search: ProviderConnection = {
      ...connection,
      protocol: "image-search",
      capabilities: ["search"],
      baseUrl: "https://provider.example",
      proxy: { mode: "direct" },
      imageSearchConfig: { engine, priority: 100, safeSearch: "moderate" },
    };
    for (const [status, category] of [
      [200, "ok"],
      [401, "auth_failed"],
      [429, "upstream_http_error"],
      [500, "upstream_http_error"],
    ] as const) {
      fetch.mockResolvedValueOnce(new Response(null, { status }));
      const result = await testProviderConnection(search);
      expect(result).toMatchObject({ category, httpStatus: status });
      expect(JSON.stringify(result)).not.toContain("top-secret");
    }
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(new URL(String(url)).pathname).toBe(path);
    expect(new Headers(init?.headers).get(header)).toContain("top-secret");
    fetch.mockRejectedValueOnce(new DOMException(String(url), "TimeoutError"));
    const timeout = await testProviderConnection(search);
    expect(timeout.category).toBe("timeout");
    expect(JSON.stringify(timeout)).not.toContain("top-secret");
  },
);

it.each([
  ["/v1", ""],
  ["/v1beta", ""],
  ["/proxy/V1BETA///", "/proxy"],
])(
  "normalizes the native Gemini model probe for %s",
  async (suffix, prefix) => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    setRuntimeGlobalOutboundProxy({ managed: true, enabled: false });
    expect(
      (
        await testProviderConnection({
          ...connection,
          protocol: "gemini",
          baseUrl: `https://provider.example${suffix}`,
        })
      ).ok,
    ).toBe(true);
    expect(fetch.mock.calls[0]?.[0]).toBe(
      `https://provider.example${prefix}/v1beta/models`,
    );
  },
);
