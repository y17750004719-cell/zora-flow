import { expect, it, vi } from "vitest";
import {
  fetchDeepSeekUsage,
  parseDeepSeekBalancePayload,
} from "../../../../apps/server/src/agent/accounts/usage-providers/deepseek.js";

it("maps actual DeepSeek balances without exposing credentials", async () => {
  const payload = {
    is_available: true,
    balance_infos: [
      {
        currency: "CNY",
        total_balance: "12.5",
        granted_balance: "2",
        topped_up_balance: "10.5",
      },
    ],
  };
  const fetcher = vi.fn(
    async () => new Response(JSON.stringify(payload)),
  ) as typeof fetch;
  const result = await fetchDeepSeekUsage("private-key", fetcher);
  expect(result).toMatchObject({
    status: "available",
    balances: [{ currency: "CNY", totalBalance: 12.5 }],
  });
  expect(JSON.stringify(result)).not.toContain("private-key");
  const unavailableBalance = await fetchDeepSeekUsage(
    "private-key",
    vi.fn(
      async () =>
        new Response(
          JSON.stringify({ is_available: false, balance_infos: [] }),
        ),
    ) as typeof fetch,
  );
  expect(unavailableBalance).toMatchObject({
    status: "available",
    balanceAvailable: false,
    balances: [],
  });
  expect(
    parseDeepSeekBalancePayload({
      ...payload,
      balance_infos: [...payload.balance_infos, ...payload.balance_infos],
    }),
  ).toBeNull();
});

