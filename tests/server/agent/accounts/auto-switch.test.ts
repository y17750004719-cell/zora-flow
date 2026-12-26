import { expect, it } from "vitest";
import { nextAvailableAccount } from "../../../../apps/server/src/agent/accounts/auto-switch.js";
import type { ExternalAgentRunner } from "../../../../apps/server/src/agent/runners/types.js";

it("selects the next authenticated, unpaused account outside cooldown", () => {
  const createdAt = "2026-01-01T00:00:00.000Z";
  const accounts = [
    { id: "system", kind: "system" as const, paused: true, createdAt },
    { id: "a", kind: "managed" as const, paused: true, createdAt },
    { id: "b", kind: "managed" as const, paused: false, createdAt },
    { id: "c", kind: "managed" as const, paused: false, createdAt },
  ];
  const availability = {
    system: { loggedIn: true },
    a: { loggedIn: true },
    b: { loggedIn: true, coolingUntil: 20 },
    c: { loggedIn: true },
  };
  expect(nextAvailableAccount(accounts, "system", availability, 10)?.id).toBe(
    "c",
  );
  expect(nextAvailableAccount(accounts, "c", availability, 10)).toBeUndefined();
  expect(
    nextAvailableAccount(
      accounts,
      "system",
      {
        b: { loggedIn: true, spentUntil: null },
        c: { loggedIn: true, spentUntil: 30 },
      },
      10,
    ),
  ).toBeUndefined();
  expect(
    nextAvailableAccount(
      accounts,
      "system",
      { b: { loggedIn: true, spentUntil: 9 }, c: { loggedIn: true } },
      10,
    )?.id,
  ).toBe("b");
});

