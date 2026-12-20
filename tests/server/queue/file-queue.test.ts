import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { closeSqlite } from "../../../apps/server/src/database/sqlite-connection.js";
import { createFileQueue } from "../../../apps/server/src/queue/file-queue.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) {
    closeSqlite(root);
    await rm(root, { recursive: true, force: true });
  }
});

it("persists messages and gives each worker an exclusive visibility lease", async () => {
  const root = await mkdtemp(join(tmpdir(), "zora-queue-"));
  roots.push(root);
  const first = createFileQueue(root);
  const second = createFileQueue(root);
  const id = await first.send("images", { job_id: "job-1" });
  const claims = await Promise.all([
    first.read("images", 60, 1),
    second.read("images", 60, 1),
  ]);
  expect(claims.flat()).toHaveLength(1);
  expect(claims.flat()[0]?.msg_id).toBe(id);
  const old = { queue: "images", messageId: id, version: 1 };
  expect(await first.setVt(old, -1)).toBe(true);
  expect(await first.setVt(old, 60)).toBe(false);
  expect(await first.archive(old)).toBe(false);
  const restarted = createFileQueue(root);
  expect((await restarted.read("images", 60, 1))[0]?.read_ct).toBe(2);
  expect(await first.deleteMsg(old)).toBe(false);
  expect(await restarted.deleteMsg({ ...old, version: 2 })).toBe(true);
  expect(await first.read("images", 60, 1)).toEqual([]);
});

it("honors delayed delivery and stops polling on shutdown", async () => {
  const root = await mkdtemp(join(tmpdir(), "zora-queue-"));
  roots.push(root);
  const queue = createFileQueue(root);
  const id = await queue.send("images", {}, 60);
  expect(await queue.readWithPoll("images", 60, 1, 0)).toEqual([]);
  expect(
    await queue.archive({ queue: "images", messageId: id, version: 0 }),
  ).toBe(false);
  await queue.shutdown();
  expect(await queue.readWithPoll("images", 60, 1)).toEqual([]);
});

it("claims each message once across separate worker processes", async () => {
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const root = await mkdtemp(join(tmpdir(), "zora-queue-process-"));
  roots.push(root);
  const queue = createFileQueue(root);
  for (let i = 0; i < 12; i++) await queue.send("parallel", { index: i });
  const source = new URL(
    "../../../apps/server/src/queue/file-queue.ts",
    import.meta.url,
  ).href;
  const code = `import {createFileQueue} from ${JSON.stringify(source)};const q=createFileQueue(process.argv[1]);console.log(JSON.stringify(await q.read("parallel",60,12)));await q.shutdown();`;
  const results = await Promise.all(
    Array.from({ length: 3 }, () =>
      promisify(execFile)(process.execPath, [
        "--import",
        "tsx",
        "--input-type=module",
        "-e",
        code,
        root,
      ]),
    ),
  );
  const claims = results.flatMap((result) => JSON.parse(result.stdout));
  expect(claims).toHaveLength(12);
  expect(new Set(claims.map((m) => m.msg_id)).size).toBe(12);
  expect(await queue.read("parallel", 60, 12)).toEqual([]);
});