it("stores dedicated secrets in a private file and rejects symlink reads", async () => {
  const { mkdtemp, lstat, readFile, rm, symlink, chmod } = await import(
    "node:fs/promises"
  );
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { createUsageCredentialStore } = await import(
    "../../../../apps/server/src/agent/accounts/usage-providers/credential-store.js"
  );
  const dir = await mkdtemp(join(tmpdir(), "zora-secrets-"));
  try {
    const store = createUsageCredentialStore(dir);
    await store.set("deepseek", "secret");
    const path = join(dir, "usage-provider-secrets.json");
    expect((await lstat(path)).mode & 0o777).toBe(0o600);
    expect(await store.get("deepseek")).toBe("secret");
    await chmod(path, 0o644);
    await expect(store.get("deepseek")).rejects.toThrow();
    await chmod(path, 0o600);
    await store.set("deepseek", null);
    expect(await readFile(path, "utf8")).not.toContain("secret");
    await rm(path);
    await symlink(join(dir, "elsewhere"), path);
    await expect(store.get("deepseek")).rejects.toThrow();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it("maps OpenCode Go windows and never returns its API key", async () => {
  const { fetchOpenCodeGoUsage } = await import(
    "../../../../apps/server/src/agent/accounts/usage-providers/opencode-go.js"
  );
  const fetcher = vi.fn(
    async () =>
      new Response(
        JSON.stringify({
          usage: {
            rolling: { percent: 27, resetsAt: "2026-12-23T00:00:00Z" },
            weekly: { percent: 120 },
          },
        }),
      ),
  ) as typeof fetch;
  const result = await fetchOpenCodeGoUsage("another-secret", fetcher);
  expect(result).toMatchObject({
    status: "available",
    windows: { session: { usedPercent: 27 }, weekly: { usedPercent: 100 } },
  });
  expect(JSON.stringify(result)).not.toContain("another-secret");
});

it("maps Claude OAuth windows and degrades without OAuth access", async () => {
  const { fetchClaudeOAuthUsage } = await import(
    "../../../../apps/server/src/agent/accounts/usage-providers/claude-oauth.js"
  );
  const fetcher = vi.fn(
    async () =>
      new Response(
        JSON.stringify({
          five_hour: { utilization: 25, resets_at: "2026-12-23T00:00:00Z" },
          seven_day: { utilization: 70 },
        }),
      ),
  ) as typeof fetch;
  const result = await fetchClaudeOAuthUsage("oauth-secret", fetcher);
  expect(result).toMatchObject({
    status: "available",
    session: { usedPercent: 25 },
    weekly: { usedPercent: 70 },
  });
  expect(JSON.stringify(result)).not.toContain("oauth-secret");
  expect(await fetchClaudeOAuthUsage(null, fetcher)).toEqual({
    status: "unavailable",
  });
  const denied = vi.fn(
    async () => new Response(null, { status: 403 }),
  ) as typeof fetch;
  expect(await fetchClaudeOAuthUsage("oauth-secret", denied)).toEqual({
    status: "unavailable",
  });
});

it("maps ZCode plan windows with either supported region", async () => {
  const { fetchZcodeUsage } = await import(
    "../../../../apps/server/src/agent/accounts/usage-providers/zcode.js"
  );
  const fetcher = vi.fn(
    async () =>
      new Response(
        JSON.stringify({
          data: {
            limits: [
              {
                type: "TOKENS_LIMIT",
                unit: 3,
                number: 5,
                usage: 200,
                currentValue: 40,
              },
            ],
          },
        }),
      ),
  ) as typeof fetch;
  const result = await fetchZcodeUsage("zcode-secret", "zai", fetcher);
  expect(result).toMatchObject({
    status: "available",
    windows: { session: { usedPercent: 20 } },
  });
  expect(String(vi.mocked(fetcher).mock.calls[0]?.[0])).toBe(
    "https://api.z.ai/api/monitor/usage/quota/limit",
  );
  expect(JSON.stringify(result)).not.toContain("zcode-secret");
});

it("maps Codex backend windows and does not return bearer credentials", async () => {
  const { fetchCodexBackendUsage } = await import(
    "../../../../apps/server/src/agent/accounts/usage-providers/codex-backend.js"
  );
  const fetcher = vi.fn(
    async () =>
      new Response(
        JSON.stringify({
          plan_type: "plus",
          rate_limit: {
            primary_window: {
              used_percent: 42,
              limit_window_seconds: 18000,
              reset_at: 1800000000,
            },
          },
        }),
      ),
  ) as typeof fetch;
  const result = await fetchCodexBackendUsage(
    "codex-secret",
    "account",
    fetcher,
  );
  expect(result).toMatchObject({
    status: "available",
    primary: {
      usedPercent: 42,
      windowDurationMins: 300,
      resetsAt: 1800000000000,
    },
  });
  expect(JSON.stringify(result)).not.toContain("codex-secret");
});

it("merges Grok weekly and monthly billing without exposing its token", async () => {
  const { fetchGrokUsage } = await import(
    "../../../../apps/server/src/agent/accounts/usage-providers/grok.js"
  );
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(
      new Response(JSON.stringify({ config: { creditUsagePercent: 20 } })),
    )
    .mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          config: { monthlyLimit: { val: "100" }, used: { val: "30" } },
        }),
      ),
    );
  const result = await fetchGrokUsage(
    "grok-secret",
    "user",
    fetcher as typeof fetch,
  );
  expect(result).toMatchObject({
    status: "available",
    windows: { weekly: { usedPercent: 20 }, monthly: { usedPercent: 30 } },
  });
  expect(JSON.stringify(result)).not.toContain("grok-secret");
});

it("preserves Grok usage when the optional billing view fails", async () => {
  const { fetchGrokUsage } = await import(
    "../../../../apps/server/src/agent/accounts/usage-providers/grok.js"
  );
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(
      new Response(JSON.stringify({ config: { creditUsagePercent: 20 } })),
    )
    .mockRejectedValueOnce(new Error("offline"));
  expect(
    await fetchGrokUsage("fixture", undefined, fetcher as typeof fetch),
  ).toMatchObject({
    status: "available",
    windows: { weekly: { usedPercent: 20 } },
  });
});

