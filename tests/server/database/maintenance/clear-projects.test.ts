import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { FileDatabase } from "../../../../apps/server/src/database/file-store.js";
import { clearProjectData } from "../../../../apps/server/src/database/maintenance/clear-projects.js";
import { closeSqlite } from "../../../../apps/server/src/database/sqlite-connection.js";

const roots: string[] = [];
afterEach(async () => {
  closeSqlite();
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
    await rm(`${root}-backups`, { recursive: true, force: true });
  }
});

it("backs up project bytes, clears the project graph, and preserves settings, global memory and unrelated jobs", async () => {
  const root = await mkdtemp(join(tmpdir(), "zora-clear-projects-"));
  roots.push(root);
  const storage = join(root, "storage");
  const db = new FileDatabase(root, storage);
  await db.transaction((state) => {
    state.profiles = [{ id: "user" }];
    state.workspaces = [{ id: "workspace", owner_user_id: "user" }];
    state.workspace_settings = [
      { workspace_id: "workspace", settings: { model: "keep" } },
    ];
    state.projects = [{ id: "project", workspace_id: "workspace" }];
    state.canvases = [{ id: "canvas", project_id: "project" }];
    state.chat_sessions = [
      { id: "session", canvas_id: "canvas", thread_id: "thread" },
    ];
    state.chat_messages = [{ id: "message", session_id: "session" }];
    state.background_jobs = [
      { id: "job", canvas_id: "canvas" },
      { id: "global-job" },
    ];
    state.queue_messages = [
      { msg_id: 1, message: { job_id: "job" } },
      { msg_id: 2, message: { job_id: "global-job" } },
    ];
    state.agent_store = [
      {
        namespace: ["projects", "canvas", "workspace-skills"],
        key: "project",
        value: "discard",
      },
      { namespace: ["threads", "thread"], key: "session", value: "discard" },
      { namespace: ["global"], key: "preferences", value: "keep" },
    ];
    state.asset_objects = [
      { id: "asset", bucket: "project-assets", object_path: "image.png" },
    ];
  });
  const keep = ["profiles", "workspaces", "workspace_settings"].map((table) =>
    db.rows(table),
  );
  await mkdir(join(storage, "project-assets"), { recursive: true });
  await writeFile(join(storage, "project-assets/image.png"), "pixels");
  await writeFile(join(root, "provider_connections.json"), "keep providers");
  await writeFile(join(root, ".env"), "keep keys");
  const result = await clearProjectData(root, storage);
  expect(result.removed.projects).toBe(1);
  expect(
    await readFile(
      join(result.backup, "data/storage/project-assets/image.png"),
      "utf8",
    ),
  ).toBe("pixels");
  expect(await readFile(join(root, "provider_connections.json"), "utf8")).toBe(
    "keep providers",
  );
  expect(await readFile(join(root, ".env"), "utf8")).toBe("keep keys");
  expect(
    ["profiles", "workspaces", "workspace_settings"].map((table) =>
      db.rows(table),
    ),
  ).toEqual(keep);
  for (const table of [
    "projects",
    "canvases",
    "chat_sessions",
    "chat_messages",
    "asset_objects",
  ])
    expect(db.rows(table)).toEqual([]);
  expect(db.rows("agent_store")).toEqual([
    { namespace: ["global"], key: "preferences", value: "keep" },
  ]);
  expect(db.rows("background_jobs")).toEqual([{ id: "global-job" }]);
  expect(db.rows("queue_messages")).toEqual([
    { msg_id: 2, message: { job_id: "global-job" } },
  ]);
  await expect(
    readFile(join(storage, "project-assets/image.png")),
  ).rejects.toMatchObject({ code: "ENOENT" });
});

it("refuses media symlinks before deleting records or files", async () => {
  const root = await mkdtemp(join(tmpdir(), "zora-clear-projects-"));
  roots.push(root);
  const storage = join(root, "storage");
  await mkdir(storage);
  const db = new FileDatabase(root, storage);
  await db.transaction((state) => {
    state.projects = [{ id: "keep" }];
  });
  await symlink(tmpdir(), join(storage, "project-assets"));
  await expect(clearProjectData(root, storage)).rejects.toThrow(
    "symbolic link",
  );
  expect(db.rows("projects")).toEqual([{ id: "keep" }]);
});
