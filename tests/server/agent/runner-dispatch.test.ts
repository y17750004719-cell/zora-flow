import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { InMemoryStore, MemorySaver } from "@langchain/langgraph-checkpoint";
import { expect, it, vi } from "vitest";
import { createManagedAccountDirectory } from "../../../apps/server/src/agent/accounts/account-dirs.js";
import type { ZoraAgent } from "../../../apps/server/src/agent/deep-agent.js";
import type { ExternalAgentRunner } from "../../../apps/server/src/agent/runners/types.js";
import { createAgentRunService } from "../../../apps/server/src/agent/runtime.js";
import { loadServerEnv } from "../../../apps/server/src/config/env.js";
import { createRuntimeAgentRunnerConfigStore } from "../../../apps/server/src/config/runtime-agent-runner-config.js";
import type { SessionThreadBinding } from "../../../apps/server/src/features/chat/thread-service.js";

it("dispatches an enabled runner, stores its session, cancels and hands back to builtin", async () => {
  const root = await mkdtemp(join(tmpdir(), "zora-runner-dispatch-"));
  const timestamp = "2026-12-22T00:00:00Z";
  const input = {
    conversationId: "canvas-1",
    sessionId: "session-1",
    prompt: "Continue",
    canvasId: "canvas-1",
  };
  const auth = { accessToken: "local", userId: "user-1", threadId: "thread-1" };
  const runnerConfigStore = createRuntimeAgentRunnerConfigStore(root);
  const seenContexts: {
    accountId?: string;
    externalSessionId?: string;
    managedAccountHome?: string;
  }[] = [];
  let binding: SessionThreadBinding = {
    sessionId: input.sessionId,
    canvasId: input.canvasId,
    threadId: auth.threadId,
  };
  const external: ExternalAgentRunner = {
    id: "codex",
    displayName: "Codex",
    description: "",
    validateConfig: vi.fn(),
    probe: vi.fn(),
    readRateLimits: vi.fn(),
    testConnection: vi.fn(),
    dispose: vi.fn(),
    async *run(context) {
      seenContexts.push({
        ...(context.request.agentAccountId
          ? { accountId: context.request.agentAccountId }
          : {}),
        ...(context.externalSessionId
          ? { externalSessionId: context.externalSessionId }
          : {}),
        ...(context.managedAccountHome
          ? { managedAccountHome: context.managedAccountHome }
          : {}),
      });
      expect(context.request).not.toHaveProperty("accessToken");
      expect(context.reasoningEffort).toBe("default");
      yield {
        type: "run.started",
        runId: context.runId,
        timestamp,
        sessionId: input.sessionId,
        conversationId: input.conversationId,
      };
      if (context.request.prompt === "Wait")
        await delay(60_000, undefined, { signal: context.signal });
      expect(context.handoffSummary).toContain("Prior design");
      context.setSessionBinding({
        externalSessionId: "external-1",
        model: "codex-model",
      });
      yield { type: "run.completed", runId: context.runId, timestamp };
    },
  };
  const streamEvents = vi.fn(async function* (_input: unknown) {});
  const service = createAgentRunService({
    env: loadServerEnv({ dataRoot: root }, {}),
    externalRunners: [external],
    runnerConfigStore,
    agentFactory: () => ({ streamEvents }) as unknown as ZoraAgent,
    agentPersistenceService: {
      getPersistence: async () => ({
        store: new InMemoryStore(),
        checkpointer: new MemorySaver(),
      }),
    } as never,
    threadService: {
      createThreadId: () => auth.threadId,
      resolveOwnedSessionThread: async () => binding,
    },
    chatService: {
      listMessagePage: async () => ({
        messages: [
          {
            id: "message-1",
            role: "assistant",
            content: "Prior design",
            createdAt: timestamp,
          },
          ...(binding.externalSessionId
            ? [
                {
                  id: "message-2",
                  role: "assistant" as const,
                  content: "External revision",
                  createdAt: timestamp,
                },
              ]
            : []),
        ],
      }),
      updateSessionAgentBinding: async (_user, _sessionId, patch) => {
        binding = {
          sessionId: input.sessionId,
          canvasId: input.canvasId,
          threadId: auth.threadId,
          ...(patch.agentEngine ? { agentEngine: patch.agentEngine } : {}),
          ...(patch.agentAccountId
            ? { agentAccountId: patch.agentAccountId }
            : {}),
          ...(patch.externalSessionId
            ? { externalSessionId: patch.externalSessionId }
            : {}),
          ...(patch.builtinHandoffAfter
            ? { builtinHandoffAfter: patch.builtinHandoffAfter }
            : {}),
          ...(patch.agentModel ? { agentModel: patch.agentModel } : {}),
        };
      },
    },
  });
  try {
    expect(service.resolveEngine()).toBe("builtin");
    expect(() =>
      service.createRun({ ...input, agentEngine: "codex" }, auth),
    ).toThrow("disabled");
    const first = service.createRun(input, auth);
    for await (const _event of service.streamRun(first.runId)) {
    }
    expect(streamEvents).toHaveBeenCalledOnce();
    await runnerConfigStore.updateRunnerConfig("codex", { enabled: true });
    await runnerConfigStore.updateDefaults({
      defaultEngine: "codex",
      defaultReasoningEffort: "high",
    });
    const accepted = service.createRun(input, auth);
    const events = [];
    for await (const event of service.streamRun(accepted.runId))
      events.push(event.type);
    expect(events).toEqual(["run.started", "run.completed"]);
    expect(binding).toMatchObject({
      agentEngine: "codex",
      externalSessionId: "external-1",
      agentModel: "codex-model",
    });
    const managed = await runnerConfigStore.addManagedAccount("codex");
    const managedHome = await createManagedAccountDirectory(
      root,
      "codex",
      managed.id,
    );
    const switched = service.createRun(
      { ...input, agentEngine: "codex", agentAccountId: managed.id },
      auth,
    );
    for await (const _event of service.streamRun(switched.runId)) {
    }
    expect(seenContexts.at(-1)).toEqual({
      accountId: managed.id,
      managedAccountHome: managedHome,
    });
    expect(binding.agentAccountId).toBe(managed.id);
    const waiting = service.createRun({ ...input, prompt: "Wait" }, auth);
    const stream = service.streamRun(waiting.runId);
    expect((await stream.next()).value).toMatchObject({ type: "run.started" });
    service.cancelRun(waiting.runId);
    expect((await stream.next()).value).toMatchObject({ type: "run.canceled" });
    await stream.return(undefined);
    await runnerConfigStore.updateRunnerConfig("codex", { enabled: false });
    const builtin = service.createRun(input, auth);
    for await (const _event of service.streamRun(builtin.runId)) {
    }
    expect(streamEvents).toHaveBeenLastCalledWith(
      {
        messages: [
          expect.objectContaining({
            content: expect.stringContaining("<conversation_handoff_context>"),
          }),
        ],
      },
      expect.anything(),
    );
    expect(streamEvents.mock.lastCall?.[0]).toEqual({
      messages: [
        expect.objectContaining({
          content: expect.stringContaining("External revision"),
        }),
      ],
    });
    expect(streamEvents.mock.lastCall?.[0]).not.toEqual({
      messages: [
        expect.objectContaining({
          content: expect.stringContaining("Prior design"),
        }),
      ],
    });
    expect(binding.agentEngine).toBe("builtin");
    expect(binding.externalSessionId).toBeUndefined();
  } finally {
    service.dispose();
    await service.closeRunners();
    await rm(root, { recursive: true, force: true });
  }
});
