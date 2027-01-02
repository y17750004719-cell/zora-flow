import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { LOCAL_USER_ID, LOCAL_WORKSPACE_ID } from "@zora/shared";
import { expect, it } from "vitest";
import { closeSqlite } from "../../../apps/server/src/database/sqlite-connection.js";
import { openPencilNativeTools } from "../../../apps/server/src/features/editors/open-pencil-agent-engine.js";
import { createOpenPencilDocumentService } from "../../../apps/server/src/features/editors/open-pencil-document-service.js";
import { OpenPencilSessionManager } from "../../../apps/server/src/features/editors/open-pencil-session-manager.js";
import { createLocalClient } from "../../../apps/server/src/local-client.js";

const integration = fileURLToPath(
  new URL("../../../integrations/open-pencil/", import.meta.url),
);
const jsx =
  '<Frame name="海报" w={640} h={480} bg="#13233a"><Text name="标题" x={40} y={50} color="#ffffff" font="Noto Sans SC" size={45}>设计测试</Text></Frame>';

function definition(name: string) {
  const entry = openPencilNativeTools.find((tool) => tool.name === name);
  if (!entry) throw new Error(`Missing tool ${name}`);
  return entry;
}

it("coalesces writes, preserves dirty drafts for conflict copies, and rolls back a conflicting batch", async () => {
  const root = await mkdtemp(join(tmpdir(), "zora-design-session-"));
  const client = createLocalClient({
    dataRoot: root,
    localStorageRoot: join(root, "storage"),
    port: 43131,
  });
  const sessions: OpenPencilSessionManager[] = [];
  try {
    await client.operation("bootstrap_local_viewer");
    const created = await client.operation("create_project_with_canvas_local", {
      p_user_id: LOCAL_USER_ID,
      p_workspace_id: LOCAL_WORKSPACE_ID,
      p_name: "Design",
      p_slug: "design",
    });
    expect(created.error).toBeNull();
    const { canvas } = created.data as { canvas: { id: string } };
    const service = createOpenPencilDocumentService(
      client.database,
      integration,
      (error) => {
        throw error;
      },
    );
    const updates: string[] = [];
    const startSession = (signal = new AbortController().signal) => {
      const session = new OpenPencilSessionManager(
        service,
        integration,
        LOCAL_USER_ID,
        { canvasId: canvas.id, runId: randomUUID() },
        signal,
        undefined,
        (document) => updates.push(`${document.id}:${document.revision}`),
      );
      sessions.push(session);
      return session;
    };
    const initial = startSession();
    const first = await initial.createDocument("竖版");
    const other = await initial.createDocument("系列");
    await initial.execute(definition("render"), first.id, { jsx });
    const [title] = (
      await initial.execute(definition("find_nodes"), first.id, {
        name: "标题",
      })
    ).nodes as { id: string }[];
    await initial.execute(definition("set_text"), first.id, {
      id: title?.id,
      text: "第一次排版",
    });
    expect(service.getDocument(LOCAL_USER_ID, first.id).revision).toBe(1);
    await initial.flushAll();
    const original = service.getDocument(LOCAL_USER_ID, first.id);
    expect(original).toMatchObject({
      revision: 2,
      previewRevision: 2,
      previewAssetId: expect.any(String),
    });
    expect(updates).toContain(`${first.id}:2`);

    const read = startSession();
    const loaded = await read.execute(definition("find_nodes"), first.id, {
      name: "标题",
    });
    const [reopenedTitle] = loaded.nodes as { id: string }[];
    await read.execute(definition("render"), other.id, { jsx });
    await read.execute(definition("set_text"), first.id, {
      id: reopenedTitle?.id,
      text: "保留草稿",
    });
    const { stream } = await service.openDocumentSource(
      LOCAL_USER_ID,
      first.id,
    );
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(chunk);
    await service.saveDocumentSource(
      LOCAL_USER_ID,
      first.id,
      {
        baseRevision: 2,
        commitId: randomUUID(),
      },
      Buffer.concat(chunks),
      { awaitPreview: true },
    );
    await expect(
      read.execute(definition("set_text"), first.id, {
        id: reopenedTitle?.id,
        text: "禁止覆盖",
      }),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: "revision_conflict",
      currentRevision: 3,
      documentId: first.id,
    });
    const conflict = startSession();
    await conflict.execute(definition("render"), other.id, { jsx });
    await conflict.execute(definition("render"), first.id, { jsx });
    await service.saveDocumentSource(
      LOCAL_USER_ID,
      first.id,
      {
        baseRevision: 3,
        commitId: randomUUID(),
      },
      Buffer.concat(chunks),
      { awaitPreview: true },
    );
    await expect(conflict.flushAll()).rejects.toMatchObject({
      statusCode: 409,
      currentRevision: 4,
    });
    expect(service.getDocument(LOCAL_USER_ID, other.id).revision).toBe(1);

    expect(read.listDocuments().map((document) => document.id)).toEqual(
      expect.arrayContaining([first.id, other.id]),
    );
    const copy = await read.duplicateDocument(first.id, "冲突副本", true);
    expect(copy).toMatchObject({
      title: "冲突副本",
      projectId: first.projectId,
      revision: 1,
      previewAssetId: expect.any(String),
    });
    const [copiedTitle] = (
      await read.execute(definition("find_nodes"), copy.id, { name: "标题" })
    ).nodes as { id: string }[];
    const copied = await read.execute(definition("get_jsx"), copy.id, {
      id: copiedTitle?.id,
    });
    expect(copied.jsx).toContain("保留草稿");
    expect(copied.jsx).not.toContain("禁止覆盖");
    expect(service.getDocument(LOCAL_USER_ID, first.id).revision).toBe(4);

    const abort = new AbortController();
    const canceled = startSession(abort.signal);
    await canceled.execute(definition("render"), other.id, { jsx });
    abort.abort();
    await expect(canceled.flushAll()).rejects.toMatchObject({
      name: "AbortError",
    });
    await canceled.dispose();
    expect(service.getDocument(LOCAL_USER_ID, other.id).revision).toBe(1);
  } finally {
    await Promise.all(sessions.map((session) => session.dispose()));
    closeSqlite(root);
    await rm(root, { recursive: true, force: true });
  }
}, 45_000);
