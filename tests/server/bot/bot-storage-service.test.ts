import { mkdir, mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseMemory } from "../../../apps/server/src/features/bot/bot-memory-codec.js";
import { safeBotPath } from "../../../apps/server/src/features/bot/bot-path-guard.js";
import { BotSoulService } from "../../../apps/server/src/features/bot/bot-soul-service.js";
import { BotStorageService } from "../../../apps/server/src/features/bot/bot-storage-service.js";

const dirs: string[] = [];
async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), "zora-bot-test-"));
  dirs.push(dir);
  return { dir, storage: new BotStorageService(dir) };
}
afterEach(async () => {
  await Promise.all(
    dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});
describe("bot storage safety", () => {
  it("rejects traversal, symlinks and secrets", async () => {
    const { dir, storage } = await fixture();
    await expect(safeBotPath(dir, "../outside")).rejects.toMatchObject({
      code: "invalid_path",
    });
    await mkdir(join(dir, "bot"));
    await symlink(tmpdir(), join(dir, "bot", "memory"));
    await expect(storage.writeTopic("test", "hello")).rejects.toMatchObject({
      code: "invalid_path",
    });
    await expect(
      storage.addMemory({
        scope: "global",
        category: "fact",
        source: "manual",
        content: `Bearer ${"a".repeat(24)}`,
      }),
    ).rejects.toMatchObject({ code: "secret_detected" });
  });
  it("serializes concurrent additions and preserves free text", async () => {
    const { dir, storage } = await fixture();
    await storage.write(
      ["MEMORY.md"],
      "# 手写标题\n\n说明段落\n- 无日期的手写行\n",
    );
    await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        storage.addMemory({
          scope: "global",
          category: "fact",
          source: "manual",
          content: `条目 ${i}`,
        }),
      ),
    );
    const memory = await storage.memory("global");
    expect(memory.count).toBe(21);
    expect(memory.raw).toContain("说明段落");
    expect(parseMemory("- 无日期的手写行", "global")[0]).toMatchObject({
      date: null,
      source: "manual",
      category: "fact",
    });
    expect(await readFile(join(dir, "bot", "MEMORY.md"), "utf8")).toContain(
      "条目 19",
    );
  });
  it("takes a snapshot before changing and restoring soul", async () => {
    const { storage } = await fixture();
    const soul = new BotSoulService(storage);
    const before = await storage.soul();
    const result = await soul.update("新的灵魂", "update_soul", "测试");
    expect(await storage.soul()).toBe("新的灵魂");
    await soul.restore(result.snapshotId);
    expect(await storage.soul()).toBe(before);
    expect((await soul.history.index()).undoneSnapshotIds).toContain(
      result.snapshotId,
    );
  });
});

it("bounds history at fifty snapshots and rejects SVG avatars", async () => {
  const { storage } = await fixture();
  const soul = new BotSoulService(storage);
  for (let i = 0; i < 51; i++)
    await soul.update(`灵魂 ${i}`, "update_soul", "测试");
  expect((await soul.history.index()).snapshots).toHaveLength(50);
  const { BotAvatarService } = await import(
    "../../../apps/server/src/features/bot/bot-avatar-service.js"
  );
  await expect(
    new BotAvatarService(storage).upload(
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
    ),
  ).rejects.toMatchObject({ code: "invalid_avatar_type" });
});

it("normalizes raster avatars and maintains versioned profile metadata", async () => {
  const { storage } = await fixture();
  const { default: sharp } = await import("sharp");
  const { BotAvatarService } = await import(
    "../../../apps/server/src/features/bot/bot-avatar-service.js"
  );
  const image = await sharp({
    create: { width: 12, height: 6, channels: 3, background: "#aabbcc" },
  })
    .png()
    .toBuffer();
  const service = new BotAvatarService(storage);
  const result = await service.upload(image);
  expect(result.profile.avatarMode).toBe("custom");
  expect(result.avatarUrl).toContain(result.profile.customAvatar.hash);
  const metadata = await sharp(await service.read()).metadata();
  expect(metadata).toMatchObject({ format: "webp", width: 256, height: 256 });
  expect((await service.remove()).profile.avatarMode).toBe("ghost");
});

it("restores the previous avatar when profile persistence fails", async () => {
  const { storage } = await fixture();
  const { default: sharp } = await import("sharp");
  const { BotAvatarService } = await import(
    "../../../apps/server/src/features/bot/bot-avatar-service.js"
  );
  const service = new BotAvatarService(storage);
  const make = (background: string) =>
    sharp({ create: { width: 4, height: 4, channels: 3, background } })
      .png()
      .toBuffer();
  await service.upload(await make("#111111"));
  const old = await service.read();
  vi.spyOn(storage, "write").mockRejectedValueOnce(new Error("disk failure"));
  await expect(service.upload(await make("#eeeeee"))).rejects.toThrow(
    "disk failure",
  );
  expect(await service.read()).toEqual(old);
});
