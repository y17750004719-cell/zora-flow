import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LOCAL_USER_ID, LOCAL_WORKSPACE_ID } from "@zora/shared";
import { afterEach, expect, it, vi } from "vitest";
import { FileDatabase } from "../../../../apps/server/src/database/file-store.js";
import { closeSqlite } from "../../../../apps/server/src/database/sqlite-connection.js";
import { MediaPersistenceService } from "../../../../apps/server/src/features/uploads/media-persistence-service.js";
import { createUploadService } from "../../../../apps/server/src/features/uploads/upload-service.js";
import { createLocalClient } from "../../../../apps/server/src/local-client.js";
import { ONE_PIXEL_PNG_URL } from "../../helpers/provider-fixtures.js";

const roots: string[] = [];
const image = ONE_PIXEL_PNG_URL;
afterEach(async () => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) {
    closeSqlite(root);
    await rm(root, { recursive: true, force: true });
  }
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "zora-media-policy-"));
  roots.push(root);
  const env = {
    dataRoot: root,
    localStorageRoot: join(root, "storage"),
    port: 4001,
  };
  const client = createLocalClient(env);
  await client.operation("bootstrap_local_viewer");
  const project = await client.operation("create_project_with_canvas_local", {
    p_user_id: LOCAL_USER_ID,
    p_workspace_id: LOCAL_WORKSPACE_ID,
    p_name: "Media",
    p_slug: "media",
  });
  assert(project.data);
  const canvasId = (project.data as { canvas: { id: string } }).canvas.id;
  const session = await client
    .from("chat_sessions")
    .insert({ canvas_id: canvasId })
    .select("id")
    .single();
  assert(session.data);
  const sessionId = session.data.id;
  const message = (id: string, content = image) =>
    client
      .from("chat_messages")
      .insert({ id, session_id: sessionId, role: "user", content })
      .select("*")
      .single();
  return {
    root,
    env,
    client,
    db: client.database,
    canvasId,
    sessionId,
    message,
  };
}

it("uses the injected port for inline images and normal uploads", async () => {
  const f = await fixture();
  const result = await f.message("one");
  expect(result.error).toBeNull();
  expect(result.data?.content).toMatch(
    /^http:\/\/localhost:4001\/api\/uploads\//,
  );
  const upload = createUploadService({
    createUserClient: () => f.client,
    localStorageRoot: f.env.localStorageRoot,
    localBaseUrl: "http://localhost:4001",
  });
  const saved = await upload.uploadFile(
    { id: LOCAL_USER_ID, accessToken: "local", email: "", userMetadata: {} },
    {
      workspaceId: LOCAL_WORKSPACE_ID,
      bucket: "project-assets",
      fileName: "image.png",
      mimeType: "image/png",
      fileBuffer: Buffer.from(image.split(",")[1] ?? "", "base64"),
    },
  );
  expect(saved.url).toBe(result.data?.content);
});

it("updates only changed document references and protects assets shared by other messages", async () => {
  const f = await fixture();
  await f.message("one");
  await f.message("two");
  const before = f.db
    .rows("asset_references")
    .find((ref) => ref.reference_id === "two");
  const rows = vi.spyOn(f.db, "rows");
  expect(
    (
      await f.client
        .from("chat_messages")
        .update({ content: "removed" })
        .eq("id", "one")
    ).error,
  ).toBeNull();
  for (const table of [
    "agent_runs",
    "background_jobs",
    "agent_store",
    "checkpoint_assets",
  ]) {
    expect(rows.mock.calls.map(([loaded]) => loaded)).not.toContain(table);
  }
  expect(rows).toHaveBeenCalledWith("chat_messages", ["one"]);
  const references = f.db.rows("asset_references");
  expect(references).toEqual([before]);
  expect(f.db.rows("asset_objects")[0]?.deleted_at).toBeNull();
  expect(
    (await f.client.from("chat_messages").delete().eq("id", "two")).error,
  ).toBeNull();
  expect(f.db.rows("asset_references")).toEqual([]);
  expect(f.db.rows("asset_objects")[0]?.delete_scheduled_at).toEqual(
    expect.any(String),
  );
});

