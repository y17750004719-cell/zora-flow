import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { buildBotContextBlock } from "../../../apps/server/src/features/bot/bot-context-builder.js";
import { BotStorageService } from "../../../apps/server/src/features/bot/bot-storage-service.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(
    dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});
it("bounds and isolates memory and excludes unavailable anchors", async () => {
  const dir = await mkdtemp(join(tmpdir(), "zora-context-"));
  dirs.push(dir);
  const storage = new BotStorageService(dir);
  await storage.write(["SOUL.md"], `${"一".repeat(1500)}\n第二行`);
  for (let i = 0; i < 41; i++)
    await storage.addMemory({
      scope: "global",
      category: "fact",
      source: "manual",
      content: `全局 ${i}`,
    });
  await storage.addMemory({
    scope: "project",
    canvasId: "a",
    category: "fact",
    source: "manual",
    content: "项目甲",
  });
  await storage.addMemory({
    scope: "project",
    canvasId: "b",
    category: "fact",
    source: "manual",
    content: "项目乙",
  });
  await storage.write(
    ["projects", "a", "visual-anchors.json"],
    JSON.stringify([
      {
        id: "anc_12345678",
        assetRef: "asset:12345678",
        label: "已删除",
        roleNote: "",
        createdAt: "now",
      },
    ]),
  );
  const result = await buildBotContextBlock(storage, {
    canvasId: "a",
    isAnchorAccessible: async () => false,
  });
  expect(result.budgetWarnings).toMatchObject({
    soulTruncated: true,
    globalMemoryOverflow: 1,
    projectMemoryOverflow: 0,
  });
  expect(result.text).toContain("项目甲");
  expect(result.text).not.toContain("项目乙");
  expect(result.text).not.toContain("已删除");
  expect(result.text).not.toContain("全局 40");
});
