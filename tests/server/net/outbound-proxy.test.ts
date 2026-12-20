import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearOutboundProxyAgents,
  resolveOutboundProxy,
  setRuntimeGlobalOutboundProxy,
} from "../../../apps/server/src/net/outbound-proxy.js";

afterEach(() => {
  vi.unstubAllEnvs();
  setRuntimeGlobalOutboundProxy({ managed: false, enabled: false }, 43321);
  clearOutboundProxyAgents();
});

describe("outbound proxy routing", () => {
  it("keeps managed global settings ahead of the process environment", () => {
    vi.stubEnv("GLOBAL_AGENT_HTTP_PROXY", "http://env.example:8080");
    setRuntimeGlobalOutboundProxy({ managed: true, enabled: false }, 43321);
    expect(
      resolveOutboundProxy(undefined, "https://provider.example"),
    ).toMatchObject({ source: "global_disabled_direct" });
    setRuntimeGlobalOutboundProxy(
      { managed: true, enabled: true, url: "http://global.example:8080" },
      43321,
    );
    expect(
      resolveOutboundProxy(undefined, "https://provider.example"),
    ).toMatchObject({ source: "global_setting" });
  });

  it("gives explicit connection policy precedence and exempts only Zora origins", () => {
    setRuntimeGlobalOutboundProxy(
      { managed: true, enabled: true, url: "http://global.example:8080" },
      43321,
    );
    expect(
      resolveOutboundProxy({ mode: "direct" }, "https://provider.example"),
    ).toMatchObject({ source: "connection_direct" });
    expect(
      resolveOutboundProxy(
        { mode: "custom", url: "http://custom.example:8080" },
        "https://provider.example",
      ),
    ).toMatchObject({ source: "connection_custom" });
    expect(
      resolveOutboundProxy(
        { mode: "custom", url: "http://custom.example:8080" },
        "http://127.0.0.1:43321/api",
      ),
    ).toMatchObject({ source: "local_direct_exempt" });
    expect(
      resolveOutboundProxy(undefined, "http://127.0.0.1:43322/mock"),
    ).toMatchObject({ source: "global_setting" });
  });
});
