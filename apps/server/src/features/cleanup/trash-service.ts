import { createHash, randomUUID } from "node:crypto";
import {
  cp,
  lstat,
  mkdir,
  readdir,
  rm,
  rmdir,
  writeFile,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { OPEN_PENCIL_STANDALONE_SLUG } from "@zora/shared";
import { collectCheckpointBlobs } from "../../agent/persistence/checkpoint-codec.js";
import {
  type FileMove,
  type FileState,
  type RecordData,
  tableRows,
} from "../../database/file-store.js";
import { insertRecord, isVisibleRecord } from "../../database/records.js";
import type { LocalClient } from "../../database/repositories.js";
import { isWithinRoot } from "../../lib/path-within.js";
import { safeBotPath, validateCanvasId } from "../bot/bot-path-guard.js";
import {
  DELETION_GRACE_MS,
  synchronizeAssetReferences,
} from "../uploads/asset-reference-service.js";

import { ensureDesignStudio } from "../projects/project-folder-service.js";

export const DELETABLE_TABLES = [
  "projects",
  "canvases",
  "chat_sessions",
  "chat_messages",
] as const;
export type DeletableTable = (typeof DELETABLE_TABLES)[number];
const DAY = 86400_000;
const MEDIA_BUCKETS = ["project-assets", "chat-attachments"];

export class DeletionError extends Error {
  constructor(
    message: string,
    readonly statusCode = 500,
  ) {
    super(message);
  }
}

function safePath(root: string, ...parts: string[]) {
  if (
    parts.some(
      (part) =>
        !part ||
        part.includes("\\") ||
        part
          .split("/")
          .some((piece) => !piece || piece === "." || piece === ".."),
    )
  )
    throw new DeletionError("Invalid deletion path.", 400);
  const path = resolve(root, ...parts);
  if (path === resolve(root) || !isWithinRoot(root, path))
    throw new DeletionError("Invalid deletion path.", 400);
  return path;
}

async function exists(path: string) {
  try {
    const info = await lstat(path);
    if (info.isSymbolicLink())
      throw new DeletionError("Refusing to delete through a symbolic link.");
    return info;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function checkPath(root: string, bucket: string, objectPath: string) {
  const target = safePath(root, bucket, objectPath);
  let current = resolve(root);
  for (const part of [bucket, ...objectPath.split("/")]) {
    current = join(current, part);
    await exists(current);
  }
  return target;
}

function scope(
  state: FileState,
  table: DeletableTable,
  row: RecordData,
): FileState {
  const selected: FileState = {};
  selected.projects = table === "projects" ? [row] : [];
  selected.design_documents = tableRows(state, "design_documents").filter(
    (document) =>
      tableRows(selected, "projects").some(
        (project) => project.id === document.project_id,
      ),
  );
  selected.canvases = tableRows(state, "canvases").filter(
    (c) =>
      (table === "canvases" && c.id === row.id) ||
      tableRows(selected, "projects").some((p) => p.id === c.project_id),
  );
  selected.chat_sessions = tableRows(state, "chat_sessions").filter(
    (s) =>
      (table === "chat_sessions" && s.id === row.id) ||
      tableRows(selected, "canvases").some((c) => c.id === s.canvas_id),
  );
  selected.chat_messages = tableRows(state, "chat_messages").filter(
    (m) =>
      (table === "chat_messages" && m.id === row.id) ||
      tableRows(selected, "chat_sessions").some((s) => s.id === m.session_id),
  );
  selected.agent_runs = tableRows(state, "agent_runs").filter((r) =>
    tableRows(selected, "chat_sessions").some((s) => s.id === r.session_id),
  );
  selected.background_jobs = tableRows(state, "background_jobs").filter(
    (j) =>
      tableRows(selected, "projects").some((p) => p.id === j.project_id) ||
      tableRows(selected, "canvases").some((c) => c.id === j.canvas_id) ||
      tableRows(selected, "chat_sessions").some((s) => s.id === j.session_id),
  );
  const jobIds = new Set(
    tableRows(selected, "background_jobs").map((j) => j.id),
  );
  selected.queue_messages = tableRows(state, "queue_messages").filter((q) =>
    jobIds.has((q.message as RecordData | undefined)?.job_id),
  );
  const threads = tableRows(selected, "chat_sessions")
    .map((s) => s.thread_id)
    .filter(
      (id): id is string =>
        typeof id === "string" &&
        !tableRows(state, "chat_sessions").some(
          (session) =>
            session.thread_id === id &&
            !tableRows(selected, "chat_sessions").includes(session),
        ),
    );
  selected.agent_store = tableRows(state, "agent_store").filter(
    (s) =>
      Array.isArray(s.namespace) &&
      s.namespace.some((part) => threads.includes(String(part))),
  );
  selected.checkpoint_assets = tableRows(state, "checkpoint_assets").filter(
    (s) => threads.includes(String(s.thread_id)),
  );
  selected.agent_checkpoints = tableRows(state, "agent_checkpoints").filter(
    (s) => threads.includes(String(s.thread_id)),
  );
  selected.assets = tableRows(state, "assets").filter((a) =>
    tableRows(selected, "projects").some((p) => p.id === a.project_id),
  );
  return selected;
}

function scopedAssets(state: FileState, selected: FileState) {
  const ids: Record<string, Set<unknown>> = {
    project: new Set(tableRows(selected, "projects").map((r) => r.id)),
    design_document: new Set(
      tableRows(selected, "design_documents").map((r) => r.id),
    ),
    canvas: new Set(tableRows(selected, "canvases").map((r) => r.id)),
    chat: new Set(tableRows(selected, "chat_messages").map((r) => r.id)),
    agent_run: new Set(tableRows(selected, "agent_runs").map((r) => r.id)),
    job: new Set(tableRows(selected, "background_jobs").map((r) => r.id)),
  };
  const assetIds = new Set(
    tableRows(state, "asset_references")
      .filter((r) => ids[String(r.reference_type)]?.has(r.reference_id))
      .map((r) => r.asset_id),
  );
  for (const row of tableRows(selected, "agent_store")) {
    const refId = JSON.stringify([row.namespace, row.key]);
    for (const reference of tableRows(state, "asset_references")) {
      if (
        reference.reference_type === "agent_store" &&
        reference.reference_id === refId
      )
        assetIds.add(reference.asset_id);
    }
  }
  for (const row of tableRows(selected, "checkpoint_assets")) {
    for (const reference of tableRows(state, "asset_references")) {
      if (
        reference.reference_type === "agent_run" &&
        reference.reference_id === row.id
      )
        assetIds.add(reference.asset_id);
    }
  }
  return tableRows(state, "asset_objects").filter(
    (a) =>
      assetIds.has(a.id) ||
      tableRows(selected, "projects").some((p) => p.id === a.project_id) ||
      tableRows(selected, "canvases").some(
        (c) =>
          String(a.object_path).includes(`/canvas-files/${c.id}/`) ||
          String(a.object_path).startsWith(`canvas-files/${c.id}/`),
      ),
  );
}

async function indexFiles(
  state: FileState,
  root: string,
  bucket: string,
  prefix = "",
) {
  const directory = prefix
    ? await checkPath(root, bucket, prefix)
    : safePath(root, bucket);
  if (!(await exists(directory))) return;
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name === ".DS_Store" || entry.name.startsWith("._")) continue;
    if (entry.isSymbolicLink())
      throw new DeletionError(
        "Refusing to scan symbolic links in media storage.",
      );
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      await indexFiles(state, root, bucket, path);
      continue;
    }
    if (
      !entry.isFile() ||
      tableRows(state, "asset_objects").some(
        (a) => a.bucket === bucket && a.object_path === path,
      )
    )
      continue;
    const info = await lstat(join(directory, entry.name));
    const project = tableRows(state, "projects").find(
      (p) =>
        path.startsWith(`${p.workspace_id}/${p.id}/`) ||
        tableRows(state, "canvases").some(
          (c) =>
            c.project_id === p.id &&
            (path.startsWith(`${p.workspace_id}/canvas-files/${c.id}/`) ||
              path.startsWith(`canvas-files/${c.id}/`)),
        ),
    );
    tableRows(state, "asset_objects").push({
      id: randomUUID(),
      bucket,
      object_path: path,
      workspace_id: project?.workspace_id ?? path.split("/")[0],
      project_id: project?.id ?? null,
      created_at: info.mtime.toISOString(),
      byte_size: info.size,
      orphaned_at: null,
      deleted_at: null,
      delete_scheduled_at: null,
    });
  }
}

