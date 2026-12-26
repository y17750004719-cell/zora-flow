import {
  agentRunnerDefaultsUpdateSchema,
  agentRunnerProbeResultSchema,
  agentRunnerRateLimitWindowSchema,
  codexRunnerConfigSchema,
} from "@zora/shared";
import { expect, it } from "vitest";

it("defaults Codex to disabled safe mode and validates runner settings", () => {
  expect(codexRunnerConfigSchema.parse({})).toEqual({
    enabled: false,
    permissionMode: "safe",
    defaultReasoningEffort: "default",
  });
  expect(
    codexRunnerConfigSchema.safeParse({ permissionMode: "unrestricted" })
      .success,
  ).toBe(false);
  expect(
    agentRunnerDefaultsUpdateSchema.safeParse({ defaultEngine: "unknown" })
      .success,
  ).toBe(true);
  expect(
    codexRunnerConfigSchema.parse({ apiKey: "secret" }),
  ).not.toHaveProperty("apiKey");
});

it("validates probe model efforts and nullable quota window metadata", () => {
  expect(
    agentRunnerProbeResultSchema.safeParse({
      installed: true,
      authenticated: false,
      models: [],
      rateLimits: null,
      probedAt: "2026-12-22T00:00:00Z",
    }).success,
  ).toBe(true);
  expect(
    agentRunnerProbeResultSchema.safeParse({
      installed: true,
      authenticated: true,
      models: [{ id: "model" }],
      probedAt: "2026-12-22T00:00:00Z",
    }).success,
  ).toBe(false);
  const window = { usedPercent: 100, windowDurationMins: null, resetsAt: null };
  expect(agentRunnerRateLimitWindowSchema.parse(window)).toEqual(window);
  expect(
    agentRunnerRateLimitWindowSchema.safeParse({ ...window, usedPercent: 101 })
      .success,
  ).toBe(false);
});

it("validates agent ids and account metadata without accepting credential fields", async () => {
  const { agentEngineIdSchema, agentAccountMetaSchema, agentConfigSchema } =
    await import("@zora/shared");
  expect(agentEngineIdSchema.safeParse("claude-acp").success).toBe(true);
  for (const id of ["../bad", "Upper", "", "x".repeat(65)])
    expect(agentEngineIdSchema.safeParse(id).success).toBe(false);
  const system = {
    id: "system",
    kind: "system",
    paused: false,
    createdAt: "2026-12-22T00:00:00.000Z",
  };
  expect(
    agentAccountMetaSchema.safeParse({ ...system, apiKey: "secret" }).success,
  ).toBe(false);
  expect(
    agentConfigSchema.safeParse({ accounts: [system, system] }).success,
  ).toBe(false);
  expect(
    agentConfigSchema.safeParse({
      accounts: [system],
      activeAccountId: "missing",
    }).success,
  ).toBe(false);
});

it("accepts ACP distribution fixtures and rejects malformed account snapshots", async () => {
  const {
    agentCatalogItemSchema,
    agentAccountRuntimeStatusSchema,
    usageProviderSnapshotSchema,
  } = await import("@zora/shared");
  expect(
    agentCatalogItemSchema.safeParse({
      id: "example-acp",
      name: "Example",
      version: "1.0.0",
      distribution: {
        binary: {
          "darwin-aarch64": {
            archive: "https://example.com/agent.tar.gz",
            cmd: "./agent",
            sha256: "a".repeat(64),
          },
        },
        npx: { package: "example@1.0.0", args: ["--acp"] },
      },
    }).success,
  ).toBe(true);
  expect(
    agentCatalogItemSchema.safeParse({
      id: "example-acp",
      name: "Example",
      version: "1.0.0",
      distribution: {
        binary: {
          "darwin-aarch64": {
            archive: "https://example.com/x",
            cmd: "x",
            sha256: "invalid",
          },
        },
      },
    }).success,
  ).toBe(false);
  expect(
    agentAccountRuntimeStatusSchema.safeParse({
      loggedIn: false,
      usageStatus: "unavailable",
      liveCheckedAt: "2026-12-22T00:00:00Z",
    }).success,
  ).toBe(true);
  expect(
    usageProviderSnapshotSchema.safeParse({
      providerId: "deepseek",
      displayName: "DeepSeek",
      category: "usage-only",
      status: "unsupported",
      checkedAt: "2026-12-22T00:00:00Z",
    }).success,
  ).toBe(true);
});
