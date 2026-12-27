import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryStore } from "@langchain/langgraph-checkpoint";
import { afterEach, expect, it } from "vitest";
import { migrateLegacyMemory } from "../../../apps/server/src/features/bot/bot-legacy-migration.js";
import { BotStorageService } from "../../../apps/server/src/features/bot/bot-storage-service.js";
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(
    dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});
it("imports once without modifying the historical store", async () => {
  const dir = await mkdtemp(join(tmpdir(), "zora-legacy-"));
  dirs.push(dir);
  const store = new InMemoryStore();
  await store.put(["projects", "a", "memories"], "/old.txt", {
    content: ["# 旧记忆", "- 温暖色调"],
  });
  const storage = new BotStorageService(dir);
  expect(await migrateLegacyMemory(storage, "a", store)).toBe(true);
  expect(await migrateLegacyMemory(storage, "a", store)).toBe(false);
  expect((await storage.memory("project", "a")).items[0]).toMatchObject({
    content: "温暖色调",
    source: "manual",
  });
  expect(
    await store.get(["projects", "a", "memories"], "/old.txt"),
  ).toBeTruthy();
  expect((await storage.memory("project", "b")).count).toBe(0);
});
