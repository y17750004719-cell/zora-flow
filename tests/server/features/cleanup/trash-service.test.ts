import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  LOCAL_USER_ID,
  LOCAL_WORKSPACE_ID,
  OPEN_PENCIL_STANDALONE_SLUG,
} from "@zora/shared";
import { afterEach, expect, it } from "vitest";
import { tableRows } from "../../../../apps/server/src/database/file-store.js";
import { insertRecord } from "../../../../apps/server/src/database/records.js";
import { closeSqlite } from "../../../../apps/server/src/database/sqlite-connection.js";
import { createTrashService } from "../../../../apps/server/src/features/cleanup/trash-service.js";
import { synchronizeAssetReferences } from "../../../../apps/server/src/features/uploads/asset-reference-service.js";
import { writeLocalAsset } from "../../../../apps/server/src/features/uploads/upload-service.js";
import { createLocalClient } from "../../../../apps/server/src/local-client.js";

const DAY = 86400_000;
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) {
    closeSqlite(join(root, "database"));
    await rm(root, { recursive: true, force: true });
  }
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "zora-trash-"));
  roots.push(root);
  const client = createLocalClient({
    dataRoot: join(root, "database"),
    localStorageRoot: join(root, "storage"),
    port: 3001,
  });
  await client.operation("bootstrap_local_viewer");
  const project = async (
    name = "Delete test",
  ): Promise<{ project: { id: string }; canvas: { id: string } }> => {
    const result = await client.operation("create_project_with_canvas_local", {
      p_user_id: LOCAL_USER_ID,
      p_workspace_id: LOCAL_WORKSPACE_ID,
      p_name: name,
      p_slug: `${name}-${Math.random()}`,
      p_description: "",
      p_canvas_name: "Main Canvas",
    });
    if (result.error || !result.data)
      throw new Error(result.error?.message ?? "Missing project");
    return result.data as { project: { id: string }; canvas: { id: string } };
  };
  const media = async (projectId: string, name = "image.png") => {
    const path = `${LOCAL_WORKSPACE_ID}/${projectId}/${name}`;
    const result = await client
      .from("asset_objects")
      .insert({
        workspace_id: LOCAL_WORKSPACE_ID,
        project_id: projectId,
        bucket: "project-assets",
        object_path: path,
      })
      .select()
      .single();
    if (result.error) throw new Error(result.error.message);
    await writeLocalAsset(
      client.localStorageRoot,
      "project-assets",
      path,
      Buffer.from(name),
    );
    return {
      ...result.data,
      file: join(client.localStorageRoot, "project-assets", path),
      marker: `oss://project-assets/${path}`,
    };
  };
  const scene = async (
    canvasId: string,
    marker: string,
    nodeIds = ["node"],
  ) => {
    const asset = client.database
      .rows("asset_objects")
      .find((row) => marker === `oss://${row.bucket}/${row.object_path}`);
    assert(asset);
    const result = await client
      .from("canvases")
      .update({
        content: {
          format: "loomic-workflow",
          version: 1,
          nodes: nodeIds.map((id) => ({
            id,
            type: "image-input",
            position: { x: 0, y: 0 },
            data: { label: "Image", assetId: asset.id },
          })),
          edges: [],
          viewport: { x: 0, y: 0, zoom: 1 },
        },
      })
      .eq("id", canvasId);
    expect(result.error).toBeNull();
  };
  return {
    root,
    client,
    project,
    media,
    scene,
    trash: createTrashService(client),
    now: Date.now(),
  };
}

