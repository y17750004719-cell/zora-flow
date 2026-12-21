import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { cp, lstat, mkdir, rename, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type Database from "better-sqlite3";
import lockfile from "proper-lockfile";
import { resolveDataRoot } from "../config/data-root.js";
import { getSqlite, recordKey, sqlTable } from "./sqlite-connection.js";
import { GROUPS } from "./tables.js";
export type RecordData = Record<string, unknown>;
export type FileState = Record<string, RecordData[]>;
export type RecordChange = {
  table: string;
  before?: RecordData;
  after?: RecordData;
};
export type TransactionContext = {
  database: FileDatabase;
  state: FileState;
  load(table: string): RecordData[];
  changes(): RecordChange[];
  result: unknown;
};
export type TransactionPolicy = (
  context: TransactionContext,
) => Promise<unknown>;
export type FileMove = { source: string; destination: string };
const writeGuard = new AsyncLocalStorage<{
  root: string;
  assert: (database: Database.Database) => void;
}>();

export function guardDatabaseWrites<T>(
  root: string,
  assert: (database: Database.Database) => void,
  work: () => T,
): T {
  return writeGuard.run({ root: resolve(root), assert }, work);
}

const writeQueues = new Map<string, Promise<unknown>>();
export const PUBLIC_TABLES = Object.entries(GROUPS)
  .filter(([name]) => !name.startsWith("agent-"))
  .flatMap(([, tables]) => tables);
export function tableRows(state: FileState, table: string) {
  const rows = state[table];
  if (!rows) throw new Error(`Table not loaded in transaction: ${table}`);
  return rows;
}
async function moveFile(move: FileMove) {
  try {
    await lstat(move.source);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  await mkdir(dirname(move.destination), { recursive: true, mode: 0o700 });
  try {
    await rename(move.source, move.destination);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
    await cp(move.source, move.destination, { recursive: true, force: true });
    await rm(move.source, { recursive: true, force: true });
  }
}
// The service contract stays stable; hot reads use indexed SQL without the media write lock.
export class FileDatabase {
  constructor(
    readonly root = resolveDataRoot(),
    readonly storageRoot = join(root, "storage"),
    private readonly beforeCommit?: TransactionPolicy,
  ) {}
  get sqlite(): Database.Database {
    return getSqlite(this.root);
  }
  rows(table: string, ids?: (string | number)[]): RecordData[] {
    return (
      this.sqlite
        .prepare(
          `SELECT data FROM ${sqlTable(table)}${ids ? ` WHERE ${table === "queue_messages" ? "msg_id" : "id"} IN (${ids.map(() => "?").join(",")})` : ""} ORDER BY rowid`,
        )
        .all(...(ids ?? [])) as { data: string }[]
    ).map((row) => JSON.parse(row.data));
  }
  async withWriteLock<T>(operation: () => T | Promise<T>) {
    const location = resolve(this.root);
    // Local writers queue before the cross-process lock, avoiding retry timers for each other.
    const pending = (writeQueues.get(location) ?? Promise.resolve())
      .catch(() => undefined)
      .then(async () => {
        await mkdir(this.root, { recursive: true, mode: 0o700 });
        const release = await lockfile.lock(this.root, {
          lockfilePath: join(this.root, ".database.lock"),
          stale: 30000,
          retries: { retries: 300, minTimeout: 20, maxTimeout: 200 },
        });
        try {
          await this.recover();
          this.assertWriteGuard();
          return await operation();
        } finally {
          await release();
        }
      });
    writeQueues.set(location, pending);
    try {
      return await pending;
    } finally {
      if (writeQueues.get(location) === pending) writeQueues.delete(location);
    }
  }
  private assertWriteGuard() {
    const guard = writeGuard.getStore();
    if (guard?.root === resolve(this.root)) guard.assert(this.sqlite);
  }
  async ready() {
    if (this.sqlite.prepare("SELECT 1 FROM file_commits LIMIT 1").get())
      await this.withWriteLock(() => undefined);
  }
  private apply(
    changes: Record<string, { remove: string[]; put: [string, string][] }>,
  ) {
    for (const [table, diff] of Object.entries(changes)) {
      const del = this.sqlite.prepare(
        `DELETE FROM ${sqlTable(table)} WHERE _key=?`,
      );
      const put = this.sqlite.prepare(
        `INSERT INTO ${sqlTable(table)}(_key,data) VALUES (?,?) ON CONFLICT(_key) DO UPDATE SET data=excluded.data`,
      );
      for (const key of diff.remove) del.run(key);
      for (const row of diff.put) put.run(...row);
    }
  }
  private async recover() {
    const pending = this.sqlite
      .prepare("SELECT data FROM file_commits WHERE id=1")
      .get() as { data: string } | undefined;
    if (!pending) return;
    const { changes, moves } = JSON.parse(pending.data);
    for (const move of moves) await moveFile(move);
    this.sqlite.transaction(() => {
      this.apply(changes);
      this.sqlite.exec("DELETE FROM file_commits");
    })();
  }
  async transaction<T>(
    operation: (state: FileState, moves: FileMove[]) => T | Promise<T>,
    tables?: string[],
    selection?: {
      table: string;
      ids: (string | number)[];
      related?: Record<string, (string | number)[]>;
    },
  ): Promise<T> {
    return this.withWriteLock(async () => {
      const names = new Set(tables ?? Object.values(GROUPS).flat());
      const state: FileState = {};
      const before: Record<string, Map<string, string>> = {};
      const load = (name: string) => {
        if (!before[name]) {
          names.add(name);
          state[name] = this.rows(
            name,
            selection?.table === name
              ? selection.ids
              : selection?.related?.[name],
          );
          before[name] = new Map(
            state[name].map((row) => [recordKey(row), JSON.stringify(row)]),
          );
        }
        return tableRows(state, name);
      };
      for (const name of names) load(name);
      const changes = (): RecordChange[] => {
        const result: RecordChange[] = [];
        for (const name of names) {
          const previous = before[name];
          assert(previous);
          const remaining = new Set(previous.keys());
          for (const row of tableRows(state, name)) {
            const key = recordKey(row);
            remaining.delete(key);
            const old = previous.get(key);
            if (old !== JSON.stringify(row))
              result.push({
                table: name,
                ...(old ? { before: JSON.parse(old) } : {}),
                after: row,
              });
          }
          for (const key of remaining)
            result.push({
              table: name,
              before: JSON.parse(previous.get(key) ?? "null"),
            });
        }
        return result;
      };
      const moves: FileMove[] = [];
      let result: T = await operation(state, moves);
      if (this.beforeCommit)
        result = (await this.beforeCommit({
          database: this,
          state,
          load,
          changes,
          result,
        })) as T;
      const diff: Record<
        string,
        { remove: string[]; put: [string, string][] }
      > = {};
      for (const name of names) {
        const current = new Map(
          tableRows(state, name).map((row) => [
            recordKey(row),
            JSON.stringify(row),
          ]),
        );
        const previous = before[name];
        assert(previous);
        const remove = [...previous.keys()].filter((key) => !current.has(key));
        const put = [...current].filter(
          ([key, value]) => previous.get(key) !== value,
        );
        if (remove.length || put.length) diff[name] = { remove, put };
      }
      this.assertWriteGuard();
      if (moves.length) {
        this.sqlite
          .prepare("INSERT INTO file_commits VALUES (1,?)")
          .run(JSON.stringify({ changes: diff, moves }));
        // Intent survives a crash; recovery completes moves before committing metadata.
        await this.recover();
      } else if (Object.keys(diff).length)
        this.sqlite.transaction(() => this.apply(diff))();
      return result;
    });
  }
}
