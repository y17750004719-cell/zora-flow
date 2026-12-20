import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { FileDatabase } from "../../../../apps/server/src/database/file-store.js";
import {
  backupData,
  restoreData,
  verifySqlite,
} from "../../../../apps/server/src/database/maintenance/migration.js";
import { closeSqlite } from "../../../../apps/server/src/database/sqlite-connection.js";

const roots: string[] = [];
afterEach(async () => {
  closeSqlite();
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
    await rm(`${root}-backups`, { recursive: true, force: true });
  }
});
it("rejects backups inside active data or media and excludes lock directories", async () => {
  const root = await mkdtemp(join(tmpdir(), "zora-backup-paths-"));
  roots.push(root);
  const storage = join(root, "storage");
  await mkdir(storage);
  await mkdir(join(root, ".database.lock"));
  await mkdir(join(root, ".migration.lock"));
  await writeFile(join(storage, "image.png"), "image");
  await expect(backupData(root, join(root, "backup"))).rejects.toThrow(
    /outside the active data/,
  );
  await expect(backupData(root, root)).rejects.toThrow(
    /outside the active data/,
  );
  await expect(backupData(root, join(storage, "backup"))).rejects.toThrow(
    /outside the active data/,
  );
  const target = await backupData(root);
  const manifest = JSON.parse(
    await readFile(join(target, "manifest.json"), "utf8"),
  );
  expect(manifest.externalStorage).toBe(false);
  expect(
    await readFile(join(target, "data", "storage", "image.png"), "utf8"),
  ).toBe("image");
  await expect(
    readFile(join(target, "data", ".database.lock")),
  ).rejects.toMatchObject({ code: "ENOENT" });
  await expect(
    readFile(join(target, "data", ".migration.lock")),
  ).rejects.toMatchObject({ code: "ENOENT" });
});

it("backs up and restores SQLite with an external media directory, preserving the previous installation", async () => {
  const parent = await mkdtemp(join(tmpdir(), "zora-external-"));
  roots.push(parent);
  const root = join(parent, "data");
  const storage = join(parent, "media");
  const target = join(parent, "backup");
  const db = new FileDatabase(root, storage);
  await db.transaction(
    (state) => {
      state.profiles = [{ id: "original" }];
    },
    ["profiles"],
  );
  await mkdir(storage);
  await writeFile(join(storage, "image.png"), "original media");
  closeSqlite(root);
  await backupData(root, target, storage);
  await new FileDatabase(root, storage).transaction(
    (state) => {
      state.profiles = [{ id: "new" }];
    },
    ["profiles"],
  );
  await writeFile(join(storage, "image.png"), "new media");
  const restored = await restoreData(root, target, storage);
  expect(new FileDatabase(root, storage).rows("profiles")).toEqual([
    { id: "original" },
  ]);
  expect(await readFile(join(storage, "image.png"), "utf8")).toBe(
    "original media",
  );
  assert(restored.preservedStorage);
  expect(
    await readFile(join(restored.preservedStorage, "image.png"), "utf8"),
  ).toBe("new media");
  expect(new FileDatabase(restored.preserved).rows("profiles")).toEqual([
    { id: "new" },
  ]);
  expect((await verifySqlite(root, storage)).integrity).toBe("ok");
});
