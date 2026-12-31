import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  closeSqlite,
  getSqlite,
} from "../../../apps/server/src/database/sqlite-connection.js";

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) {
    closeSqlite(root);
    await rm(root, { recursive: true, force: true });
  }
});

describe("SQLite Zora migration", () => {
  it("adds v4 and v5 without rewriting historical session documents", async () => {
    const root = await mkdtemp(join(tmpdir(), "zora-sqlite-v3-"));
    roots.push(root);
    const database = getSqlite(root);
    const session = JSON.stringify({
      id: "session",
      title: "Old chat",
      thread_id: "thread",
      canvas_id: "canvas",
      custom: "kept",
    });
    database
      .prepare("INSERT INTO chat_sessions (_key, data) VALUES (?, ?)")
      .run("session", session);
    database.exec(
      "DROP TABLE design_documents; DELETE FROM schema_migrations WHERE version >= 4",
    );
    closeSqlite(root);
    const migrated = getSqlite(root);
    expect(
      migrated
        .prepare("SELECT version FROM schema_migrations ORDER BY version")
        .all(),
    ).toEqual([
      { version: 1 },
      { version: 2 },
      { version: 3 },
      { version: 4 },
      { version: 5 },
    ]);
    expect(
      migrated
        .prepare("SELECT data FROM chat_sessions WHERE _key = 'session'")
        .get(),
    ).toEqual({ data: session });
    expect(migrated.prepare("SELECT * FROM design_documents").all()).toEqual(
      [],
    );
    expect(
      migrated.prepare("PRAGMA index_list('design_documents')").all(),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "idx_design_documents_project_updated",
        }),
      ]),
    );
    closeSqlite(root);
    expect(
      getSqlite(root)
        .prepare(
          "SELECT count(*) AS count FROM schema_migrations WHERE version = 5",
        )
        .get(),
    ).toEqual({ count: 1 });
  });

  it("checkpoints and atomically migrates a legacy WAL database", async () => {
    const root = await mkdtemp(join(tmpdir(), "zora-sqlite-migration-"));
    roots.push(root);
    const legacy = new Database(join(root, "loomic.db"));
    legacy.pragma("journal_mode = WAL");
    legacy.exec(
      "CREATE TABLE records(value TEXT); INSERT INTO records VALUES ('kept')",
    );
    legacy.close();

    const db = getSqlite(root);
    expect(db.prepare("SELECT value FROM records").get()).toEqual({
      value: "kept",
    });
    expect(await readdir(root)).toEqual(
      expect.arrayContaining(["loomic.db.pre-zora-backup", "zora.db"]),
    );
  });

  it("does not overwrite an existing zora database", async () => {
    const root = await mkdtemp(join(tmpdir(), "zora-sqlite-existing-"));
    roots.push(root);
    const current = new Database(join(root, "zora.db"));
    current.exec(
      "CREATE TABLE records(value TEXT); INSERT INTO records VALUES ('current')",
    );
    current.close();
    const legacy = new Database(join(root, "loomic.db"));
    legacy.exec(
      "CREATE TABLE records(value TEXT); INSERT INTO records VALUES ('legacy')",
    );
    legacy.close();

    expect(getSqlite(root).prepare("SELECT value FROM records").get()).toEqual({
      value: "current",
    });
    expect(await readdir(root)).toContain("loomic.db");
  });

  it("allows concurrent openers to converge on one migrated database", async () => {
    const root = await mkdtemp(join(tmpdir(), "zora-sqlite-concurrent-"));
    roots.push(root);
    const legacy = new Database(join(root, "loomic.db"));
    legacy.exec(
      "CREATE TABLE records(value TEXT); INSERT INTO records VALUES ('shared')",
    );
    legacy.close();
    const [first, second] = await Promise.all([
      Promise.resolve().then(() => getSqlite(root)),
      Promise.resolve().then(() => getSqlite(root)),
    ]);
    expect(first.prepare("SELECT value FROM records").get()).toEqual({
      value: "shared",
    });
    expect(second.open).toBe(true);
  });

  it.each(["legacy checkpoint", "temporary quick check"])(
    "closes the SQLite handle after a failed %s and permits retry",
    async (stage) => {
      const root = await mkdtemp(
        join(tmpdir(), "zora-sqlite-failed-migration-"),
      );
      roots.push(root);
      const legacy = new Database(join(root, "loomic.db"));
      legacy.exec(
        "CREATE TABLE records(value TEXT); INSERT INTO records VALUES ('kept')",
      );
      legacy.close();
      const original = Database.prototype.pragma;
      const spy = vi.spyOn(Database.prototype, "pragma");
      const handles: Database.Database[] = [];
      if (stage === "temporary quick check") {
        spy.mockImplementationOnce(function (this: Database.Database) {
          return original.call(this, "busy_timeout = 5000");
        });
        spy.mockImplementationOnce(function (this: Database.Database) {
          return original.call(this, "wal_checkpoint(TRUNCATE)");
        });
      }
      spy.mockImplementationOnce(function (this: Database.Database) {
        handles.push(this);
        throw new Error("injected migration error");
      });
      expect(() => getSqlite(root)).toThrow("injected migration error");
      expect(handles).toHaveLength(1);
      expect(handles[0]?.open).toBe(false);
      spy.mockRestore();
      expect(
        getSqlite(root).prepare("SELECT value FROM records").get(),
      ).toEqual({ value: "kept" });
    },
  );
});