function assertIdle(selected: FileState) {
  if (
    [
      ...tableRows(selected, "agent_runs"),
      ...tableRows(selected, "background_jobs"),
    ].some((r) =>
      ["accepted", "running", "queued", "pending", "in_progress"].includes(
        String(r.status),
      ),
    )
  )
    throw new DeletionError(
      "请等待项目中的生成任务或 Agent 运行结束后再删除。",
      409,
    );
}

function promoteCanvas(state: FileState, selected: FileState) {
  for (const canvas of tableRows(selected, "canvases")) {
    if (!canvas.is_primary || tableRows(selected, "projects").length) continue;
    const other = tableRows(state, "canvases").find(
      (c) =>
        c.project_id === canvas.project_id &&
        !tableRows(selected, "canvases").includes(c) &&
        isVisibleRecord(state, "canvases", c),
    );
    canvas.is_primary = false;
    if (other) other.is_primary = true;
    else
      insertRecord(state, "canvases", {
        project_id: canvas.project_id,
        name: "Main Canvas",
        is_primary: true,
      });
  }
}

export function createTrashService(client: LocalClient) {
  const db = client.database;
  const storageRoot = client.localStorageRoot;
  const trashRoot = join(db.root, "trash");

  async function pruneStorage() {
    for (const bucket of MEDIA_BUCKETS)
      await pruneEmptyDirectories(safePath(storageRoot, bucket));
  }

  async function backup(
    state: FileState,
    selected: FileState,
    table: string,
    row: RecordData,
    now: number,
  ) {
    const folder = safePath(
      trashRoot,
      table,
      `${row.id}-${now}-${randomUUID()}`,
    );
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const assets = scopedAssets(state, selected);
    try {
      for (const asset of assets) {
        if (!MEDIA_BUCKETS.includes(String(asset.bucket))) continue;
        const source = await checkPath(
          storageRoot,
          String(asset.bucket),
          String(asset.object_path),
        );
        if (!(await exists(source))) continue;
        const destination = safePath(
          join(folder, "assets"),
          String(asset.bucket),
          String(asset.object_path),
        );
        await mkdir(dirname(destination), { recursive: true });
        await cp(source, destination, { errorOnExist: true, force: false });
      }
      for (const session of tableRows(selected, "chat_sessions")) {
        if (typeof session.thread_id !== "string") continue;
        const hash = createHash("sha256")
          .update(session.thread_id)
          .digest("hex");
        const source = safePath(db.root, "agent-threads", hash);
        if (await exists(source))
          await cp(source, join(folder, "agent-threads", hash), {
            recursive: true,
            dereference: false,
          });
      }
      await writeFile(
        join(folder, "metadata.json"),
        JSON.stringify(
          {
            version: 1,
            table,
            id: row.id,
            deletedAt: new Date(now).toISOString(),
            purgeAfter: new Date(now + DELETION_GRACE_MS).toISOString(),
            records: {
              ...selected,
              asset_objects: assets,
              asset_references: tableRows(state, "asset_references").filter(
                (r) => assets.some((a) => a.id === r.asset_id),
              ),
            },
          },
          null,
          2,
        ),
        { mode: 0o600 },
      );
      return folder;
    } catch (error) {
      await rm(folder, { recursive: true, force: true });
      throw error;
    }
  }

  async function purge(
    state: FileState,
    moves: FileMove[],
    table: DeletableTable,
    row: RecordData,
    now: number,
  ): Promise<string> {
    const selected = scope(state, table, row);
    assertIdle(selected);
    const assets = scopedAssets(state, selected);
    const oldTrashPath =
      typeof row.trash_path === "string" ? resolve(row.trash_path) : "";
    const folder =
      row.deleted_at &&
      oldTrashPath &&
      oldTrashPath !== resolve(trashRoot) &&
      isWithinRoot(trashRoot, oldTrashPath)
        ? oldTrashPath
        : await backup(state, selected, table, row, now);
    promoteCanvas(state, selected);
    for (const canvas of tableRows(selected, "canvases")) {
      const canvasId = validateCanvasId(String(canvas.id));
      moves.push({
        source: await safeBotPath(db.root, "projects", canvasId),
        destination: join(folder, "removed-bot-projects", canvasId),
      });
    }
    for (const [name, records] of Object.entries(selected)) {
      const removed = new Set(records);
      state[name] = tableRows(state, name).filter(
        (record) => !removed.has(record),
      );
    }
    for (const asset of tableRows(state, "asset_objects")) {
      if (
        tableRows(selected, "projects").some((p) => p.id === asset.project_id)
      )
        asset.project_id = null;
    }
    synchronizeAssetReferences(state, now);
    for (const asset of assets) {
      if (
        tableRows(state, "asset_references").some(
          (r) => r.asset_id === asset.id,
        )
      )
        continue;
      await stageAsset(state, moves, asset, folder);
    }
    for (const session of tableRows(selected, "chat_sessions")) {
      if (
        typeof session.thread_id !== "string" ||
        tableRows(state, "chat_sessions").some(
          (s) => s.thread_id === session.thread_id,
        )
      )
        continue;
      const hash = createHash("sha256").update(session.thread_id).digest("hex");
      moves.push({
        source: safePath(db.root, "agent-threads", hash),
        destination: join(folder, "removed-threads", hash),
      });
    }
    return folder;
  }

  async function stageAsset(
    state: FileState,
    moves: FileMove[],
    asset: RecordData,
    folder: string,
  ) {
    if (!MEDIA_BUCKETS.includes(String(asset.bucket)))
      throw new DeletionError("Unsupported media bucket.");
    const source = await checkPath(
      storageRoot,
      String(asset.bucket),
      String(asset.object_path),
    );
    if (
      !tableRows(state, "asset_objects").some(
        (a) =>
          a !== asset &&
          a.bucket === asset.bucket &&
          a.object_path === asset.object_path,
      )
    )
      moves.push({
        source,
        destination: safePath(
          join(folder, "assets"),
          String(asset.bucket),
          String(asset.object_path),
        ),
      });
    state.asset_objects = tableRows(state, "asset_objects").filter(
      (a) => a !== asset,
    );
    state.assets = tableRows(state, "assets").filter(
      (a) =>
        a.id !== asset.id &&
        ![asset.id, `${asset.bucket}/${asset.object_path}`].some((key) =>
          String(a.url).includes(String(key)),
        ),
    );
  }

  return {
    async delete(
      table: DeletableTable,
      id: string,
      permanent = false,
      now = Date.now(),
    ) {
      let purgedFolder: string | undefined;
      await db.transaction(async (state, moves) => {
        const row = tableRows(state, table).find((r) => r.id === id);
        if (!row) throw new DeletionError("Data not found.", 404);
        if (!permanent && row.deleted_at) return;
        if (!row.deleted_at && !isVisibleRecord(state, table, row))
          throw new DeletionError("Data not found.", 404);
        if (table === "projects" && row.slug === OPEN_PENCIL_STANDALONE_SLUG)
          throw new DeletionError("设计应用工作区不能删除。", 409);
        if (table === "projects") {
          const documents = tableRows(state, "design_documents").filter(
            (document) =>
              document.project_id === row.id &&
              document.workspace_id === row.workspace_id &&
              !document.deleted_at,
          );
          if (documents.length) {
            const studio = ensureDesignStudio(
              state,
              row.workspace_id,
              String(row.created_by),
            );
            const assetIds = new Set(
              documents.flatMap((document) => [
                document.source_asset_id,
                document.preview_asset_id,
              ]),
            );
            for (const document of documents)
              document.project_id = studio.projectId;
            for (const asset of tableRows(state, "asset_objects"))
              if (
                asset.workspace_id === row.workspace_id &&
                assetIds.has(asset.id)
              )
                asset.project_id = studio.projectId;
          }
        }
        const selected = scope(state, table, row);
        assertIdle(selected);
        for (const project of tableRows(selected, "projects"))
          for (const bucket of MEDIA_BUCKETS)
            await indexFiles(
              state,
              storageRoot,
              bucket,
              `${project.workspace_id}/${project.id}`,
            );
        for (const canvas of tableRows(selected, "canvases")) {
          const project = tableRows(state, "projects").find(
            (p) => p.id === canvas.project_id,
          );
          if (project)
            await indexFiles(
              state,
              storageRoot,
              "project-assets",
              `${project.workspace_id}/canvas-files/${canvas.id}`,
            );
          await indexFiles(
            state,
            storageRoot,
            "project-assets",
            `canvas-files/${canvas.id}`,
          );
        }
        synchronizeAssetReferences(state, now);
        if (permanent) {
          purgedFolder = await purge(state, moves, table, row, now);
          return;
        }
        const folder = await backup(state, selected, table, row, now);
        Object.assign(row, {
          deleted_at: new Date(now).toISOString(),
          delete_scheduled_at: new Date(now + DELETION_GRACE_MS).toISOString(),
          trash_path: folder,
          ...(table === "canvases"
            ? { trash_original_primary: row.is_primary }
            : {}),
        });
        if (table === "projects") row.archived_at = row.deleted_at;
        promoteCanvas(state, selected);
      });
      if (permanent) {
        if (purgedFolder)
          await rm(purgedFolder, { recursive: true, force: true });
        await pruneStorage();
      }
    },
    async restore(table: DeletableTable, id: string, now = Date.now()) {
      await db.transaction((state) => {
        const row = tableRows(state, table).find((r) => r.id === id);
        if (!row?.deleted_at)
          throw new DeletionError("Deleted data not found.", 404);
        if (Date.parse(String(row.delete_scheduled_at)) <= now)
          throw new DeletionError(
            "The 7-day recovery period has expired.",
            410,
          );
        const restored = {
          ...row,
          deleted_at: null,
          delete_scheduled_at: null,
          ...(table === "projects" ? { archived_at: null } : {}),
          ...(table === "canvases" && row.trash_original_primary === true
            ? { is_primary: true }
            : {}),
        };
        if (!isVisibleRecord(state, table, restored))
          throw new DeletionError(
            "Restore the parent project or canvas first.",
            409,
          );
        Object.assign(row, restored);
        if (table === "canvases" && restored.is_primary) {
          for (const other of tableRows(state, "canvases")) {
            if (
              other !== row &&
              other.project_id === row.project_id &&
              isVisibleRecord(state, "canvases", other)
            )
              other.is_primary = false;
          }
          row.trash_original_primary = undefined;
        }
        synchronizeAssetReferences(state, now);
      });
    },
    async list() {
      return db.transaction((state) =>
        DELETABLE_TABLES.flatMap((table) =>
          tableRows(state, table)
            .filter((r) => r.deleted_at)
            .map((r) => ({
              table,
              id: r.id,
              name: r.name ?? r.title ?? null,
              deletedAt: r.deleted_at,
              deleteScheduledAt: r.delete_scheduled_at,
            })),
        ),
      );
    },
    async deleteAsset(id: string, now = Date.now()) {
      await db.transaction((state) => {
        synchronizeAssetReferences(state, now);
        const asset = tableRows(state, "asset_objects").find(
          (a) => a.id === id,
        );
        if (!asset) throw new DeletionError("Asset not found.", 404);
        if (tableRows(state, "asset_references").some((r) => r.asset_id === id))
          throw new DeletionError(
            "资源仍被画布、聊天或 Agent 引用，无法删除。",
            409,
          );
        asset.deleted_at ??= new Date(now).toISOString();
        asset.delete_scheduled_at ??= new Date(
          now + DELETION_GRACE_MS,
        ).toISOString();
      });
    },
    async cleanup(now = Date.now()) {
      const purgedFolders: string[] = [];
      const result = await db.transaction(async (state, moves) => {
        for (const bucket of MEDIA_BUCKETS)
          await indexFiles(state, storageRoot, bucket);
        synchronizeAssetReferences(state, now);
        let deleted = 0;
        let projects = 0;
        let markedForDeletion = 0;
        for (const table of DELETABLE_TABLES)
          for (const row of [...tableRows(state, table)]) {
            if (
              !tableRows(state, table).includes(row) ||
              !row.deleted_at ||
              !(Date.parse(String(row.delete_scheduled_at)) <= now)
            )
              continue;
            purgedFolders.push(await purge(state, moves, table, row, now));
            projects++;
          }
        for (const asset of [...tableRows(state, "asset_objects")]) {
          if (
            tableRows(state, "asset_references").some(
              (r) => r.asset_id === asset.id,
            )
          )
            continue;
          if (
            !asset.deleted_at &&
            Date.parse(String(asset.created_at)) <= now - DAY
          ) {
            asset.deleted_at = new Date(now).toISOString();
            asset.delete_scheduled_at = new Date(
              now + DELETION_GRACE_MS,
            ).toISOString();
            markedForDeletion++;
          }
          if (
            !asset.deleted_at ||
            !(Date.parse(String(asset.delete_scheduled_at)) <= now)
          )
            continue;
          markedForDeletion++;
          const folder = safePath(
            trashRoot,
            "asset_objects",
            `${asset.id}-${now}-${randomUUID()}`,
          );
          await mkdir(folder, { recursive: true, mode: 0o700 });
          await writeFile(
            join(folder, "metadata.json"),
            JSON.stringify({
              version: 1,
              purgeAfter: new Date(now + 30 * DAY).toISOString(),
              records: { asset_objects: [asset] },
            }),
            { mode: 0o600 },
          );
          await stageAsset(state, moves, asset, folder);
          deleted++;
        }
        return { deleted, markedForDeletion, resources: projects };
      });
      await db.withWriteLock(() =>
        db.sqlite.transaction(() => collectCheckpointBlobs(db.sqlite))(),
      );
      for (const folder of purgedFolders)
        await rm(folder, { recursive: true, force: true });
      await removeExpiredBackups(trashRoot, now);
      await pruneStorage();
      return result;
    },
  };
}