it("switches on rate limit without tool effects and offers manual fallback when disabled", async () => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { vi } = await import("vitest");
  const { createAgentRunService } = await import(
    "../../../../apps/server/src/agent/runtime.js"
  );
  const { createRuntimeAgentRunnerConfigStore } = await import(
    "../../../../apps/server/src/config/runtime-agent-runner-config.js"
  );
  const { loadServerEnv } = await import(
    "../../../../apps/server/src/config/env.js"
  );
  const { createManagedAccountDirectory } = await import(
    "../../../../apps/server/src/agent/accounts/account-dirs.js"
  );
  const { createAccountStatusReader } = await import(
    "../../../../apps/server/src/agent/accounts/account-status.js"
  );
  const root = await mkdtemp(join(tmpdir(), "zora-auto-switch-"));
  const store = createRuntimeAgentRunnerConfigStore(root);
  await store.updateRunnerConfig("codex", { enabled: true });
  const account = await store.addManagedAccount("codex", { label: "备用" });
  await createManagedAccountDirectory(root, "codex", account.id);
  const statuses = createAccountStatusReader({
    dataRoot: root,
    fingerprint: async () => "fixture",
    codexAuth: async () => ({ loggedIn: true, token: "fixture" }),
    codexUsage: async () => ({ status: "unavailable" }),
  });
  const seen: string[] = [];
  const handoffs: { summary: string; externalSessionId: string | undefined }[] =
    [];
  let sideEffect = false;
  let failAll = false;
  const runner: ExternalAgentRunner = {
    id: "codex",
    displayName: "mock",
    description: "",
    validateConfig: vi.fn(),
    probe: vi.fn(),
    readRateLimits: vi.fn(),
    testConnection: vi.fn(),
    dispose: vi.fn(),
    async *run(context) {
      const id = context.request.agentAccountId ?? "system";
      seen.push(id);
      handoffs.push({
        summary: context.handoffSummary,
        externalSessionId: context.externalSessionId,
      });
      yield {
        type: "run.started",
        runId: context.runId,
        timestamp: "2026-01-01T00:00:00Z",
        sessionId: context.request.sessionId,
        conversationId: context.request.conversationId,
      };
      if (sideEffect)
        yield {
          type: "tool.started",
          runId: context.runId,
          timestamp: "2026-01-01T00:00:00Z",
          toolCallId: "call",
          toolName: "edit_canvas",
        };
      if (id === "system" && !sideEffect && !failAll)
        yield {
          type: "message.delta",
          runId: context.runId,
          messageId: "fixture",
          timestamp: "2026-01-01T00:00:00Z",
          delta: "partial <fixture>",
        };
      if (id === "system" || failAll)
        yield {
          type: "run.failed",
          runId: context.runId,
          timestamp: "2026-01-01T00:00:00Z",
          error: { code: "agent_runner_rate_limited", message: "quota" },
        };
      else
        yield {
          type: "run.completed",
          runId: context.runId,
          timestamp: "2026-01-01T00:00:00Z",
        };
    },
  };
  const service = createAgentRunService({
    env: loadServerEnv({ dataRoot: root }, {}),
    runnerConfigStore: store,
    externalRunners: [runner],
    accountStatuses: statuses,
  });
  try {
    await store.setAutoSwitchAccounts(true);
    const input = {
      agentEngine: "codex",
      agentAccountId: "system",
      sessionId: "session",
      conversationId: "conversation",
      prompt: "test",
    };
    const first = service.createRun(input);
    const events = [];
    for await (const event of service.streamRun(first.runId))
      events.push(event);
    expect(seen).toEqual(["system", account.id]);
    expect(events.map((event) => event.type)).toEqual([
      "run.started",
      "message.delta",
      "account.switched",
      "run.completed",
    ]);
    expect(handoffs[1]?.summary).toContain("<conversation_handoff_context>");
    expect(handoffs[1]?.summary).toContain("partial &lt;fixture&gt;");
    expect(handoffs[1]?.externalSessionId).toBeUndefined();
    const concurrent = [service.createRun(input), service.createRun(input)];
    const collected = await Promise.all(
      concurrent.map(async (run) => {
        const output = [];
        for await (const event of service.streamRun(run.runId))
          output.push(event);
        return output;
      }),
    );
    for (let index = 0; index < concurrent.length; index++) {
      const output = collected[index] ?? [];
      expect(
        output.filter((event) => event.type === "account.switched"),
      ).toHaveLength(1);
      expect(output.at(-1)).toMatchObject({
        type: "run.completed",
        runId: concurrent[index]?.runId,
      });
      expect(
        output.every((event) => event.runId === concurrent[index]?.runId),
      ).toBe(true);
    }
    await store.setAutoSwitchAccounts(false);
    const second = service.createRun(input);
    const fallback = [];
    for await (const event of service.streamRun(second.runId))
      fallback.push(event);
    expect(fallback.at(-1)).toMatchObject({
      type: "run.failed",
      error: { details: { fallbackAccountId: account.id } },
    });
    await store.setAutoSwitchAccounts(true);
    sideEffect = true;
    seen.length = 0;
    const third = service.createRun(input);
    const unsafe = [];
    for await (const event of service.streamRun(third.runId))
      unsafe.push(event);
    expect(seen).toEqual(["system"]);
    expect(unsafe.at(-1)?.type).toBe("run.failed");
    sideEffect = false;
    failAll = true;
    seen.length = 0;
    const exhaustedRun = service.createRun(input);
    const exhausted = [];
    for await (const event of service.streamRun(exhaustedRun.runId))
      exhausted.push(event);
    expect(seen).toEqual(["system", account.id]);
    expect(exhausted.at(-1)).toMatchObject({
      type: "run.failed",
      error: { code: "agent_runner_rate_limited" },
    });
    expect(exhausted.at(-1)).not.toHaveProperty(
      "error.details.fallbackAccountId",
    );
    for (let i = 0; i < 3; i++) {
      const extra = await store.addManagedAccount("codex");
      await createManagedAccountDirectory(root, "codex", extra.id);
    }
    failAll = true;
    seen.length = 0;
    const fourth = service.createRun(input);
    const limited = [];
    for await (const event of service.streamRun(fourth.runId))
      limited.push(event);
    expect(seen).toHaveLength(4);
    expect(
      limited.filter((event) => event.type === "account.switched"),
    ).toHaveLength(3);
    expect(limited.at(-1)?.type).toBe("run.failed");
  } finally {
    service.dispose();
    await service.closeRunners();
    await rm(root, { recursive: true, force: true });
  }
});
