import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createAccountStatusReader } from "../../../../apps/server/src/agent/accounts/account-status.js";
const proxyMock = vi.hoisted(() => ({ resolve: vi.fn(() => vi.fn()) }));
vi.mock("../../../../apps/server/src/net/outbound-proxy.js", () => ({
  resolveConnectionFetch: proxyMock.resolve,
}));
import {
  parseClaudeAccountProxy,
  readClaudeAccountProxy,
} from "../../../../apps/server/src/agent/accounts/usage-providers/claude-settings-proxy.js";

it("resolves account proxy settings without exposing authentication", async () => {
  const dir = await mkdtemp(join(tmpdir(), "claude-proxy-fixture-"));
  try {
    await writeFile(
      join(dir, "settings.json"),
      JSON.stringify({
        env: { HTTPS_PROXY: "http://fixture:private@proxy.example:8080" },
      }),
    );
    expect(
      await readClaudeAccountProxy(dir, join(dir, "managed.json")),
    ).toEqual({
      mode: "custom",
      url: "http://fixture:private@proxy.example:8080/",
    });
    await writeFile(
      join(dir, "managed.json"),
      JSON.stringify({ env: { HTTPS_PROXY: "http://managed.example:8080" } }),
    );
    expect(
      await readClaudeAccountProxy(dir, join(dir, "managed.json")),
    ).toEqual({ mode: "custom", url: "http://managed.example:8080/" });
    expect(
      parseClaudeAccountProxy({
        env: {
          HTTPS_PROXY: "http://proxy.example:8080",
          NO_PROXY: ".anthropic.com",
        },
      }),
    ).toEqual({ mode: "direct" });
    expect(() =>
      parseClaudeAccountProxy({
        env: { HTTPS_PROXY: "http://proxy.example", NO_PROXY: "10.0.0.0/8" },
      }),
    ).toThrow();
    expect(() =>
      parseClaudeAccountProxy({ env: { HTTPS_PROXY: "bad-private-url" } }),
    ).toThrow();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it("does not send Claude OAuth when its account proxy cannot be resolved", async () => {
  const usage = vi.fn(async () => ({ status: "unavailable" as const }));
  const reader = createAccountStatusReader({
    dataRoot: "/unused",
    fingerprint: async () => "fixture",
    claudeStatus: async () => ({ loggedIn: true }),
    claudeToken: async () => "fixture-token",
    claudeProxy: async () => {
      throw new Error("fixture-proxy-secret");
    },
    claudeUsage: usage,
  });
  const result = await reader.read("claude", {
    id: "system",
    kind: "system",
    paused: false,
    createdAt: "2026-01-01T00:00:00Z",
  });
  expect(result).toMatchObject({ loggedIn: true, usageStatus: "unavailable" });
  expect(usage).not.toHaveBeenCalled();
  expect(JSON.stringify(result)).not.toContain("fixture-");
});

it("passes the account-specific proxy to the usage transport", async () => {
  const proxy = { mode: "custom" as const, url: "http://proxy.example:8080/" };
  const usage = vi.fn(async () => ({ status: "unavailable" as const }));
  const reader = createAccountStatusReader({
    dataRoot: "/unused",
    fingerprint: async () => "fixture",
    claudeStatus: async () => ({ loggedIn: true }),
    claudeToken: async () => "fixture-token",
    claudeProxy: async () => proxy,
    claudeUsage: usage,
  });
  await reader.read("claude", {
    id: "system",
    kind: "system",
    paused: false,
    createdAt: "2026-01-01T00:00:00Z",
  });
  expect(proxyMock.resolve).toHaveBeenCalledWith(proxy);
  expect(usage).toHaveBeenCalledWith("fixture-token", expect.any(Function));
});
