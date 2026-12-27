import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { wrapExternalEventsWithMcpBridge } from "../../../apps/server/src/agent/runtime/mcp-bridge-stream.js";
import { BotStorageService } from "../../../apps/server/src/features/bot/bot-storage-service.js";
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(
    dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});
it("refreshes external engine instructions on every run", async () => {
  const dir = await mkdtemp(join(tmpdir(), "zora-external-bot-"));
  dirs.push(dir);
  const storage = new BotStorageService(dir);
  const prompts: string[] = [];
  const options = {
    env: {
      dataRoot: dir,
      authMode: "local",
      localStorageRoot: join(dir, "storage"),
      agentBackendMode: "state",
      providerConnections: [],
      port: 1,
    },
    botService: storage,
    createUserClient: () => ({}),
    mcpRunBridge: {
      registerRun: () => "token",
      revoke: () => {},
      touch: () => {},
    },
  } as never;
  const run = {
    runId: "run",
    prompt: "",
    sessionId: "session",
    conversationId: "conversation",
    controller: new AbortController(),
    consumed: false,
    expiresAt: 0,
    retainedForSocket: false,
    status: "running",
  } as never;
  async function execute() {
    for await (const _event of wrapExternalEventsWithMcpBridge({
      options,
      run,
      now: () => new Date().toISOString(),
      context: {} as never,
      attachments: { files: [] } as never,
      state: { toolSideEffectObserved: false } as never,
      runWithSwitch: async function* (context) {
        prompts.push(context.canvasMcp?.systemPrompt ?? "");
        yield* [];
      },
    })) {
      /* no events */
    }
  }
  await storage.addMemory({
    scope: "global",
    category: "fact",
    source: "manual",
    content: "第一版偏好",
  });
  await execute();
  await storage.addMemory({
    scope: "global",
    category: "fact",
    source: "manual",
    content: "新偏好",
  });
  await execute();
  expect(prompts[0]).not.toContain("新偏好");
  expect(prompts[1]).toContain("新偏好");
});