it("scopes updates by ID while preserving filters, unrelated records and reference validation", async () => {
  const f = await fixture();
  await f.message("one", "first");
  await f.message("two", "second");
  const rows = vi.spyOn(f.db, "rows");
  const updated = await f.client
    .from("chat_messages")
    .update({ content: "changed" })
    .in("id", ["one", "absent"])
    .eq("role", "user")
    .select("id,content");
  expect(updated.error).toBeNull();
  expect(updated.data).toEqual([{ id: "one", content: "changed" }]);
  expect(rows).toHaveBeenCalledWith("chat_messages", ["one", "absent"]);
  expect(f.db.rows("chat_messages").map((row) => row.content)).toEqual([
    "changed",
    "second",
  ]);
  expect(
    (
      await f.client
        .from("chat_messages")
        .update({ content: "ignored" })
        .in("id", [])
    ).count,
  ).toBe(0);
  expect(
    (
      await f.client
        .from("chat_messages")
        .update({ content: "ignored" })
        .eq("id", "one")
        .eq("role", "assistant")
    ).count,
  ).toBe(0);
  const invalid = await f.client
    .from("chat_messages")
    .update({ session_id: "missing-session" })
    .eq("id", "one");
  expect(invalid.error?.code).toBe("23503");
  expect(f.db.rows("chat_messages")[0]?.session_id).toBe(f.sessionId);
  await f.db.transaction(
    (state) => {
      const project = state.projects?.[0];
      if (project) project.archived_at = new Date().toISOString();
    },
    ["projects"],
  );
  expect(
    (
      await f.client
        .from("chat_messages")
        .update({ content: "hidden" })
        .eq("id", "one")
    ).count,
  ).toBe(0);
  expect(f.db.rows("chat_messages")[0]?.content).toBe("changed");
});

it("checks key changes against records outside the update selection", async () => {
  const f = await fixture();
  await f.message("one", "first");
  await f.message("two", "second");
  const duplicateId = await f.client
    .from("chat_messages")
    .update({ id: "two" })
    .eq("id", "one");
  expect(duplicateId.error?.code).toBe("23505");
  const project = f.db.rows("projects")[0];
  assert(project);
  const other = await f.client.from("projects").insert({
    workspace_id: LOCAL_WORKSPACE_ID,
    name: "Other",
    slug: "other",
  });
  expect(other.error).toBeNull();
  const duplicateSlug = await f.client
    .from("projects")
    .update({ slug: "other" })
    .eq("id", project.id);
  expect(duplicateSlug.error?.code).toBe("23505");
  expect(f.db.rows("chat_messages").map((row) => row.id)).toEqual([
    "one",
    "two",
  ]);
  expect(f.db.rows("projects")[0]?.slug).toBe(project.slug);
});

it("preserves bulk updates beyond SQLite's bound-parameter limit", async () => {
  const f = await fixture();
  await f.message("one", "first");
  await f.message("two", "second");
  const updated = await f.client
    .from("chat_messages")
    .update({ content: "bulk update" })
    .in("id", [
      "one",
      ...Array.from({ length: 33_000 }, (_, index) => `absent-${index}`),
    ]);
  expect(updated.error).toBeNull();
  expect(updated.count).toBe(1);
  expect(f.db.rows("chat_messages").map((row) => row.content)).toEqual([
    "bulk update",
    "second",
  ]);
});

it("retains the full table for records that reference another row in the same table", async () => {
  const f = await fixture();
  const created = await f.client.from("assets").insert([
    {
      id: "parent",
      workspace_id: LOCAL_WORKSPACE_ID,
      url: "https://example.test/parent.png",
    },
    {
      id: "child",
      workspace_id: LOCAL_WORKSPACE_ID,
      url: "https://example.test/child.png",
      parent_asset_id: "parent",
    },
  ]);
  expect(created.error).toBeNull();
  const updated = await f.client
    .from("assets")
    .update({ title: "Updated child" })
    .eq("id", "child")
    .select("title")
    .single();
  expect(updated.error).toBeNull();
  expect(updated.data?.title).toBe("Updated child");
  expect(f.db.rows("assets")).toHaveLength(2);
});