async function removeExpiredBackups(root: string, now: number) {
  if (!(await exists(root))) return;
  const { readFile } = await import("node:fs/promises");
  for (const type of await readdir(root, { withFileTypes: true })) {
    if (
      !type.isDirectory() ||
      ![...DELETABLE_TABLES, "asset_objects"].includes(
        type.name as DeletableTable,
      )
    )
      continue;
    for (const folder of await readdir(join(root, type.name), {
      withFileTypes: true,
    })) {
      if (!folder.isDirectory()) continue;
      const path = safePath(root, type.name, folder.name);
      const metadata = JSON.parse(
        await readFile(join(path, "metadata.json"), "utf8"),
      );
      const purgeAfter =
        type.name === "asset_objects" || !metadata.deletedAt
          ? Date.parse(metadata.purgeAfter)
          : Date.parse(metadata.deletedAt) + DELETION_GRACE_MS;
      if (purgeAfter <= now) await rm(path, { recursive: true });
    }
  }
}

async function pruneEmptyDirectories(root: string) {
  if (!(await exists(root))) return;
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const path = join(root, entry.name);
    await pruneEmptyDirectories(path);
    await rmdir(path).catch((error) => {
      if (
        !["ENOENT", "ENOTEMPTY", "EEXIST"].includes(
          (error as NodeJS.ErrnoException).code ?? "",
        )
      )
        throw error;
    });
  }
}
