import { describe, expect, it } from "vitest";
import { WebImageProxyRegistry } from "../../../../apps/server/src/features/web-images/proxy-token-registry.js";

describe("web image proxy token registry", () => {
  it("signs and verifies tokens, rejecting tampering", () => {
    const registry = new WebImageProxyRegistry();
    const token = registry.register({ imageUrl: "https://example.com/a.png" });
    expect(registry.resolve(token).status).toBe("ok");
    const changed = token[23] === "A" ? "B" : "A";
    expect(
      registry.resolve(token.slice(0, 23) + changed + token.slice(24)).status,
    ).toBe("invalid");
    expect(registry.resolve(token.replace(".", "-")).status).toBe("invalid");
    expect(registry.resolve(`${token}x`).status).toBe("invalid");
    expect(
      registry.resolve("aaaaaaaaaaaaaaaaaaaaaa.bbbbbbbbbbbbbbbbbbbbbb").status,
    ).toBe("invalid");
  });
  it("expires entries and evicts oldest entries", () => {
    const registry = new WebImageProxyRegistry(1, 1);
    const expired = registry.register({
      imageUrl: "https://example.com/a.png",
      expiresAt: Date.now() - 1,
    });
    expect(registry.resolve(expired).status).toBe("expired");
    const first = registry.register({ imageUrl: "https://example.com/a.png" });
    registry.register({ imageUrl: "https://example.com/b.png" });
    expect(registry.resolve(first).status).toBe("invalid");
  });
});
