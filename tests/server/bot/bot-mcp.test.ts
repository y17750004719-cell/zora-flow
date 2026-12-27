import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { BotStorageService } from "../../../apps/server/src/features/bot/bot-storage-service.js";
import { createCanvasMcpTools } from "../../../apps/server/src/mcp/canvas-mcp-tools.js";
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(
    dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});
it("lists and calls the four controlled bot tools through Canvas MCP", async () => {
  const dir = await mkdtemp(join(tmpdir(), "zora-bot-mcp-"));
  dirs.push(dir);
  const storage = new BotStorageService(dir);
  const events: Array<{ type: string }> = [];
  const bridge = await createCanvasMcpTools(
    {
      env: {
        dataRoot: dir,
        authMode: "local",
        localStorageRoot: join(dir, "storage"),
        agentBackendMode: "state",
        providerConnections: [],
        port: 1,
      } as never,
      botService: storage,
      createUserClient: (() => ({})) as never,
    },
    {
      runId: "run",
      prompt: "",
      sessionId: "session",
      conversationId: "conversation",
      controller: new AbortController(),
      consumed: false,
      expiresAt: 0,
      retainedForSocket: false,
      status: "running",
    },
    [],
    (event) => events.push(event),
    () => new Date().toISOString(),
  );
  try {
    for (const name of [
      "remember_fact",
      "forget_fact",
      "read_memory_topic",
      "update_soul",
    ])
      expect(bridge.list.map((item) => item.name)).toContain(name);
    expect(bridge.list.map((item) => item.name)).not.toContain("write_file");
    const result = await bridge.call("remember_fact", {
      scope: "global",
      category: "fact",
      content: "柔和自然光",
    });
    expect(result.isError).toBeUndefined();
    expect((await storage.memory("global")).items[0]?.content).toBe(
      "柔和自然光",
    );
    expect(events.map((event) => event.type)).toEqual(
      expect.arrayContaining(["tool.started", "tool.completed"]),
    );
  } finally {
    await bridge.dispose();
  }
});
