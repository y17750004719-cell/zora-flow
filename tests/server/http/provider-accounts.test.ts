import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { expect, it, vi } from "vitest";
import { AccountActivity } from "../../../apps/server/src/agent/accounts/account-activity.js";
import { createAccountStatusReader } from "../../../apps/server/src/agent/accounts/account-status.js";
import { createLoginManager } from "../../../apps/server/src/agent/accounts/login-manager.js";
import { createUsageCredentialStore } from "../../../apps/server/src/agent/accounts/usage-providers/credential-store.js";
import { createUsageRegistry } from "../../../apps/server/src/agent/accounts/usage-providers/registry.js";
import { createRuntimeAgentRunnerConfigStore } from "../../../apps/server/src/config/runtime-agent-runner-config.js";
import { createLocalRequestAuthenticator } from "../../../apps/server/src/database/user.js";
import { registerProviderAccountRoutes } from "../../../apps/server/src/http/provider-accounts.js";

it("authenticates and manages isolated accounts without exposing credentials", async () => {
  const root = await mkdtemp(join(tmpdir(), "zora-accounts-http-"));
  const app = Fastify();
  const store = createRuntimeAgentRunnerConfigStore(root);
  const secrets = createUsageCredentialStore(root);
  const activity = new AccountActivity();
  const statuses = createAccountStatusReader({
    dataRoot: root,
    fingerprint: async () => "missing",
    codexAuth: async () => null,
    codexUsage: async () => ({ status: "unavailable" }),
    claudeStatus: async () => ({ loggedIn: false }),
    claudeToken: async () => null,
    claudeUsage: async () => ({ status: "unavailable" }),
    antigravityUsage: async () => ({ status: "unavailable" }),
  });
  const login = createLoginManager(async () => ({
    start: async () => ({ authUrl: "https://example.test/login" }),
    cancel: async () => {},
    close: async () => {},
  }));
  const usage = createUsageRegistry({
    store,
    secrets,
    copilot: async () => ({ status: "unavailable" }),
    fetcher: vi.fn(
      async (input) =>
        new Response(
          JSON.stringify(
            String(input).endsWith("/go/status")
              ? {
                  access: {
                    meters: {
                      fiveHour: { usedMicroCents: "2", limitMicroCents: "10" },
                      week: { usedMicroCents: "4", limitMicroCents: "10" },
                    },
                  },
                }
              : {
                  billingMode: "prepaid",
                  mode: "pay-as-you-go",
                  balanceMicroCents: "300000000",
                },
          ),
        ),
    ) as typeof fetch,
  });
  const local = createLocalRequestAuthenticator();
  const invalidateCodexProbe = vi.fn();
  registerProviderAccountRoutes(app, {
    dataRoot: root,
    store,
    secrets,
    activity,
    statuses,
    login,
    usage,
    logoutCodex: vi.fn(async () => {}),
    invalidateCodexProbe,
    auth: {
      authenticate: (request) =>
        request.headers.authorization
          ? local.authenticate(request)
          : Promise.resolve(null),
    },
  });
  try {
    const base = "/api/provider-accounts";
    const headers = { authorization: "Bearer fixture" };
    const statusSpy = vi.spyOn(statuses, "read");
    const usageSpy = vi.spyOn(usage, "all");
    await store.updateAgentConfig("claude-acp", { enabled: true });
    await store.updateAgentConfig("antigravity-acp", { enabled: true });
    const overview = await app.inject({ url: `${base}/overview`, headers });
    expect(
      overview.json().providers.map((provider: { id: string }) => provider.id),
    ).not.toEqual(expect.arrayContaining(["claude-acp", "antigravity-acp"]));
    statusSpy.mockClear();
    usageSpy.mockClear();
    expect(
      (await app.inject({ url: `${base}/overview?statusRefresh=1`, headers }))
        .statusCode,
    ).toBe(200);
    expect(statusSpy).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(Object),
      true,
    );
    expect(usageSpy).toHaveBeenCalledWith(false);
    expect(
      overview.json().providers.map((provider: { id: string }) => provider.id),
    ).toEqual(expect.arrayContaining(["codex", "claude", "antigravity"]));
    expect((await app.inject({ url: `${base}/overview` })).statusCode).toBe(
      401,
    );
    for (const provider of ["cursor", "grok"] as const) {
      const configured = await app.inject({
        method: "PUT",
        url: `${base}/usage-providers/${provider}/config`,
        headers,
        payload: {
          enabled: false,
          connectionMode: "dedicated-key",
          secret: `${provider}-fixture-secret`,
        },
      });
      expect(configured.statusCode).toBe(200);
      expect(configured.body).not.toContain("fixture-secret");
      expect(await secrets.get(provider)).toBe(`${provider}-fixture-secret`);
    }
    const openCodeConfig = await app.inject({
      method: "PUT",
      url: `${base}/usage-providers/opencode-go/config`,
      headers,
      payload: {
        enabled: true,
        connectionMode: "dedicated-key",
        credentialKind: "cookie",
        workspaceId: "org_123",
        secret: "__Host-console_session=fixture-secret",
      },
    });
    expect(openCodeConfig.statusCode).toBe(200);
    const openCodeUsage = await app.inject({
      method: "POST",
      url: `${base}/usage-providers/opencode-go/refresh`,
      headers,
    });
    expect(openCodeUsage.json()).toMatchObject({
      status: "available",
      windows: { session: { usedPercent: 20 }, weekly: { usedPercent: 40 } },
      balances: [{ currency: "USD", totalBalance: 3 }],
    });
    expect(openCodeUsage.body).not.toContain("fixture-secret");
    expect(
      (
        await app.inject({
          method: "POST",
          url: `${base}/providers/codex/add-sessions`,
          payload: {},
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: "POST",
          url: `${base}/providers/antigravity/add-sessions`,
          headers,
          payload: {},
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: "POST",
          url: `${base}/providers/codex/add-sessions`,
          headers,
          payload: { method: "claude" },
        })
      ).statusCode,
    ).toBe(400);
    const stagedAdd = await app.inject({
      method: "POST",
      url: `${base}/providers/codex/add-sessions`,
      headers,
      payload: {},
    });
    expect(stagedAdd.statusCode).toBe(200);
    expect(stagedAdd.json()).toMatchObject({
      agentId: "codex",
      status: "pending",
      authUrl: "https://example.test/login",
    });
    // Starting an add-session must NOT add a ghost account to store.
    expect(store.getState().agents.codex?.accounts).toHaveLength(1);
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `${base}/login-sessions/${stagedAdd.json().id}`,
          headers,
        })
      ).json(),
    ).toEqual({ ok: true });
    const stagedClaudeApiKey = await app.inject({
      method: "POST",
      url: `${base}/providers/claude/add-sessions`,
      headers,
      payload: { method: "apiKey", apiKey: "staged-secret-never-echo" },
    });
    expect(stagedClaudeApiKey.statusCode).toBe(200);
    expect(stagedClaudeApiKey.body).not.toContain("staged-secret-never-echo");
    expect(stagedClaudeApiKey.json()).toMatchObject({
      agentId: "claude",
      status: "completed",
    });
    expect(
      (
        await app.inject({
          method: "POST",
          url: `${base}/providers/codex/accounts`,
          payload: {},
        })
      ).statusCode,
    ).toBe(401);
    const created = await app.inject({
      method: "POST",
      url: `${base}/providers/codex/accounts`,
      headers,
      payload: { label: "A" },
    });
    expect(created.statusCode).toBe(200);
    const id = created.json().id;
    expect(
      (
        await app.inject({
          method: "PUT",
          url: `${base}/providers/codex/accounts/order`,
          headers,
          payload: { accountIds: [id, id] },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: "PUT",
          url: `${base}/providers/codex/accounts/order`,
          headers,
          payload: { accountIds: [id, "system"] },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: `${base}/providers/codex/accounts/${id}`,
          headers,
          payload: { paused: true, active: true },
        })
      ).statusCode,
    ).toBe(200);
    expect(store.getState().agents.codex?.activeAccountId).toBe(id);
    expect(invalidateCodexProbe).toHaveBeenCalledTimes(1);
    const started = await app.inject({
      method: "POST",
      url: `${base}/providers/codex/accounts/${id}/login`,
      headers,
      payload: { method: "apiKey", apiKey: "dont-return-me" },
    });
    expect(started.statusCode).toBe(200);
    expect(started.body).not.toContain("dont-return-me");
    const loginId = started.json().id;
    expect(
      (
        await app.inject({ url: `${base}/login-sessions/${loginId}`, headers })
      ).json(),
    ).toMatchObject({ id: loginId, status: "completed" });
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `${base}/login-sessions/${loginId}`,
          headers,
        })
      ).json(),
    ).toEqual({ ok: true });
    expect(
      (
        await app.inject({
          method: "PUT",
          url: `${base}/settings`,
          headers,
          payload: { autoSwitchAccounts: true },
        })
      ).statusCode,
    ).toBe(200);
    expect(store.getState().autoSwitchAccounts).toBe(true);
    expect(
      (
        await app.inject({
          method: "POST",
          url: `${base}/providers/codex/accounts/${id}/refresh-usage`,
          headers,
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: "POST",
          url: `${base}/usage-providers/cursor/refresh`,
          headers,
        })
      ).json(),
    ).toMatchObject({ status: "not-configured", category: "more" });
    expect(
      (
        await app.inject({
          method: "POST",
          url: `${base}/providers/codex/accounts/${id}/logout`,
          headers,
        })
      ).statusCode,
    ).toBe(200);
    expect(invalidateCodexProbe).toHaveBeenCalledTimes(2);
    const refreshAll = await app.inject({
      method: "POST",
      url: `${base}/refresh-all`,
      headers,
    });
    expect(refreshAll.statusCode).toBe(200);
    expect(refreshAll.body).not.toContain("fixture-secret");
    expect(
      await readFile(join(root, "agent-runners.json"), "utf8"),
    ).not.toContain("dont-return-me");
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `${base}/providers/codex/accounts/system`,
          headers,
        })
      ).statusCode,
    ).toBe(400);
    const release = activity.acquire("codex", id);
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `${base}/providers/codex/accounts/${id}`,
          headers,
        })
      ).statusCode,
    ).toBe(400);
    release();
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `${base}/providers/codex/accounts/${id}`,
          headers,
        })
      ).statusCode,
    ).toBe(200);
    expect(invalidateCodexProbe).toHaveBeenCalledTimes(3);
    expect(store.getState().agents.codex?.activeAccountId).toBe("system");
  } finally {
    await login.close();
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});
