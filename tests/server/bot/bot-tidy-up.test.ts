import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { BotStorageService } from "../../../apps/server/src/features/bot/bot-storage-service.js";
import { BotTidyUpService } from "../../../apps/server/src/features/bot/bot-tidy-up-service.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(
    dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});
it("marks manual suggestions unchecked and rejects stale proposals", async () => {
  const dir = await mkdtemp(join(tmpdir(), "zora-tidy-test-"));
  dirs.push(dir);
  const storage = new BotStorageService(dir);
  await storage.addMemory({
    scope: "global",
    category: "fact",
    source: "manual",
    content: "手动偏好",
  });
  const item = (await storage.memory("global")).items[0];
  if (!item) throw new Error("missing fixture");
  const tidy = new BotTidyUpService(storage);
  const proposal = await tidy.propose(
    "global",
    undefined,
    "fixture",
    async () =>
      JSON.stringify({
        summary: "归档",
        operations: [
          { op: "retire", id: `${item.id}#${item.lineHash}`, reason: "stale" },
        ],
      }),
  );
  expect(proposal.operations[0]).toMatchObject({
    touchesManual: true,
    selectedByDefault: false,
  });
  await storage.addMemory({
    scope: "global",
    category: "fact",
    source: "agent",
    content: "并发写入",
  });
  await expect(
    tidy.apply("global", undefined, proposal.baseHash, proposal.operations),
  ).rejects.toMatchObject({
    code: "memory_changed_since_preview",
    status: 409,
  });
  expect((await storage.memory("global")).count).toBe(2);
});
it("rejects invalid model output without changing memory", async () => {
  const dir = await mkdtemp(join(tmpdir(), "zora-tidy-test-"));
  dirs.push(dir);
  const storage = new BotStorageService(dir);
  const before = await storage.memory("global");
  await expect(
    new BotTidyUpService(storage).propose(
      "global",
      undefined,
      "fixture",
      async () => "not json",
    ),
  ).rejects.toMatchObject({ code: "tidy_up_invalid_output", status: 502 });
  expect((await storage.memory("global")).rawHash).toBe(before.rawHash);
});

it("limits removals and restores a newly created topic on rollback", async () => {
  const dir = await mkdtemp(join(tmpdir(), "zora-tidy-test-"));
  dirs.push(dir);
  const storage = new BotStorageService(dir);
  for (let i = 0; i < 4; i++)
    await storage.addMemory({
      scope: "global",
      category: "fact",
      source: "agent",
      content: `记录 ${i}`,
    });
  const before = await storage.memory("global");
  const items = before.items;
  const refs = items.map((item) => `${item.id}#${item.lineHash}`);
  const tidy = new BotTidyUpService(storage);
  const proposal = await tidy.propose(
    "global",
    undefined,
    "fixture",
    async () =>
      JSON.stringify({
        summary: "整理",
        operations: [
          {
            op: "demote",
            ids: [refs[0]],
            topicSlug: "style",
            topicTitle: "风格",
            indexPointer: "风格详见主题",
            reason: "归类",
          },
          { op: "retire", id: refs[1], reason: "过期" },
          { op: "retire", id: refs[2], reason: "过期" },
        ],
      }),
  );
  expect(proposal.operations).toHaveLength(2);
  expect(proposal.skippedReasons).toContain("超过单次整理淘汰上限");
  const applied = await tidy.apply(
    "global",
    undefined,
    proposal.baseHash,
    proposal.operations,
  );
  expect(await storage.topic("style")).toContain("记录 0");
  const after = await storage.memory("global");
  expect(after.raw.split("\n").filter((line) => !line).length).toBe(
    before.raw.split("\n").filter((line) => !line).length,
  );
  const { BotSoulService } = await import(
    "../../../apps/server/src/features/bot/bot-soul-service.js"
  );
  await new BotSoulService(storage).restore(applied.snapshotId);
  expect(await storage.readOptional(["memory", "style.md"])).toBeNull();
  expect((await storage.memory("global")).count).toBe(4);
});