it("backs up all project records and bytes, hides descendants, and restores within seven days", async () => {
  const f = await fixture();
  const { project, canvas } = await f.project();
  const asset = await f.media(project.id);
  await f.scene(canvas.id, asset.marker);
  const session = await f.client
    .from("chat_sessions")
    .insert({ canvas_id: canvas.id, title: "Chat", thread_id: "saved-thread" })
    .select()
    .single();
  if (session.error) throw new Error(session.error.message);
  const message = await f.client
    .from("chat_messages")
    .insert({
      session_id: session.data.id,
      role: "user",
      content: asset.marker,
    })
    .select()
    .single();
  expect(message.error).toBeNull();
  const threadPath = join(
    f.client.database.root,
    "agent-threads",
    createHash("sha256").update("saved-thread").digest("hex"),
    "checkpoint.json",
  );
  await mkdir(dirname(threadPath), { recursive: true });
  await writeFile(threadPath, "checkpoint");
  await f.trash.delete("projects", project.id, false, f.now);
  expect((await f.client.from("projects").select()).data).toEqual([]);
  expect((await f.client.from("canvases").select()).data).toEqual([]);
  expect((await f.client.from("chat_messages").select()).data).toEqual([]);
  expect(
    (
      await f.client.from("chat_messages").insert({
        session_id: session.data.id,
        role: "user",
        content: "late write",
      })
    ).error,
  ).toMatchObject({ code: "23503" });
  expect(await readFile(asset.file, "utf8")).toBe("image.png");
  const [backup] = await readdir(
    join(f.client.database.root, "trash", "projects"),
  );
  const folder = join(
    f.client.database.root,
    "trash",
    "projects",
    backup as string,
  );
  const metadata = JSON.parse(
    await readFile(join(folder, "metadata.json"), "utf8"),
  );
  expect(metadata.records.chat_messages).toHaveLength(1);
  expect(metadata.records.canvases).toHaveLength(1);
  expect(
    await readFile(
      join(folder, "assets", "project-assets", asset.object_path),
      "utf8",
    ),
  ).toBe("image.png");
  await f.trash.cleanup(f.now + 6 * DAY);
  expect(await readFile(asset.file, "utf8")).toBe("image.png");
  await f.trash.restore("projects", project.id, f.now + 6 * DAY);
  expect((await f.client.from("chat_messages").select()).data).toHaveLength(1);
  expect((await f.client.from("projects").select()).data).toHaveLength(1);
  expect(await readFile(threadPath, "utf8")).toBe("checkpoint");
});

it("purges due project data, queues and checkpoints while retaining cross-project media", async () => {
  const f = await fixture();
  const a = await f.project("A");
  const b = await f.project("B");
  const own = await f.media(a.project.id, "own.png");
  const shared = await f.media(a.project.id, "shared.png");
  await f.scene(a.canvas.id, own.marker);
  await f.scene(b.canvas.id, shared.marker);
  await f.client.database.transaction((state) => {
    const session = insertRecord(state, "chat_sessions", {
      canvas_id: a.canvas.id,
      title: "Chat",
      thread_id: "thread",
    });
    insertRecord(state, "chat_messages", {
      session_id: session.id,
      role: "assistant",
      content: own.marker,
    });
    insertRecord(state, "agent_runs", {
      session_id: session.id,
      thread_id: "thread",
      status: "completed",
    });
    const job = insertRecord(state, "background_jobs", {
      workspace_id: LOCAL_WORKSPACE_ID,
      project_id: a.project.id,
      canvas_id: a.canvas.id,
      session_id: session.id,
      created_by: LOCAL_USER_ID,
      queue_name: "image_generation_jobs",
      job_type: "image_generation",
      status: "succeeded",
      result: { object_path: own.object_path },
    });
    tableRows(state, "queue_messages").push({
      msg_id: 1,
      message: { job_id: job.id },
    });
  });
  const thread = join(
    f.client.database.root,
    "agent-threads",
    createHash("sha256").update("thread").digest("hex"),
  );
  await mkdir(thread, { recursive: true });
  await writeFile(join(thread, "state.json"), "state");
  await f.trash.delete("projects", a.project.id, false, f.now);
  await expect(
    f.trash.restore("projects", a.project.id, f.now + 7 * DAY),
  ).rejects.toMatchObject({ statusCode: 410 });
  await f.trash.cleanup(f.now + 7 * DAY);
  await expect(readFile(own.file)).rejects.toMatchObject({ code: "ENOENT" });
  await expect(readdir(thread)).rejects.toMatchObject({ code: "ENOENT" });
  expect(await readFile(shared.file, "utf8")).toBe("shared.png");
  const state = await f.client.database.transaction((state) => state);
  expect(state.projects).toHaveLength(1);
  for (const table of [
    "chat_sessions",
    "chat_messages",
    "agent_runs",
    "background_jobs",
    "queue_messages",
  ])
    expect(state[table]).toEqual([]);
  expect(state.asset_objects).toMatchObject([
    { id: shared.id, project_id: null },
  ]);
  expect(
    await readdir(join(f.client.database.root, "trash", "projects")),
  ).toEqual([]);
});

