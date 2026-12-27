import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { createBotMemoryTools } from "../../../apps/server/src/agent/tools/bot-memory-tools.js";
import { BotStorageService } from "../../../apps/server/src/features/bot/bot-storage-service.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(
    dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});
it("isolates project memory, rejects ambiguous forget and snapshots soul updates", async () => {
  const dir = await mkdtemp(join(tmpdir(), "zora-bot-tools-"));
  dirs.push(dir);
  const storage = new BotStorageService(dir);
  const tools = createBotMemoryTools(storage, (() => {
    throw new Error("unused");
  }) as never);
  const find = (name: string) => {
    const result = tools.find((tool) => tool.name === name);
    if (!result) throw new Error("missing tool");
    return result as unknown as {
      invoke(input: Record<string, unknown>, config?: object): Promise<unknown>;
    };
  };
  const config = { configurable: { canvas_id: "canvas-a" } };
  await find("remember_fact").invoke(
    { scope: "project", category: "fact", content: "喜欢柔和暖光" },
    config,
  );
  await find("remember_fact").invoke(
    { scope: "project", category: "fact", content: "喜欢柔和灰色" },
    config,
  );
  expect((await storage.memory("project", "canvas-a")).count).toBe(2);
  expect((await storage.memory("project", "canvas-b")).count).toBe(0);
  const ambiguous = await find("forget_fact").invoke(
    { scope: "project", matchText: "喜欢柔和" },
    config,
  );
  expect(JSON.stringify(ambiguous)).toContain("ambiguous_match");
  expect((await storage.memory("project", "canvas-a")).count).toBe(2);
  await find("update_soul").invoke({
    mode: "append_rule",
    content: "采用简洁语气",
    reason: "用户要求",
  });
  expect(await storage.read(["history", "index.json"])).toContain(
    "update_soul",
  );
});