it("uses the read-only Antigravity command and parses quota buckets", async () => {
  const { fetchAntigravityUsage } = await import(
    "../../../../apps/server/src/agent/accounts/usage-providers/antigravity.js"
  );
  const run = vi
    .fn()
    .mockResolvedValueOnce("agy 1.6.1")
    .mockResolvedValueOnce(
      JSON.stringify({
        status: "SUCCESS",
        command: {
          name: "usage",
          data: {
            groups: [
              {
                name: "Gemini",
                buckets: [
                  { id: "gemini-5h", window: "5h", remaining_fraction: 0.75 },
                ],
              },
            ],
          },
        },
      }),
    );
  const result = await fetchAntigravityUsage(run);
  expect(run).toHaveBeenNthCalledWith(2, ["usage", "--output-format", "json"]);
  expect(result).toMatchObject({
    status: "available",
    buckets: [{ id: "gemini-5h", usedPercent: 25, windowDurationMins: 300 }],
  });
});

it("passes Antigravity multi-pool buckets in Unix seconds through account status while preserving primary/secondary", async () => {
  const { createAccountStatusReader } = await import(
    "../../../../apps/server/src/agent/accounts/account-status.js"
  );
  const resetMs = Date.parse("2026-12-24T05:00:00.000Z");
  const reader = createAccountStatusReader({
    dataRoot: "/tmp",
    antigravityUsage: async () => ({
      status: "available",
      buckets: [
        {
          id: "gemini-5h",
          group: "Gemini",
          usedPercent: 1,
          windowDurationMins: 300,
          resetsAt: resetMs,
        },
        {
          id: "gemini-weekly",
          group: "Gemini",
          usedPercent: 39,
          windowDurationMins: 10080,
          resetsAt: resetMs,
        },
        {
          id: "3p-5h",
          group: "Claude and GPT models",
          usedPercent: 0,
          windowDurationMins: 300,
          resetsAt: null,
        },
      ],
    }),
  });
  const status = await reader.read(
    "antigravity",
    {
      id: "system",
      kind: "system",
      paused: false,
      createdAt: "1970-01-01T00:00:00.000Z",
    },
    true,
  );
  expect(status.loggedIn).toBe(true);
  expect(status.rateLimits?.primary).toMatchObject({
    usedPercent: 1,
    windowDurationMins: 300,
    resetsAt: Math.floor(resetMs / 1000),
  });
  expect(status.rateLimits?.secondary).toMatchObject({
    usedPercent: 39,
    windowDurationMins: 10080,
    resetsAt: Math.floor(resetMs / 1000),
  });
  expect(status.rateLimits?.buckets).toEqual([
    {
      id: "gemini-5h",
      group: "Gemini",
      usedPercent: 1,
      windowDurationMins: 300,
      resetsAt: Math.floor(resetMs / 1000),
    },
    {
      id: "gemini-weekly",
      group: "Gemini",
      usedPercent: 39,
      windowDurationMins: 10080,
      resetsAt: Math.floor(resetMs / 1000),
    },
    {
      id: "3p-5h",
      group: "Claude and GPT models",
      usedPercent: 0,
      windowDurationMins: 300,
      resetsAt: null,
    },
  ]);
});

it("does not invoke the legacy Antigravity prompt command", async () => {
  const { fetchAntigravityUsage } = await import(
    "../../../../apps/server/src/agent/accounts/usage-providers/antigravity.js"
  );
  const run = vi.fn(async () => "agy 1.5.21");
  expect(await fetchAntigravityUsage(run)).toEqual({ status: "unavailable" });
  expect(run).toHaveBeenCalledTimes(1);
  expect(run).toHaveBeenCalledWith(["--version"]);
});

it("maps Copilot quota and handles exhausted unlimited budgets", async () => {
  const { fetchCopilotUsage } = await import(
    "../../../../apps/server/src/agent/accounts/usage-providers/copilot.js"
  );
  const run = vi.fn(async () =>
    JSON.stringify({
      login: "alice",
      quota_snapshots: {
        premium_interactions: { unlimited: true, has_quota: false },
        chat: { entitlement: 100, remaining: 70 },
      },
    }),
  );
  expect(
    await fetchCopilotUsage(run, async () => ({
      login: "alice",
      host: "github.com",
      response: null,
      retrievedAt: null,
    })),
  ).toMatchObject({
    status: "available",
    buckets: [
      { name: "premium_interactions", usedPercent: 100 },
      { name: "chat", usedPercent: 30 },
    ],
  });
});