it("releases a file only after the last workflow node reference, and cancels deletion on undo", async () => {
  const f = await fixture();
  const { project, canvas } = await f.project();
  const asset = await f.media(project.id);
  const nodeIds = ["a", "b"];
  await f.scene(canvas.id, asset.marker, nodeIds);
  await f.scene(canvas.id, asset.marker, nodeIds.slice(1));
  expect(
    (await f.client.from("asset_references").select().eq("asset_id", asset.id))
      .data,
  ).toHaveLength(1);
  await f.scene(canvas.id, asset.marker, []);
  let stored = await f.client.database.transaction(
    (state) => tableRows(state, "asset_objects")[0],
  );
  expect(stored?.deleted_at).toBeTruthy();
  expect(
    (await f.client.from("canvases").select().single()).data?.content,
  ).toMatchObject({ nodes: [] });
  await f.scene(canvas.id, asset.marker, nodeIds);
  stored = await f.client.database.transaction(
    (state) => tableRows(state, "asset_objects")[0],
  );
  expect(stored?.deleted_at).toBeNull();
  await f.trash.cleanup(f.now + 8 * DAY);
  expect(await readFile(asset.file, "utf8")).toBe("image.png");
});

it("releases removed workflow nodes and deletes their unreferenced media", async () => {
  const f = await fixture();
  const { project, canvas } = await f.project();
  const asset = await f.media(project.id);
  await f.scene(canvas.id, asset.marker);
  await f.scene(canvas.id, asset.marker, []);
  expect(
    (await f.client.from("asset_references").select().eq("asset_id", asset.id))
      .data,
  ).toEqual([]);
  await f.trash.cleanup(f.now + 8 * DAY);
  await expect(readFile(asset.file)).rejects.toMatchObject({ code: "ENOENT" });
});

it("backs up and deletes unregistered canvas files and preserves the project primary canvas", async () => {
  const f = await fixture();
  const { project, canvas } = await f.project();
  const path = `${LOCAL_WORKSPACE_ID}/canvas-files/${canvas.id}/legacy.png`;
  await writeLocalAsset(
    f.client.localStorageRoot,
    "project-assets",
    path,
    Buffer.from("legacy"),
  );
  await f.trash.delete("canvases", canvas.id, false, f.now);
  const replacement = await f.client.from("canvases").select();
  expect(replacement.data).toHaveLength(1);
  expect(replacement.data?.[0]).toMatchObject({
    project_id: project.id,
    is_primary: true,
  });
  await f.trash.restore("canvases", canvas.id, f.now + DAY);
  expect(
    (await f.client.from("canvases").select().eq("is_primary", true)).data,
  ).toHaveLength(1);
  expect(
    (await f.client.from("canvases").select().eq("is_primary", true)).data?.[0]
      ?.id,
  ).toBe(canvas.id);
  await f.trash.delete("canvases", canvas.id, true, f.now + DAY);
  await expect(
    readFile(join(f.client.localStorageRoot, "project-assets", path)),
  ).rejects.toMatchObject({ code: "ENOENT" });
  expect((await f.client.from("projects").select()).data).toHaveLength(1);
});

