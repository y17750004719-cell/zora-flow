import type { StreamEvent } from "@zora/shared";
import { expect, it } from "vitest";
import type { ExternalAgentRunContext } from "../../../../apps/server/src/agent/runners/types.js";

it("switches Claude ACP accounts with isolated homes and handoff", async () => {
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
  await store.updateAgentConfig("claude-acp", { enabled: true });
  await store.updateAgentConfig("claude", {});
  const account = await store.addManagedAccount("claude", { label: "备用" });
  await createManagedAccountDirectory(root, "claude", account.id);
  const statuses = createAccountStatusReader({
    dataRoot: root,
    fingerprint: async () => "fixture",
    claudeStatus: async () => ({ loggedIn: true, authMode: "apiKey" }),
    claudeUsage: async () => ({ status: "unavailable" }),
  });
  const seen: string[] = [];
  const handoffs: { summary: string; externalSessionId: string | undefined }[] =
    [];
  const sideEffect = false;
  const failAll = false;
  const runner = {
    id: "claude-acp",
    displayName: "mock",
    description: "",
    validateConfig: vi.fn(),
    probe: vi.fn(),
    readRateLimits: vi.fn(),
    testConnection: vi.fn(),
    dispose: vi.fn(),
    async *run(context: ExternalAgentRunContext): AsyncGenerator<StreamEvent> {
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
    createDynamicRunner: (id) => (id === "claude-acp" ? runner : undefined),
    accountStatuses: statuses,
  });
  try {
    await store.setAutoSwitchAccounts(true);
    const input = {
      agentEngine: "claude-acp",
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
  } finally {
    service.dispose();
    await service.closeRunners();
    await rm(root, { recursive: true, force: true });
  }
});