it("rolls back source data and references together if preparation fails", async () => {
  const f = await fixture();
  const policy = new MediaPersistenceService("http://localhost:4001");
  const failing = new FileDatabase(
    f.root,
    f.env.localStorageRoot,
    async (context) => {
      await policy.prepare(context);
      throw new Error("injected failure after reference preparation");
    },
  );
  await expect(
    failing.transaction(
      (state) => {
        state.chat_messages?.push({ id: "failed", content: image });
      },
      ["chat_messages"],
    ),
  ).rejects.toThrow("injected failure");
  expect(f.db.rows("chat_messages")).toEqual([]);
  expect(f.db.rows("asset_objects")).toEqual([]);
  expect(f.db.rows("asset_references")).toEqual([]);
  expect((await f.message("retry")).error).toBeNull();
  expect(f.db.rows("asset_references")).toHaveLength(1);
});

it("repairs legacy data at startup and preserves existing absolute URLs", async () => {
  const f = await fixture();
  const raw = new FileDatabase(f.root, f.env.localStorageRoot);
  await raw.transaction(
    (state) => {
      state.chat_messages?.push({
        id: "legacy",
        session_id: f.sessionId,
        role: "user",
        content: image,
      });
    },
    ["chat_messages"],
  );
  const service = new MediaPersistenceService("http://localhost:4001");
  await service.synchronizeAll(f.db);
  expect(f.db.rows("chat_messages")[0]?.content).toContain("localhost:4001");
  expect(f.db.rows("asset_references")).toHaveLength(1);
  expect(
    (
      await f.client
        .from("chat_messages")
        .update({ content: "http://localhost:3001/api/uploads/old-id/file" })
        .eq("id", "legacy")
    ).error,
  ).toBeNull();
  await service.synchronizeAll(f.db);
  expect(f.db.rows("chat_messages")[0]?.content).toBe(
    "http://localhost:3001/api/uploads/old-id/file",
  );
});

it("registers references when asset metadata arrives after a document URL", async () => {
  const f = await fixture();
  await f.message("late", "http://localhost:4001/api/uploads/late-asset/file");
  const result = await f.client.from("asset_objects").insert({
    id: "late-asset",
    workspace_id: LOCAL_WORKSPACE_ID,
    bucket: "project-assets",
    object_path: `${LOCAL_WORKSPACE_ID}/late.png`,
  });
  expect(result.error).toBeNull();
  expect(f.db.rows("asset_references")).toEqual([
    expect.objectContaining({ asset_id: "late-asset", reference_id: "late" }),
  ]);
});

it("replays source changes, references and file moves after a writer is killed at durable intent", async () => {
  const f = await fixture();
  const source = join(f.root, "staged");
  const destination = join(f.root, "finished");
  await writeFile(source, "preserved");
  const module = new URL(
    "../../../../apps/server/src/local-client.ts",
    import.meta.url,
  ).href;
  const code = `import { createLocalClient } from ${JSON.stringify(module)};
const db = createLocalClient(JSON.parse(process.argv[1])).database;
const recover = db.recover.bind(db);
db.recover = async () => { if (db.sqlite.prepare("SELECT 1 FROM file_commits").get()) { process.stdout.write("intent"); await new Promise(() => setInterval(() => {}, 1000)); } return recover(); };
await db.transaction((state, moves) => { state.chat_messages.push({ id: "crashed", content: ${JSON.stringify(image)} }); moves.push({source: process.argv[2], destination: process.argv[3]}); }, ["chat_messages"]);`;
  const child = spawn(
    process.execPath,
    [
      "--import",
      "tsx",
      "--input-type=module",
      "-e",
      code,
      JSON.stringify(f.env),
      source,
      destination,
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  try {
    await once(child.stdout, "data");
    const exited = once(child, "exit");
    child.kill("SIGKILL");
    await exited;
    const stale = new Date(Date.now() - 60_000);
    await utimes(join(f.root, ".database.lock"), stale, stale);
    await f.db.ready();
    expect(await readFile(destination, "utf8")).toBe("preserved");
    expect(f.db.rows("chat_messages")).toEqual([
      expect.objectContaining({
        id: "crashed",
        content: expect.stringContaining("localhost:4001"),
      }),
    ]);
    expect(f.db.rows("asset_references")).toEqual([
      expect.objectContaining({ reference_id: "crashed" }),
    ]);
    expect(
      f.db.sqlite.prepare("SELECT count(*) AS count FROM file_commits").get(),
    ).toEqual({ count: 0 });
  } finally {
    if (child.exitCode === null && child.signalCode === null)
      child.kill("SIGKILL");
  }
}, 15_000);