it("retains chat attachments through the grace period and preserves files used by another message", async () => {
  const f = await fixture();
  const { project, canvas } = await f.project();
  const asset = await f.media(project.id);
  const session = await f.client
    .from("chat_sessions")
    .insert({ canvas_id: canvas.id, title: "Chat" })
    .select()
    .single();
  if (session.error) throw new Error(session.error.message);
  const messages = await f.client
    .from("chat_messages")
    .insert(
      [1, 2].map(() => ({
        session_id: session.data.id,
        role: "user",
        content: `http://localhost:3001/api/uploads/${asset.id}/file`,
      })),
    )
    .select();
  if (messages.error) throw new Error(messages.error.message);
  await f.trash.delete(
    "chat_messages",
    messages.data[0]?.id as string,
    false,
    f.now,
  );
  await f.trash.cleanup(f.now + 7 * DAY);
  expect(await readFile(asset.file, "utf8")).toBe("image.png");
  await f.trash.delete("chat_sessions", session.data.id, true, f.now + 8 * DAY);
  await expect(readFile(asset.file)).rejects.toMatchObject({ code: "ENOENT" });
});

it("protects Agent run, checkpoint and agent store references", async () => {
  const f = await fixture();
  const { project, canvas } = await f.project();
  const asset = await f.media(project.id);
  await f.client.database.transaction((state) => {
    const session = insertRecord(state, "chat_sessions", {
      canvas_id: canvas.id,
      title: "Chat",
      thread_id: "thread",
    });
    insertRecord(state, "chat_messages", {
      session_id: session.id,
      role: "assistant",
      content: asset.marker,
    });
    insertRecord(state, "agent_runs", {
      session_id: session.id,
      thread_id: "thread",
      status: "completed",
      result: asset.marker,
    });
    const job = insertRecord(state, "background_jobs", {
      workspace_id: LOCAL_WORKSPACE_ID,
      project_id: project.id,
      canvas_id: canvas.id,
      session_id: session.id,
      created_by: LOCAL_USER_ID,
      queue_name: "image_generation_jobs",
      job_type: "image_generation",
      status: "succeeded",
    });
    tableRows(state, "queue_messages").push({
      msg_id: 1,
      message: { job_id: job.id },
    });
    tableRows(state, "agent_store").push({
      namespace: ["thread"],
      key: "image",
      value: { assetId: asset.id },
    });
    tableRows(state, "checkpoint_assets").push({
      id: "thread:thread",
      thread_id: "thread",
      values: [asset.marker],
    });
    synchronizeAssetReferences(state);
  });
  const threadPath = join(
    f.client.database.root,
    "agent-threads",
    createHash("sha256").update("thread").digest("hex"),
  );
  await mkdir(threadPath, { recursive: true });
  await writeFile(join(threadPath, "checkpoint.json"), "checkpoint");
  await expect(f.trash.deleteAsset(asset.id)).rejects.toMatchObject({
    statusCode: 409,
  });
  const refs = await f.client
    .from("asset_references")
    .select()
    .eq("asset_id", asset.id);
  expect(refs.data?.map((r) => r.reference_type)).toEqual(
    expect.arrayContaining(["agent_run", "agent_store"]),
  );
  await f.trash.delete("projects", project.id, true, f.now);
  await expect(readFile(asset.file)).rejects.toMatchObject({ code: "ENOENT" });
  const state = await f.client.database.transaction((state) => state);
  expect(state.projects).toEqual([]);
  expect(state.canvases).toEqual([]);
  expect(state.chat_sessions).toEqual([]);
  expect(state.chat_messages).toEqual([]);
  expect(state.agent_runs).toEqual([]);
  expect(state.background_jobs).toEqual([]);
  expect(state.queue_messages).toEqual([]);
  expect(state.agent_store).toEqual([]);
  expect(state.checkpoint_assets).toEqual([]);
  expect(state.asset_objects).toEqual([]);
  expect(state.assets).toEqual([]);
  expect(state.asset_references).toEqual([]);
  await expect(
    readFile(join(threadPath, "checkpoint.json")),
  ).rejects.toMatchObject({
    code: "ENOENT",
  });
  expect(
    await readdir(join(f.client.database.root, "trash", "projects")),
  ).toEqual([]);
});

