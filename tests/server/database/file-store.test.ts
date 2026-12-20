import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import lockfile from "proper-lockfile";
import { afterEach, expect, it, vi } from "vitest";
import { tableRows } from "../../../apps/server/src/database/file-store.js";
import { FileDatabase } from "../../../apps/server/src/database/file-store.js";
import { closeSqlite } from "../../../apps/server/src/database/sqlite-connection.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) {
    closeSqlite(root);
    await rm(root, { recursive: true, force: true });
  }
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "zora-file-db-"));
  roots.push(root);
  return new FileDatabase(root);
}

it("closes only the requested database and reopens it without losing data", async () => {
  const first = await fixture();
  const second = await fixture();
  await first.transaction(
    (state) => tableRows(state, "profiles").push({ id: "saved" }),
    ["profiles"],
  );
  const connection = first.sqlite;
  const otherConnection = second.sqlite;
  closeSqlite(first.root);
  expect(connection.open).toBe(false);
  expect(otherConnection.open).toBe(true);
  expect(first.rows("profiles")).toEqual([{ id: "saved" }]);
  expect(first.sqlite).not.toBe(connection);
});

it("queues local writers across database instances and releases the queue after failure", async () => {
  const db = await fixture();
  await db.transaction(
    (state) => tableRows(state, "profiles").push({ id: "counter", count: 0 }),
    ["profiles"],
  );
  const acquire = lockfile.lock.bind(lockfile);
  let held = false;
  const lock = vi
    .spyOn(lockfile, "lock")
    .mockImplementation(async (file, options) => {
      expect(held, "local writers must not compete for the file lock").toBe(
        false,
      );
      held = true;
      const release = await acquire(file, options);
      return async () => {
        await release();
        held = false;
      };
    });
  try {
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, (_, index) =>
        new FileDatabase(db.root).transaction(
          (state) => {
            if (index === 0) throw new Error("injected failure");
            const counter = tableRows(state, "profiles")[0];
            if (counter) counter.count = Number(counter.count) + 1;
          },
          ["profiles"],
        ),
      ),
    );
    expect(results.map((result) => result.status)).toEqual([
      "rejected",
      ...Array(9).fill("fulfilled"),
    ]);
    expect(db.rows("profiles")).toEqual([{ id: "counter", count: 9 }]);
    await db.withWriteLock(() => undefined);
    expect(lock).toHaveBeenCalledTimes(11);
  } finally {
    lock.mockRestore();
  }
});

it("recovers a lock left by a killed writer before exhausting startup retries", async () => {
  const db = await fixture();
  const source = new URL(
    "../../../apps/server/src/database/file-store.ts",
    import.meta.url,
  ).href;
  const code = `import { FileDatabase } from ${JSON.stringify(source)}; await new FileDatabase(process.argv[1]).transaction(async () => { process.stdout.write("locked"); await new Promise(() => setInterval(() => {}, 1000)); }, ["profiles"]);`;
  const child = spawn(
    process.execPath,
    ["--import", "tsx", "--input-type=module", "-e", code, db.root],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  try {
    await once(child.stdout, "data");
    const exited = once(child, "exit");
    child.kill("SIGKILL");
    await exited;
    expect(await db.transaction(() => "recovered", ["profiles"])).toBe(
      "recovered",
    );
  } finally {
    if (child.exitCode === null && child.signalCode === null)
      child.kill("SIGKILL");
  }
}, 45_000);

it("rolls back failed multi-table changes and replays an interrupted commit", async () => {
  const db = await fixture();
  await expect(
    db.transaction((state) => {
      tableRows(state, "profiles").push({ id: "uncommitted" });
      throw new Error("stop");
    }),
  ).rejects.toThrow("stop");
  expect(await db.transaction((state) => state.profiles)).toEqual([]);
  db.sqlite.prepare("INSERT INTO file_commits VALUES (1,?)").run(
    JSON.stringify({
      moves: [],
      changes: {
        profiles: {
          remove: [],
          put: [["committed", JSON.stringify({ id: "committed" })]],
        },
        projects: {
          remove: [],
          put: [["project-1", JSON.stringify({ id: "project-1" })]],
        },
      },
    }),
  );
  const restored = await new FileDatabase(db.root).transaction((state) => ({
    profiles: state.profiles,
    projects: state.projects,
  }));
  expect(restored).toEqual({
    profiles: [{ id: "committed" }],
    projects: [{ id: "project-1" }],
  });
});

it("ignores retired JSON files and preserves their bytes", async () => {
  const db = await fixture();
  await writeFile(join(db.root, "projects.json"), "{broken");
  await expect(db.transaction(() => undefined)).resolves.toBeUndefined();
  expect(await readFile(join(db.root, "projects.json"), "utf8")).toBe(
    "{broken",
  );
});

it("serializes read-modify-write transactions in separate processes", async () => {
  const db = await fixture();
  await db.transaction((state) => {
    state.profiles = [{ counter: 0 }];
  });
  const source = new URL(
    "../../../apps/server/src/database/file-store.ts",
    import.meta.url,
  ).href;
  const code = `import { FileDatabase } from ${JSON.stringify(source)}; const db = new FileDatabase(process.argv[1]); for (let i=0;i<10;i++) await db.transaction(s => { s.profiles[0].counter++; }, ["profiles"]);`;
  await Promise.all(
    Array.from({ length: 3 }, () =>
      promisify(execFile)(process.execPath, [
        "--import",
        "tsx",
        "--input-type=module",
        "-e",
        code,
        db.root,
      ]),
    ),
  );
  expect(
    await db.transaction((state) => tableRows(state, "profiles")[0]?.counter),
  ).toBe(30);
}, 30_000);
