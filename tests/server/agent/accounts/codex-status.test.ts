import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createAccountStatusReader } from "../../../../apps/server/src/agent/accounts/account-status.js";
import { readCodexAccountIdentity } from "../../../../apps/server/src/agent/accounts/codex-status.js";
import { readCodexUsageAuth } from "../../../../apps/server/src/agent/accounts/usage-providers/auth-readers.js";
import { createCodexRunner } from "../../../../apps/server/src/agent/runners/codex/index.js";
import { createAgentRunService } from "../../../../apps/server/src/agent/runtime.js";
import { loadServerEnv } from "../../../../apps/server/src/config/env.js";
import { createRuntimeAgentRunnerConfigStore } from "../../../../apps/server/src/config/runtime-agent-runner-config.js";
import { writeMockCodex } from "../runners/mock-codex.js";

function makeJwt(payload: Record<string, unknown>) {
  const header = Buffer.from(JSON.stringify({ alg: "none" })).toString(
    "base64url",
  );
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${header}.${body}.sig`;
}

it("runs readCodexAccountIdentity, probe, and streamRun with permissionMode inherit and no workspaceDir", async () => {
  const root = await mkdtemp(join(tmpdir(), "codex-inherit-flow-"));
  const codexHome = join(root, "codex-home");
  await mkdir(codexHome);
  vi.stubEnv("HOME", root);
  vi.stubEnv("CODEX_HOME", codexHome);
  const runner = createCodexRunner(root);
  try {
    const binaryPath = await writeMockCodex(
      root,
      `
      if (request.method === "initialize") reply({ userAgent: "mock-codex/1.0" });
      if (request.method === "account/read") reply({ account: { email: "inherit@example.test", planType: "plus" } });
      if (request.method === "model/list") reply({ data: [{ id: "gpt-5", displayName: "GPT-5", isDefault: true }] });
      if (request.method === "account/rateLimits/read") reply({ ordinaryUsageAllowed: true, rateLimits: { primary: { usedPercent: 0 } } });
      if (request.method === "thread/start") reply({ thread: { id: "thread-inherit" } });
      if (request.method === "turn/start") {
        reply({ turn: { id: "turn-inherit" } });
        notify("item/agentMessage/delta", { itemId: "msg-1", delta: "ok-inherit" });
        notify("turn/completed", { turn: { status: "completed" } });
      }
    `,
    );

    const identity = await readCodexAccountIdentity(
      root,
      {
        enabled: true,
        binaryPath,
        permissionMode: "inherit",
        defaultReasoningEffort: "default",
      },
      codexHome,
    );
    expect(identity).toEqual({
      loggedIn: true,
      email: "inherit@example.test",
      planType: "plus",
    });

    const probeResult = await runner.probe(
      {
        enabled: true,
        binaryPath,
        permissionMode: "inherit",
        defaultReasoningEffort: "default",
      },
      true,
    );
    expect(probeResult).toMatchObject({
      installed: true,
      authenticated: true,
      accountLabel: "inherit@example.test",
      planType: "plus",
      defaultModel: "gpt-5",
    });

    const store = createRuntimeAgentRunnerConfigStore(root);
    await store.initialize();
    await store.updateAgentConfig("codex", {
      enabled: true,
      binaryPath,
      permissionMode: "inherit",
    });
    expect(store.getState().globalPermissionMode).toBe("safe");
    expect(store.getState().agents.codex?.permissionMode).toBe("inherit");

    const service = createAgentRunService({
      env: loadServerEnv({ dataRoot: root }, {}),
      runnerConfigStore: store,
      externalRunners: [runner],
    });
    try {
      const created = service.createRun({
        agentEngine: "codex",
        sessionId: "session-inherit",
        conversationId: "conv-inherit",
        prompt: "hello",
      });
      const events = [];
      for await (const event of service.streamRun(created.runId)) {
        events.push(event);
      }
      expect(events[0]).toMatchObject({ type: "run.started" });
      expect(events).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: "message.delta",
            delta: "ok-inherit",
          }),
        ]),
      );
      expect(events.at(-1)).toMatchObject({ type: "run.completed" });
    } finally {
      service.dispose();
      await service.closeRunners();
    }
  } finally {
    await runner.dispose();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
}, 20_000);

it("falls back to auth.json JWT identity and codex-backend usage when codex app-server transiently fails", async () => {
  const root = await mkdtemp(join(tmpdir(), "codex-status-fallback-"));
  const codexHome = join(root, "codex-home");
  await mkdir(codexHome);
  try {
    const idToken = makeJwt({
      email: "fallback@example.test",
      "https://api.openai.com/auth": { chatgpt_plan_type: "plus" },
    });
    await writeFile(
      join(codexHome, "auth.json"),
      JSON.stringify({
        tokens: {
          access_token: "access-token-fixture",
          id_token: idToken,
          account_id: "acct-fallback",
        },
      }),
    );

    const parsedAuth = await readCodexUsageAuth(codexHome);
    expect(parsedAuth).toEqual({
      loggedIn: true,
      token: "access-token-fixture",
      accountId: "acct-fallback",
      email: "fallback@example.test",
      planType: "plus",
    });

    // Broken binary simulates codex app-server failure/timeout.
    const identity = await readCodexAccountIdentity(
      root,
      {
        enabled: true,
        binaryPath: join(root, "missing-codex"),
        permissionMode: "inherit",
        defaultReasoningEffort: "default",
      },
      codexHome,
    );
    expect(identity).toEqual({
      loggedIn: true,
      email: "fallback@example.test",
      planType: "plus",
      probeFailed: true,
    });

    const reader = createAccountStatusReader({
      dataRoot: root,
      fingerprint: async () => "fp-1",
      codexAuth: async () => parsedAuth,
      codexIdentity: async () => ({ loggedIn: false, probeFailed: true }),
      codexUsage: async () => ({
        status: "available",
        planType: "plus",
        primary: { usedPercent: 0, windowDurationMins: 300, resetsAt: null },
        secondary: {
          usedPercent: 52,
          windowDurationMins: 10080,
          resetsAt: null,
        },
      }),
    });
    const status = await reader.read(
      "codex",
      {
        id: "system",
        kind: "system",
        paused: false,
        createdAt: "2026-01-01T00:00:00Z",
      },
      true,
    );
    expect(status).toMatchObject({
      loggedIn: true,
      email: "fallback@example.test",
      planType: "plus",
      usageStatus: "available",
    });
    expect(status).not.toHaveProperty("probeFailed");

    // Authoritative logged-out response from app-server with unavailable usage stays logged out.
    const loggedOutReader = createAccountStatusReader({
      dataRoot: root,
      fingerprint: async () => "fp-2",
      codexAuth: async () => parsedAuth,
      codexIdentity: async () => ({ loggedIn: false }),
      codexUsage: async () => ({ status: "unavailable" }),
    });
    const loggedOutStatus = await loggedOutReader.read(
      "codex",
      {
        id: "system",
        kind: "system",
        paused: false,
        createdAt: "2026-01-01T00:00:00Z",
      },
      true,
    );
    expect(loggedOutStatus).toMatchObject({
      loggedIn: false,
      usageStatus: "unavailable",
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