it("keeps shared thread checkpoints, store and media references until the last session is deleted", async () => {
  const f = await fixture();
  const { project, canvas } = await f.project();
  const asset = await f.media(project.id);
  let sessionId = "";
  await f.client.database.transaction((state) => {
    const session = insertRecord(state, "chat_sessions", {
      canvas_id: canvas.id,
      thread_id: "shared-thread",
    });
    sessionId = String(session.id);
    insertRecord(state, "chat_sessions", {
      canvas_id: canvas.id,
      thread_id: "shared-thread",
    });
    tableRows(state, "agent_store").push({
      namespace: ["shared-thread"],
      key: "image",
      value: { assetId: asset.id },
    });
    tableRows(state, "agent_checkpoints").push({
      id: "checkpoint",
      thread_id: "shared-thread",
      checkpoint_ns: "",
      checkpoint_id: "one",
      snapshot: { writes: {} },
    });
    tableRows(state, "checkpoint_assets").push({
      id: "checkpoint",
      thread_id: "shared-thread",
      values: [asset.marker],
    });
    synchronizeAssetReferences(state);
  });
  await f.trash.delete("chat_sessions", sessionId, true, f.now);
  expect(f.client.database.rows("agent_checkpoints")).toHaveLength(1);
  expect(f.client.database.rows("agent_store")).toHaveLength(1);
  expect(f.client.database.rows("checkpoint_assets")).toHaveLength(1);
  await expect(f.trash.deleteAsset(asset.id)).rejects.toMatchObject({
    statusCode: 409,
  });
  expect(await readFile(asset.file, "utf8")).toBe("image.png");
});

it("marks old orphaned uploads, waits seven days, and expires backups after thirty days", async () => {
  const f = await fixture();
  const { project } = await f.project();
  const asset = await f.media(project.id);
  const oldProjectBackup = join(
    f.client.database.root,
    "trash",
    "projects",
    "old-project",
  );
  await mkdir(oldProjectBackup, { recursive: true });
  await writeFile(
    join(oldProjectBackup, "metadata.json"),
    JSON.stringify({
      deletedAt: new Date(f.now).toISOString(),
      purgeAfter: new Date(f.now + 30 * DAY).toISOString(),
    }),
  );
  await f.client
    .from("asset_objects")
    .update({ created_at: new Date(f.now - 2 * DAY).toISOString() })
    .eq("id", asset.id);
  await f.trash.cleanup(f.now);
  expect(await readFile(asset.file, "utf8")).toBe("image.png");
  await f.trash.cleanup(f.now + 7 * DAY);
  await expect(readFile(asset.file)).rejects.toMatchObject({ code: "ENOENT" });
  expect(
    await readdir(join(f.client.database.root, "trash", "projects")),
  ).toEqual([]);
  const folder = join(f.client.database.root, "trash", "asset_objects");
  expect(await readdir(folder)).toHaveLength(1);
  await f.trash.cleanup(f.now + 38 * DAY);
  expect(await readdir(folder)).toEqual([]);
});

it("reports backup failure without hiding a project or deleting any bytes", async () => {
  const f = await fixture();
  const { project } = await f.project();
  const asset = await f.media(project.id);
  await writeFile(join(f.client.database.root, "trash"), "not a directory");
  await expect(f.trash.delete("projects", project.id, true)).rejects.toThrow();
  expect((await f.client.from("projects").select()).data).toHaveLength(1);
  expect(await readFile(asset.file, "utf8")).toBe("image.png");
});

it("blocks deletion during active generation and Agent runs", async () => {
  const f = await fixture();
  const { project, canvas } = await f.project();
  await f.client.database.transaction((state) => {
    const session = insertRecord(state, "chat_sessions", {
      canvas_id: canvas.id,
      title: "Chat",
    });
    insertRecord(state, "agent_runs", {
      session_id: session.id,
      thread_id: "thread",
      status: "running",
    });
  });
  await expect(f.trash.delete("projects", project.id)).rejects.toMatchObject({
    statusCode: 409,
  });
  expect((await f.client.from("projects").select()).data).toHaveLength(1);
});

