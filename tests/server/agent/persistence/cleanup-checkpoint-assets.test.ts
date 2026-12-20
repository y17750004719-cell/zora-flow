import {
  mkdtemp,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, expect, it } from "vitest";
import {
  FileDatabase,
  tableRows,
} from "../../../../apps/server/src/database/file-store.js";
import { closeSqlite } from "../../../../apps/server/src/database/sqlite-connection.js";
import { cleanupCheckpointAssets } from "../../../../scripts/cleanup-checkpoint-assets.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) {
    closeSqlite(root);
    await rm(root, { recursive: true, force: true });
  }
});

it("backs up legacy data under the database lock and compacts it without dropping references", async () => {
  const root = await mkdtemp(join(tmpdir(), "zora-checkpoint-cleanup-"));
  roots.push(root);
  const db = new FileDatabase(root);
  await db.transaction((state) => {
    tableRows(state, "asset_objects").push({
      id: "image",
      bucket: "project-assets",
      object_path: "workspace/image.png",
    });
    tableRows(state, "checkpoint_assets").push({
      id: "thread:old",
      thread_id: "old",
      values: [`${"old messages ".repeat(100_000)} oss://image`],
    });
    tableRows(state, "asset_references").push({
      id: "ref",
      asset_id: "image",
      reference_type: "agent_run",
      reference_id: "thread:old",
    });
  });
  const checkpointFile = join(root, "checkpoint-do-not-touch");
  await writeFile(checkpointFile, "checkpoint history");
  const original = JSON.stringify(db.rows("checkpoint_assets"));
  const result = await cleanupCheckpointAssets(root);
  const backup = new Database(result.backupPath, { readonly: true });
  try {
    expect(backup.prepare("SELECT data FROM checkpoint_assets").get()).toEqual({
      data: JSON.stringify(JSON.parse(original)[0]),
    });
  } finally {
    backup.close();
  }
  expect(result.preservedReferences).toBe(1);
  expect(await readFile(checkpointFile, "utf8")).toBe("checkpoint history");
  await db.transaction((state) => {
    expect(tableRows(state, "checkpoint_assets")[0]?.values).toEqual(["image"]);
    expect(tableRows(state, "asset_references")[0]?.id).toBe("ref");
    expect(tableRows(state, "asset_objects")[0]?.deleted_at).toBeNull();
  });
  const compacted = db.rows("checkpoint_assets");
  const repeated = await cleanupCheckpointAssets(root);
  expect(db.rows("checkpoint_assets")).toEqual(compacted);
  expect(repeated.preservedReferences).toBe(1);
});

it("leaves invalid source data untouched", async () => {
  const root = await mkdtemp(
    join(tmpdir(), "zora-checkpoint-cleanup-invalid-"),
  );
  roots.push(root);
  const path = join(root, "assets.json");
  await writeFile(path, "invalid JSON");
  await expect(cleanupCheckpointAssets(root)).rejects.toThrow(
    "database not found",
  );
  expect(await readFile(path, "utf8")).toBe("invalid JSON");
});

it("migrates a legacy database before resolving its backup and stat paths", async () => {
  const root = await mkdtemp(join(tmpdir(), "zora-checkpoint-legacy-"));
  roots.push(root);
  const db = new FileDatabase(root);
  await db.transaction((state) => {
    tableRows(state, "checkpoint_assets").push({
      id: "legacy",
      thread_id: "legacy",
      values: [],
    });
  });
  closeSqlite(root);
  await rename(join(root, "zora.db"), join(root, "loomic.db"));
  const result = await cleanupCheckpointAssets(root);
  expect(result.checkpoints).toBe(1);
  expect(result.backupPath).toMatch(/zora\.db\.backup-/);
  expect((await stat(join(root, "zora.db"))).size).toBeGreaterThan(0);
  expect(
    (await stat(join(root, "loomic.db.pre-zora-backup"))).size,
  ).toBeGreaterThan(0);
  expect(result.afterBytes).toBeGreaterThan(0);
});

it("preserves a corrupt legacy SQLite database", async () => {
  const root = await mkdtemp(join(tmpdir(), "zora-checkpoint-corrupt-"));
  roots.push(root);
  const legacy = join(root, "loomic.db");
  await writeFile(legacy, "invalid SQLite");
  await expect(cleanupCheckpointAssets(root)).rejects.toThrow();
  expect(await readFile(legacy, "utf8")).toBe("invalid SQLite");
});
