import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { expect, it, vi } from "vitest";
import { createManagedAccountDirectory } from "../../../apps/server/src/agent/accounts/account-dirs.js";
import { createCodexRunner } from "../../../apps/server/src/agent/runners/codex/index.js";
import type { ExternalAgentRunner } from "../../../apps/server/src/agent/runners/types.js";
import { createRuntimeAgentRunnerConfigStore } from "../../../apps/server/src/config/runtime-agent-runner-config.js";
import { createLocalRequestAuthenticator } from "../../../apps/server/src/database/user.js";
import { registerAgentRunnerRoutes } from "../../../apps/server/src/http/agent-runners.js";
import { writeMockCodex } from "../agent/runners/mock-codex.js";

it("authenticates all runner routes and tests a zero-turn draft", async () => {
  const root = await mkdtemp(join(tmpdir(), "codex-routes-"));
  vi.stubEnv("CODEX_HOME", root);
  const app = Fastify();
  const runner = createCodexRunner(root);
  try {
    const binaryPath = await writeMockCodex(
      root,
      `
      if (request.method === "initialize") reply({ userAgent: "mock/1" });
      if (request.method === "account/read") reply({ account: { planType: "plus" } });
      if (request.method === "model/list") reply({ data: [{ id: "retired", displayName: "Retired", hidden: true }, { id: "visible", displayName: "Visible", isDefault: true }] });
      if (request.method === "account/rateLimits/read") reply({ ordinaryUsageAllowed: true, rateLimits: { primary: { usedPercent: 20 } } });
      if (request.method === "turn/start") process.exit(9);
    `,
    );
    const store = createRuntimeAgentRunnerConfigStore(root);
    const local = createLocalRequestAuthenticator();
    registerAgentRunnerRoutes(app, {
      store,
      runners: [runner],
      detectInstalled: async () => store.setCodexDetected(true),
      auth: {
        authenticate: (request) =>
          request.headers.authorization
            ? local.authenticate(request)
            : Promise.resolve(null),
      },
    });

    const base = "/api/agent-runners";
    for (const [method, url] of [
      ["GET", base],
      ["PUT", `${base}/defaults`],
      ["PUT", `${base}/codex/config`],
      ["GET", `${base}/codex/probe`],
      ["GET", `${base}/codex/rate-limits`],
      ["POST", `${base}/codex/test`],
    ] as const)
      expect((await app.inject({ method, url })).statusCode).toBe(401);
    const headers = { authorization: "Bearer fixture" };
    expect((await app.inject({ url: base, headers })).json()).toMatchObject({
      runners: [{ id: "codex", enabled: true, probe: null }],
    });
    const configure = (payload: object) =>
      app.inject({
        method: "PUT",
        url: `${base}/codex/config`,
        headers,
        payload,
      });
    expect(
      (
        await configure({
          enabled: true,
          permissionMode: "workspace",
          workspaceDir: root,
        })
      ).statusCode,
    ).toBe(400);
    const draft = await app.inject({
      method: "POST",
      url: `${base}/codex/test`,
      headers,
      payload: { binaryPath },
    });
    expect(draft.json()).toMatchObject({
      ok: true,
      latencyMs: expect.any(Number),
    });
    expect(store.getState().runners.codex.binaryPath).toBeUndefined();
    expect((await configure({ enabled: true, binaryPath })).statusCode).toBe(
      200,
    );
    expect(
      (
        await app.inject({
          method: "PUT",
          url: `${base}/defaults`,
          headers,
          payload: { defaultEngine: "codex" },
        })
      ).json(),
    ).toMatchObject({ defaultEngine: "codex" });
    expect(
      (
        await app.inject({ url: `${base}/codex/probe?refresh=1`, headers })
      ).json(),
    ).toMatchObject({
      installed: true,
      authenticated: true,
      models: [{ id: "visible" }],
      defaultModel: "visible",
    });
    expect(
      (
        await app.inject({
          url: `${base}/codex/rate-limits?refresh=1`,
          headers,
        })
      ).json(),
    ).toMatchObject({
      ordinaryUsageAllowed: true,
      primary: { usedPercent: 20 },
    });
    const cleared = await configure({ workspaceDir: "/unused" });
    expect(cleared.statusCode).toBe(200);
    expect((await configure({ workspaceDir: null })).statusCode).toBe(200);
    expect(store.getState().runners.codex.workspaceDir).toBeUndefined();
    expect((await configure({ enabled: false })).json()).toMatchObject({
      defaultEngine: "builtin",
      runners: [{ id: "codex", enabled: false }],
    });
  } finally {
    await app.close();
    await runner.dispose();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
}, 20_000);
it("passes system and managed account context to Codex routes", async () => {
  const root = await mkdtemp(join(tmpdir(), "codex-active-route-"));
  const app = Fastify();
  const store = createRuntimeAgentRunnerConfigStore(root);
  const seen: { probe: unknown[]; limits: unknown[]; test: unknown[] } = {
    probe: [],
    limits: [],
    test: [],
  };
  const runner = {
    id: "codex",
    displayName: "Codex",
    description: "",
    validateConfig: vi.fn(),
    probe: vi.fn(async (config) => {
      seen.probe.push(config);
      return {
        installed: true,
        authenticated: false,
        models: [],
        probedAt: new Date().toISOString(),
      };
    }),
    readRateLimits: vi.fn(async (config) => {
      seen.limits.push(config);
      return null;
    }),
    testConnection: vi.fn(async (config) => {
      seen.test.push(config);
      return { ok: true, message: "ok", latencyMs: 1 };
    }),
    run: vi.fn(async function* () {}),
    dispose: vi.fn(),
  } as unknown as ExternalAgentRunner;
  const local = createLocalRequestAuthenticator();
  try {
    await store.initialize();
    await store.updateAgentConfig("codex", {});
    registerAgentRunnerRoutes(app, {
      auth: {
        authenticate: (request) =>
          request.headers.authorization
            ? local.authenticate(request)
            : Promise.resolve(null),
      },
      dataRoot: root,
      store,
      runners: [runner],
    });
    const headers = { authorization: "Bearer fixture" };
    const base = "/api/agent-runners";
    await app.inject({ url: base, headers });
    await app.inject({ url: `${base}/codex/probe`, headers });
    await app.inject({ url: `${base}/codex/rate-limits`, headers });
    await app.inject({
      method: "POST",
      url: `${base}/codex/test`,
      headers,
      payload: {},
    });
    expect(seen.probe[0]).toMatchObject({ activeAccountId: "system" });
    expect(seen.limits[0]).toMatchObject({ activeAccountId: "system" });
    expect(seen.test[0]).toMatchObject({ activeAccountId: "system" });
    await store.addManagedAccount("codex", { id: "acc_managed" });
    const managedHome = await createManagedAccountDirectory(
      root,
      "codex",
      "acc_managed",
    );
    await store.setActiveAccount("codex", "acc_managed");
    const overview = await app.inject({ url: base, headers });
    expect(overview.json().runners[0].config).toMatchObject({
      activeAccountId: "acc_managed",
      managedHome,
    });
    await app.inject({ url: `${base}/codex/probe`, headers });
    await app.inject({ url: `${base}/codex/rate-limits`, headers });
    await app.inject({
      method: "POST",
      url: `${base}/codex/test`,
      headers,
      payload: {},
    });
    expect(seen.probe[1]).toMatchObject({
      activeAccountId: "acc_managed",
      managedHome,
    });
    expect(seen.limits[1]).toMatchObject({
      activeAccountId: "acc_managed",
      managedHome,
    });
    expect(seen.test[1]).toMatchObject({
      activeAccountId: "acc_managed",
      managedHome,
    });
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});