it("fails closed on symlinks and unsafe media paths", async () => {
  const f = await fixture();
  const { project } = await f.project();
  const asset = await f.media(project.id);
  await rm(asset.file);
  const outside = join(f.root, "outside");
  await writeFile(outside, "keep");
  await symlink(outside, asset.file);
  await expect(f.trash.delete("projects", project.id, true)).rejects.toThrow(
    "symbolic",
  );
  expect(await readFile(outside, "utf8")).toBe("keep");
  expect((await f.client.from("projects").select()).data).toHaveLength(1);
  await rm(asset.file);
  await f.client.database.transaction((state) => {
    const row = tableRows(state, "asset_objects")[0];
    if (row) row.object_path = "../outside";
  });
  await expect(f.trash.delete("projects", project.id, true)).rejects.toThrow(
    "Invalid deletion path",
  );
  expect(await readFile(outside, "utf8")).toBe("keep");
});

it("requires restoring parents before restoring a deleted child", async () => {
  const f = await fixture();
  const { project, canvas } = await f.project();
  await f.trash.delete("canvases", canvas.id, false, f.now);
  await f.trash.delete("projects", project.id, false, f.now);
  await expect(
    f.trash.restore("canvases", canvas.id, f.now + DAY),
  ).rejects.toMatchObject({ statusCode: 409 });
  await f.trash.restore("projects", project.id, f.now + DAY);
  await f.trash.restore("canvases", canvas.id, f.now + DAY);
});

it("keeps bot project data during recovery and removes it on permanent purge", async () => {
  const f = await fixture();
  const project = await f.project("Bot memory cleanup");
  const folder = join(
    f.client.database.root,
    "bot",
    "projects",
    project.canvas.id,
  );
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "MEMORY.md"), "private project memory");
  await f.trash.delete("projects", project.project.id, false, f.now);
  expect(await readFile(join(folder, "MEMORY.md"), "utf8")).toBe(
    "private project memory",
  );
  await f.trash.cleanup(f.now + 7 * DAY);
  await expect(readFile(join(folder, "MEMORY.md"))).rejects.toMatchObject({
    code: "ENOENT",
  });
});

it.each([false, true])(
  "moves legacy design documents and their assets before deleting a project (permanent: %s)",
  async (permanent) => {
    const { client, project, media, trash, now } = await fixture();
    const { project: canvasProject } = await project();
    const source = await media(canvasProject.id, "legacy.fig");
    const preview = await media(canvasProject.id, "legacy.png");
    const docId = await client.database.transaction(
      (state) =>
        insertRecord(state, "design_documents", {
          workspace_id: LOCAL_WORKSPACE_ID,
          project_id: canvasProject.id,
          app_id: "open-pencil",
          title: "Legacy design",
          editor_version: "v0.19.0",
          source_asset_id: source.id,
          preview_asset_id: preview.id,
          created_by: LOCAL_USER_ID,
        }).id,
    );
    await trash.delete("projects", canvasProject.id, permanent, now);
    const studio = client.database
      .rows("projects")
      .find((row) => row.slug === OPEN_PENCIL_STANDALONE_SLUG);
    assert(studio);
    expect(
      client.database.rows("design_documents", [String(docId)])[0]?.project_id,
    ).toBe(studio.id);
    for (const asset of [source, preview]) {
      expect(
        client.database.rows("asset_objects", [asset.id])[0]?.project_id,
      ).toBe(studio.id);
      expect(await readFile(asset.file, "utf8")).toBe(
        asset.file.split("/").at(-1),
      );
    }
    await expect(
      trash.delete("projects", String(studio.id), true),
    ).rejects.toMatchObject({ statusCode: 409 });
  },
);