it("uses only a fresh Copilot cache for the configured account", async () => {
  const { mkdtemp, writeFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { readCopilotCache } = await import(
    "../../../../apps/server/src/agent/accounts/usage-providers/copilot-cache.js"
  );
  const { fetchCopilotUsage } = await import(
    "../../../../apps/server/src/agent/accounts/usage-providers/copilot.js"
  );
  const dir = await mkdtemp(join(tmpdir(), "zora-copilot-"));
  try {
    const config = join(dir, "config.json");
    const cache = join(dir, "cache.json");
    const now = Date.parse("2026-12-23T00:00:00Z");
    await writeFile(
      config,
      '{ // fixture\n "lastLoggedInUser": { "login": "alice", },\n}',
    );
    await writeFile(
      cache,
      JSON.stringify({
        copilotUserCache: {
          a: {
            retrievedAt: new Date(now - 1000).toISOString(),
            response: {
              login: "alice",
              quota_snapshots: { chat: { entitlement: 100, remaining: 60 } },
              secret: "private-fixture",
            },
          },
        },
      }),
    );
    const read = () =>
      readCopilotCache({ configPaths: [config], cachePaths: [cache], now });
    const result = await fetchCopilotUsage(async () => {
      throw new Error("offline");
    }, read);
    expect(result).toMatchObject({
      status: "available",
      buckets: [{ name: "chat", usedPercent: 40 }],
    });
    expect(JSON.stringify(result)).not.toContain("private-fixture");
    const mismatch = await fetchCopilotUsage(
      async () =>
        JSON.stringify({
          login: "bob",
          quota_snapshots: { chat: { entitlement: 100, remaining: 1 } },
        }),
      read,
    );
    expect(mismatch).toMatchObject({
      buckets: [{ name: "chat", usedPercent: 40 }],
    });
    expect(
      (
        await readCopilotCache({
          configPaths: [config],
          cachePaths: [cache],
          now: now + 8 * 86400_000,
        })
      )?.response,
    ).toBeNull();
    await writeFile(
      config,
      JSON.stringify({ lastLoggedInUser: { login: "bob" } }),
    );
    expect((await read())?.response).toBeNull();
    await writeFile(
      config,
      '{ "lastLoggedInUser": { "login": "alice" }, invalid }',
    );
    expect(await read()).toBeNull();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it("fetches MiniMax cookie usage with private headers", async () => {
  const { fetchMiniMaxUsage } = await import(
    "../../../../apps/server/src/agent/accounts/usage-providers/minimax.js"
  );
  const fetcher = vi.fn(
    async () =>
      new Response(
        JSON.stringify({
          base_resp: { status_code: 0 },
          model_remains: [
            {
              model_name: "general",
              current_interval_remaining_percent: "75%",
              start_time: 100,
              end_time: 200,
              current_weekly_remaining_percent: 50,
            },
          ],
        }),
      ),
  ) as typeof fetch;
  const result = await fetchMiniMaxUsage(
    "_token=minimax-secret",
    "overseas",
    fetcher,
  );
  expect(result).toMatchObject({
    status: "available",
    session: { usedPercent: 25 },
    weekly: { usedPercent: 50 },
  });
  expect(JSON.stringify(result)).not.toContain("minimax-secret");
});

it("reads Cursor current-period usage using its scoped session cookie", async () => {
  const { fetchCursorUsage } = await import(
    "../../../../apps/server/src/agent/accounts/usage-providers/cursor.js"
  );
  const fetcher = vi.fn(
    async () =>
      new Response(
        JSON.stringify({
          billingCycleStart: "2026-12-01T00:00:00Z",
          billingCycleEnd: "2027-01-01T00:00:00Z",
          planUsage: { totalPercentUsed: 35 },
        }),
      ),
  ) as typeof fetch;
  const result = await fetchCursorUsage(
    { subject: "user", token: "cursor-secret" },
    fetcher,
  );
  expect(result).toMatchObject({
    status: "available",
    monthly: { usedPercent: 35 },
  });
  expect(JSON.stringify(result)).not.toContain("cursor-secret");
});

it("reads isolated credentials without accessing Claude Keychain", async () => {
  const { mkdtemp, mkdir, rm, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { readCodexUsageAuth, readClaudeOAuthToken } = await import(
    "../../../../apps/server/src/agent/accounts/usage-providers/auth-readers.js"
  );
  const home = await mkdtemp(join(tmpdir(), "zora-auth-read-"));
  try {
    const codex = join(home, "codex");
    const claude = join(home, "claude");
    await mkdir(codex);
    await mkdir(claude);
    await writeFile(
      join(codex, "auth.json"),
      JSON.stringify({
        tokens: { access_token: "codex-test", account_id: "acct" },
      }),
    );
    await writeFile(
      join(claude, ".credentials.json"),
      JSON.stringify({ claudeAiOauth: { accessToken: "claude-test" } }),
    );
    expect(await readCodexUsageAuth(codex)).toEqual({
      loggedIn: true,
      token: "codex-test",
      accountId: "acct",
    });
    expect(await readClaudeOAuthToken(claude, home)).toBe("claude-test");
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

it("honors provider Retry-After even on explicit refresh and isolates credentials", async () => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { createRuntimeAgentRunnerConfigStore } = await import(
    "../../../../apps/server/src/config/runtime-agent-runner-config.js"
  );
  const { createUsageCredentialStore } = await import(
    "../../../../apps/server/src/agent/accounts/usage-providers/credential-store.js"
  );
  const { createUsageRegistry } = await import(
    "../../../../apps/server/src/agent/accounts/usage-providers/registry.js"
  );
  const dir = await mkdtemp(join(tmpdir(), "zora-usage-cache-"));
  try {
    let now = 100000;
    const store = createRuntimeAgentRunnerConfigStore(dir);
    const secrets = createUsageCredentialStore(dir);
    await secrets.set("deepseek", "private-fixture");
    await store.setUsageProviderConfig("deepseek", {
      enabled: true,
      connectionMode: "dedicated-key",
    });
    const fetcher = vi.fn(
      async () =>
        new Response(null, { status: 429, headers: { "retry-after": "60" } }),
    ) as typeof fetch;
    const registry = createUsageRegistry({
      store,
      secrets,
      fetcher,
      now: () => now,
    });
    const first = await registry.get("deepseek", true);
    await registry.get("deepseek", true);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(first)).not.toContain("private-fixture");
    now += 60001;
    await registry.get("deepseek", true);
    expect(fetcher).toHaveBeenCalledTimes(2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it("uses Claude spend limits when subscription windows are absent", async () => {
  const { fetchClaudeOAuthUsage } = await import(
    "../../../../apps/server/src/agent/accounts/usage-providers/claude-oauth.js"
  );
  const fetcher = vi.fn(
    async () =>
      new Response(
        JSON.stringify({
          spend: { used: { amount_minor: 250 }, limit: { amount_minor: 1000 } },
        }),
      ),
  ) as typeof fetch;
  expect(await fetchClaudeOAuthUsage("fixture", fetcher)).toMatchObject({
    status: "available",
    session: { usedPercent: 25, windowDurationMins: 43200 },
  });
});

it("uses only explicit Cursor and Grok secrets and never returns them", async () => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { createRuntimeAgentRunnerConfigStore } = await import(
    "../../../../apps/server/src/config/runtime-agent-runner-config.js"
  );
  const { createUsageCredentialStore } = await import(
    "../../../../apps/server/src/agent/accounts/usage-providers/credential-store.js"
  );
  const { createUsageRegistry } = await import(
    "../../../../apps/server/src/agent/accounts/usage-providers/registry.js"
  );
  const dir = await mkdtemp(join(tmpdir(), "zora-explicit-usage-"));
  try {
    const store = createRuntimeAgentRunnerConfigStore(dir);
    const secrets = createUsageCredentialStore(dir);
    const fetcher = vi.fn(
      async (url: string | URL | Request) =>
        new Response(
          JSON.stringify(
            String(url).includes("cursor.com")
              ? { planUsage: { totalPercentUsed: 42 } }
              : { config: { creditUsagePercent: 15 } },
          ),
        ),
    ) as typeof fetch;
    const registry = createUsageRegistry({ store, secrets, fetcher });
    expect(await registry.get("cursor", true)).toMatchObject({
      category: "more",
      status: "not-configured",
    });
    expect(await registry.get("grok", true)).toMatchObject({
      category: "more",
      status: "not-configured",
    });
    expect(fetcher).not.toHaveBeenCalled();
    const cursor = `a.${Buffer.from(JSON.stringify({ sub: "fixture", exp: 4102444800 })).toString("base64url")}.cursor-secret`;
    for (const id of ["cursor", "grok"] as const) {
      await store.setUsageProviderConfig(id, {
        enabled: true,
        connectionMode: "dedicated-key",
      });
      await secrets.set(id, id === "cursor" ? cursor : "grok-secret");
      registry.invalidate(id);
      const result = await registry.get(id, true);
      expect(result.status).toBe("available");
      expect(JSON.stringify(result)).not.toContain("secret");
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it("classifies reversed Codex windows and falls back to spend and credits", async () => {
  const { fetchCodexBackendUsage } = await import(
    "../../../../apps/server/src/agent/accounts/usage-providers/codex-backend.js"
  );
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          plan_type: "pro",
          rate_limit: {
            primary_window: { used_percent: 70, limit_window_seconds: 604800 },
            secondary_window: { used_percent: 20, limit_window_seconds: 18000 },
          },
          credits: { has_credits: true, balance: "12.5" },
        }),
      ),
    )
    .mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          plan_type: "team",
          spend_control: {
            individual_limit: { remaining_percent: 30, reset_at: 1800000000 },
          },
        }),
      ),
    );
  const reversed = await fetchCodexBackendUsage(
    "fixture-secret",
    undefined,
    fetcher as typeof fetch,
  );
  expect(reversed).toMatchObject({
    status: "available",
    primary: { usedPercent: 20 },
    secondary: { usedPercent: 70 },
    credits: { balance: 12.5, unlimited: false },
  });
  const spend = await fetchCodexBackendUsage(
    "fixture-secret",
    undefined,
    fetcher as typeof fetch,
  );
  expect(spend).toMatchObject({
    status: "available",
    primary: { usedPercent: 70, windowDurationMins: 43200 },
  });
  expect(JSON.stringify([reversed, spend])).not.toContain("fixture-secret");
});

it("does not infer Grok zero usage from missing percentages and distinguishes outages", async () => {
  const { fetchGrokUsage } = await import(
    "../../../../apps/server/src/agent/accounts/usage-providers/grok.js"
  );
  const missing = vi.fn(
    async () =>
      new Response(
        JSON.stringify({
          config: { subscriptionTier: "free", onDemandUsed: { val: "3" } },
        }),
      ),
  ) as typeof fetch;
  expect(await fetchGrokUsage("fixture-secret", undefined, missing)).toEqual({
    status: "unavailable",
  });
  const outage = vi.fn(async () => {
    throw new Error("fixture-secret");
  }) as typeof fetch;
  const result = await fetchGrokUsage("fixture-secret", undefined, outage);
  expect(result).toEqual({ status: "error" });
  expect(JSON.stringify(result)).not.toContain("fixture-secret");
});

it("selects a configured MiniMax model and rejects ambiguous models", async () => {
  const { parseMiniMaxUsage } = await import(
    "../../../../apps/server/src/agent/accounts/usage-providers/minimax.js"
  );
  const item = (name: string, remaining: number) => ({
    model_name: name,
    current_interval_remaining_percent: remaining,
    start_time: 100,
    end_time: 200,
  });
  const payload = { model_remains: [item("general", 80), item("other", 35)] };
  expect(parseMiniMaxUsage(payload, ["other"])?.session.usedPercent).toBe(65);
  expect(parseMiniMaxUsage(payload, ["missing"])).toBeNull();
});

it("reads explicitly configured OpenCode console usage without forwarding unrelated cookies", async () => {
  const { fetchOpenCodeConsoleUsage } = await import(
    "../../../../apps/server/src/agent/accounts/usage-providers/opencode-go-console.js"
  );
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          access: {
            meters: {
              fiveHour: { usedMicroCents: "25", limitMicroCents: "100" },
              week: { usedMicroCents: "80", limitMicroCents: "100" },
            },
          },
        }),
      ),
    )
    .mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          billingMode: "prepaid",
          mode: "pay-as-you-go",
          balanceMicroCents: "250000000",
        }),
      ),
    ) as typeof fetch;
  const secret = "__Host-console_session=fixture-secret; unrelated=never-send";
  const result = await fetchOpenCodeConsoleUsage(secret, "org_123", fetcher);
  expect(result).toMatchObject({
    status: "available",
    windows: { session: { usedPercent: 25 }, weekly: { usedPercent: 80 } },
    balance: 2.5,
  });
  const headers = vi.mocked(fetcher).mock.calls[0]?.[1]?.headers as Record<
    string,
    string
  >;
  expect(headers.Cookie).toBe("__Host-console_session=fixture-secret");
  expect(JSON.stringify(result)).not.toContain("fixture-secret");
  expect(await fetchOpenCodeConsoleUsage(secret, "invalid", fetcher)).toEqual({
    status: "unavailable",
  });
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it("discovers an OpenCode workspace only from explicit session cookies", async () => {
  const { fetchOpenCodeConsoleUsage } = await import(
    "../../../../apps/server/src/agent/accounts/usage-providers/opencode-go-console.js"
  );
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(new Response('[{"id":"org_1"},{"id":"org_2"}]'))
    .mockResolvedValueOnce(new Response(null, { status: 403 }))
    .mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          access: {
            meters: {
              fiveHour: { usedMicroCents: 1, limitMicroCents: 4 },
              week: { usedMicroCents: 1, limitMicroCents: 2 },
            },
          },
        }),
      ),
    )
    .mockResolvedValueOnce(new Response(null, { status: 503 }));
  const result = await fetchOpenCodeConsoleUsage(
    "auth=fixture-secret; __Host-console_session=fixture-session",
    "",
    fetcher as typeof fetch,
  );
  expect(result).toMatchObject({
    status: "available",
    windows: { session: { usedPercent: 25 }, weekly: { usedPercent: 50 } },
  });
  expect(JSON.stringify(result)).not.toContain("fixture-secret");
  expect(fetcher).toHaveBeenCalledTimes(4);
});

it("returns OpenCode prepaid balance when no Go entitlement is present", async () => {
  const { fetchOpenCodeConsoleUsage } = await import(
    "../../../../apps/server/src/agent/accounts/usage-providers/opencode-go-console.js"
  );
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(new Response(JSON.stringify({ access: null })))
    .mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          billingMode: "prepaid",
          mode: "pay-as-you-go",
          balanceMicroCents: "400000000",
        }),
      ),
    );
  const result = await fetchOpenCodeConsoleUsage(
    "__Host-console_session=fixture-secret",
    "org_123",
    fetcher as typeof fetch,
  );
  expect(result).toEqual({ status: "available", balance: 4 });
  expect(JSON.stringify(result)).not.toContain("fixture-secret");
});
