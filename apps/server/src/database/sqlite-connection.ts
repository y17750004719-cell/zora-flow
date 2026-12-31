import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { join, resolve } from "node:path";
import Database from "better-sqlite3";
import { GROUPS } from "./tables.js";

const connections = new Map<string, Database.Database>();
export const SQLITE_DB_FILENAME = "zora.db";
export const LEGACY_SQLITE_DB_FILENAME = "loomic.db";
const MIGRATION_LOCK = ".zora-db-migrate.lock";

function migrateLegacySqliteIfNeeded(location: string) {
  const target = join(location, SQLITE_DB_FILENAME);
  const legacy = join(location, LEGACY_SQLITE_DB_FILENAME);
  if (existsSync(target)) {
    if (existsSync(legacy))
      console.warn("Both zora.db and legacy loomic.db exist; keeping zora.db");
    return;
  }
  if (!existsSync(legacy)) return;
  const lock = join(location, MIGRATION_LOCK);
  const deadline = Date.now() + 5_000;
  while (true) {
    try {
      mkdirSync(lock);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      try {
        if (Date.now() - statSync(lock).mtimeMs > 30_000)
          rmSync(lock, { recursive: true, force: true });
      } catch {}
      if (existsSync(target)) return;
      if (Date.now() >= deadline)
        throw new Error("Timed out waiting for SQLite migration lock");
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
  try {
    if (existsSync(target)) return;
    const legacyDb = new Database(legacy, { timeout: 5_000 });
    try {
      legacyDb.pragma("busy_timeout = 5000");
      legacyDb.pragma("wal_checkpoint(TRUNCATE)");
    } finally {
      legacyDb.close();
    }
    const migrating = `${target}.migrating`;
    rmSync(migrating, { force: true });
    copyFileSync(legacy, migrating);
    chmodSync(migrating, 0o600);
    const check = new Database(migrating, { readonly: true });
    let result: unknown;
    try {
      result = check.pragma("quick_check", { simple: true });
    } finally {
      check.close();
    }
    for (const suffix of ["-wal", "-shm"])
      rmSync(`${migrating}${suffix}`, { force: true });
    if (result !== "ok") {
      rmSync(migrating, { force: true });
      throw new Error(`SQLite quick_check failed: ${String(result)}`);
    }
    renameSync(migrating, target);
    const backup = join(location, "loomic.db.pre-zora-backup");
    if (!existsSync(backup)) renameSync(legacy, backup);
    for (const suffix of ["-wal", "-shm"])
      rmSync(`${legacy}${suffix}`, { force: true });
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

export function resolveSqliteDbPath(root: string) {
  const location = resolve(root);
  return join(
    location,
    existsSync(join(location, SQLITE_DB_FILENAME))
      ? SQLITE_DB_FILENAME
      : LEGACY_SQLITE_DB_FILENAME,
  );
}
export const TABLES = Object.values(GROUPS).flat();
const columns = [
  "id",
  "workspace_id",
  "project_id",
  "canvas_id",
  "session_id",
  "thread_id",
  "status",
  "job_type",
  "queue",
  "vt",
  "created_at",
  "updated_at",
  "completed_at",
  "deleted_at",
  "archived_at",
  "bucket",
  "object_path",
  "sha256",
  "namespace",
  "key",
  "msg_id",
  "reference_type",
  "reference_id",
  "asset_id",
  "slug",
  "skill_id",
  "file_path",
  "checkpoint_ns",
  "checkpoint_id",
];
export function sqlField(name: string) {
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name))
    throw new Error("Invalid database field");
  return columns.includes(name)
    ? `"${name}"`
    : `json_extract(data, '$.${name}')`;
}
export function sqlTable(name: string) {
  if (!TABLES.includes(name)) throw new Error(`Unknown table: ${name}`);
  return `"${name}"`;
}
export function getSqlite(root: string): Database.Database {
  const location = resolve(root);
  const cached = connections.get(location);
  if (cached?.open) return cached;
  mkdirSync(location, { recursive: true, mode: 0o700 });
  migrateLegacySqliteIfNeeded(location);
  const path = join(location, SQLITE_DB_FILENAME);
  const db = new Database(path, { timeout: 5000 });
  chmodSync(path, 0o600);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.pragma("synchronous = FULL");
  db.pragma("busy_timeout = 5000");
  db.exec(
    "CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY); CREATE TABLE IF NOT EXISTS database_meta(key TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE IF NOT EXISTS file_commits(id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL); CREATE TABLE IF NOT EXISTS checkpoint_blobs(hash TEXT PRIMARY KEY, data TEXT NOT NULL CHECK(json_valid(data)))",
  );
  const version = db
    .prepare("SELECT max(version) AS version FROM schema_migrations")
    .get() as { version: number | null };
  if (version.version && version.version > 5) {
    db.close();
    throw new Error("Database schema is newer than this application");
  }
  if (!version.version)
    db.transaction(() => {
      for (const table of TABLES) {
        db.exec(
          `CREATE TABLE IF NOT EXISTS ${sqlTable(table)} (_key TEXT PRIMARY KEY, data TEXT NOT NULL CHECK(json_valid(data)), ${columns.map((c) => `"${c}" GENERATED ALWAYS AS (json_extract(data, '$.${c}')) VIRTUAL`).join(",")})`,
        );
      }
      for (const table of TABLES)
        db.exec(
          `CREATE INDEX IF NOT EXISTS idx_${table}_id ON ${sqlTable(table)}(id)`,
        );
      const indexes: Record<string, string[][]> = {
        agent_checkpoints: [["thread_id", "checkpoint_ns", "checkpoint_id"]],
        projects: [["workspace_id", "updated_at"]],
        canvases: [["project_id"]],
        chat_sessions: [["canvas_id", "updated_at"], ["thread_id"]],
        chat_messages: [["session_id", "created_at"]],
        agent_runs: [["session_id", "created_at"], ["thread_id"]],
        background_jobs: [
          ["session_id", "created_at"],
          ["status", "created_at"],
        ],
        queue_messages: [["queue", "vt", "msg_id"]],
        asset_objects: [["bucket", "object_path"], ["sha256"]],
        asset_references: [["asset_id"], ["reference_type", "reference_id"]],
        agent_store: [["namespace", "key"]],
        skill_files: [["skill_id"]],
        workspace_skills: [["workspace_id"]],
      };
      for (const [table, groups] of Object.entries(indexes))
        for (const keys of groups)
          db.exec(
            `CREATE INDEX IF NOT EXISTS idx_${table}_${keys.join("_")} ON ${sqlTable(table)}(${keys.map(sqlField).join(",")})`,
          );
      db.prepare("INSERT OR IGNORE INTO schema_migrations VALUES (1)").run();
    }).immediate();
  db.transaction(() => {
    db.exec(`CREATE INDEX IF NOT EXISTS idx_background_jobs_canvas_node_job_recovery
      ON background_jobs(canvas_id, json_extract(data, '$.payload.node_id'), job_type, created_at DESC)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_chat_messages_session_history
      ON chat_messages(session_id, created_at, id)`);
    db.prepare("INSERT OR IGNORE INTO schema_migrations VALUES (2)").run();
  }).immediate();
  // JSON documents can omit the new session binding fields.
  db.prepare("INSERT OR IGNORE INTO schema_migrations VALUES (3)").run();
  // Session bindings are JSON-backed, so existing rows need no rewrite.
  db.prepare("INSERT OR IGNORE INTO schema_migrations VALUES (4)").run();
  if ((version.version ?? 0) < 5)
    db.transaction(() => {
      db.exec(
        `CREATE TABLE IF NOT EXISTS "design_documents" (_key TEXT PRIMARY KEY, data TEXT NOT NULL CHECK(json_valid(data)), ${columns.map((c) => `"${c}" GENERATED ALWAYS AS (json_extract(data, '$.${c}')) VIRTUAL`).join(",")})`,
      );
      db.exec(`CREATE INDEX IF NOT EXISTS idx_design_documents_id ON design_documents(id);
        CREATE INDEX IF NOT EXISTS idx_design_documents_project_updated ON design_documents(project_id, updated_at)`);
      db.prepare("INSERT OR IGNORE INTO schema_migrations VALUES (5)").run();
    }).immediate();
  connections.set(location, db);
  return db;
}
export function closeSqlite(root?: string) {
  for (const [path, db] of connections)
    if (!root || path === resolve(root)) {
      if (db.open) db.close();
      connections.delete(path);
    }
}
export function recordKey(row: Record<string, unknown>) {
  if (row.id !== undefined) return String(row.id);
  if (row.msg_id !== undefined) return String(row.msg_id);
  if (row.namespace !== undefined && row.key !== undefined)
    return JSON.stringify([row.namespace, row.key]);
  if (row.workspace_id !== undefined) return String(row.workspace_id);
  return JSON.stringify(row);
}
