import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  OPEN_PENCIL_APP_ID,
  OPEN_PENCIL_EDITOR_VERSION,
  OPEN_PENCIL_FIG_MIME,
  type OpenPencilDocument,
  type OpenPencilSaveDocumentRequest,
  openPencilDocumentSchema,
  openPencilTitleSchema,
} from "@zora/shared";
import {
  type FileDatabase,
  type FileMove,
  type FileState,
  type RecordData,
  tableRows,
} from "../../database/file-store.js";
import { insertRecord, isVisibleRecord } from "../../database/records.js";
import { localAssetPath } from "../../storage/local-assets.js";
import { extractFigThumbnailPng, validateFigBuffer } from "./fig-package.js";

const bucket = "project-assets";
const tables = ["projects", "workspaces", "design_documents", "asset_objects"];
const templateHash =
  "ed1d787b08b7498ed4f358fb4abf54688da603f20aa52e300d62e1ef193e96fd";

export class OpenPencilDocumentError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
    readonly currentRevision?: number,
  ) {
    super(message);
  }
}

function notFound(): never {
  throw new OpenPencilDocumentError(
    404,
    "design_document_not_found",
    "找不到项目或设计稿。",
  );
}

function projectFor(state: FileState, userId: string, projectId: unknown) {
  const project = tableRows(state, "projects").find(
    (row) => row.id === projectId,
  );
  if (!project || !isVisibleRecord(state, "projects", project)) notFound();
  const workspace = tableRows(state, "workspaces").find(
    (row) => row.id === project.workspace_id,
  );
  if (!workspace || workspace.owner_user_id !== userId) notFound();
  return project;
}

function documentFor(state: FileState, userId: string, documentId: string) {
  const document = tableRows(state, "design_documents").find(
    (row) => row.id === documentId,
  );
  if (
    !document ||
    document.deleted_at ||
    document.app_id !== OPEN_PENCIL_APP_ID
  )
    notFound();
  const project = projectFor(state, userId, document.project_id);
  if (project.workspace_id !== document.workspace_id) notFound();
  return document;
}

function dto(row: RecordData): OpenPencilDocument {
  return openPencilDocumentSchema.parse({
    id: row.id,
    projectId: row.project_id,
    appId: row.app_id,
    title: row.title,
    sourceAssetId: row.source_asset_id,
    previewAssetId: row.preview_asset_id,
    previewRevision: row.preview_revision,
    revision: row.revision,
    editorVersion: row.editor_version,
    updatedAt: row.updated_at,
  });
}

export function createOpenPencilDocumentService(
  database: FileDatabase,
  integrationRoot: string,
  warn: (error: unknown, message: string) => void,
) {
  async function publish(
    work: (
      state: FileState,
      moves: FileMove[],
      stage: string,
    ) => Promise<OpenPencilDocument>,
  ) {
    const stage = join(database.storageRoot, `.open-pencil-${randomUUID()}`);
    try {
      return await database.transaction(
        (state, moves) => work(state, moves, stage),
        tables,
      );
    } finally {
      const intent = database.sqlite
        .prepare("SELECT data FROM file_commits WHERE id=1")
        .get() as { data: string } | undefined;
      if (!intent?.data.includes(stage))
        await rm(stage, { force: true }).catch((error: unknown) =>
          warn(error, "Could not remove the OpenPencil staging file"),
        );
    }
  }

  async function asset(
    state: FileState,
    moves: FileMove[],
    stage: string,
    owner: RecordData,
    userId: string,
    bytes: Buffer,
    mimeType: string,
  ) {
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const objectPath = `${owner.workspace_id}/content/${sha256}`;
    const previous = tableRows(state, "asset_objects").find(
      (row) => row.bucket === bucket && row.object_path === objectPath,
    );
    await mkdir(database.storageRoot, { recursive: true, mode: 0o700 });
    await writeFile(stage, bytes, { flag: "wx", mode: 0o600, flush: true });
    moves.push({
      source: stage,
      destination: localAssetPath(database.storageRoot, bucket, objectPath),
    });
    const metadata = {
      workspace_id: owner.workspace_id,
      bucket,
      object_path: objectPath,
      mime_type: mimeType,
      byte_size: bytes.length,
      sha256,
      created_by: userId,
    };
    return previous
      ? Object.assign(previous, metadata)
      : insertRecord(state, "asset_objects", {
          ...metadata,
          project_id: owner.project_id ?? owner.id,
        });
  }

  function readState(id: string): FileState {
    const documents = database.rows("design_documents", [id]);
    const document = documents[0];
    return {
      design_documents: documents,
      projects: document
        ? database.rows("projects", [String(document.project_id)])
        : [],
      workspaces: document
        ? database.rows("workspaces", [String(document.workspace_id)])
        : [],
    };
  }

  async function preview(
    userId: string,
    saved: OpenPencilDocument,
    bytes: Buffer,
  ) {
    try {
      const thumbnail = await extractFigThumbnailPng(bytes).catch(
        (error: unknown) => {
          warn(error, "Could not decode the OpenPencil preview");
          return null;
        },
      );
      return await publish(async (state, moves, stage) => {
        const row = documentFor(state, userId, saved.id);
        if (
          row.revision !== saved.revision ||
          row.preview_revision === saved.revision
        )
          return dto(row);
        const cover = thumbnail
          ? await asset(
              state,
              moves,
              stage,
              row,
              userId,
              thumbnail,
              "image/png",
            )
          : null;
        row.preview_asset_id = cover?.id ?? null;
        row.preview_revision = saved.revision;
        return dto(row);
      });
    } catch (error) {
      warn(error, "Could not update the OpenPencil preview");
      return saved;
    }
  }

  async function importFigDocument(
    userId: string,
    projectId: string,
    title: string,
    bytes: Buffer,
  ) {
    const saved = await publish(async (state, moves, stage) => {
      const project = projectFor(state, userId, projectId);
      await validateFigBuffer(bytes);
      const source = await asset(
        state,
        moves,
        stage,
        project,
        userId,
        bytes,
        OPEN_PENCIL_FIG_MIME,
      );
      return dto(
        insertRecord(state, "design_documents", {
          project_id: projectId,
          workspace_id: project.workspace_id,
          app_id: OPEN_PENCIL_APP_ID,
          title: openPencilTitleSchema.parse(title),
          source_asset_id: source.id,
          editor_version: OPEN_PENCIL_EDITOR_VERSION,
          created_by: userId,
        }),
      );
    });
    return preview(userId, saved, bytes);
  }

  let template: Buffer | undefined;
  return {
    async createBlankDocument(
      userId: string,
      projectId: string,
      title = "未命名设计稿",
    ) {
      if (!template) {
        const bytes = await readFile(
          join(integrationRoot, "templates", "blank-v0.19.0.fig"),
        );
        if (createHash("sha256").update(bytes).digest("hex") !== templateHash)
          throw new Error("OpenPencil 空白模板校验失败。");
        template = bytes;
      }
      return importFigDocument(userId, projectId, title, template);
    },
    importFigDocument,
    getDocument(userId: string, id: string) {
      return dto(documentFor(readState(id), userId, id));
    },
    async openDocumentSource(userId: string, id: string) {
      return database.withWriteLock(async () => {
        const document = dto(documentFor(readState(id), userId, id));
        const source = database.rows("asset_objects", [
          document.sourceAssetId,
        ])[0];
        if (!source || source.bucket !== bucket)
          throw new Error("OpenPencil 源稿条目缺失。");
        const file = await open(
          localAssetPath(
            database.storageRoot,
            bucket,
            String(source.object_path),
          ),
          "r",
        );
        return { document, stream: file.createReadStream() };
      });
    },
    async saveDocumentSource(
      userId: string,
      id: string,
      request: OpenPencilSaveDocumentRequest,
      bytes: Buffer,
    ) {
      let changed = false;
      const saved = await publish(async (state, moves, stage) => {
        const row = documentFor(state, userId, id);
        if (request.commitId === row.last_commit_id) return dto(row);
        const revision = Number(row.revision);
        if (request.baseRevision !== revision) {
          throw new OpenPencilDocumentError(
            409,
            "revision_conflict",
            "设计稿已有新版本。当前编辑仍保留，可以另存为副本。",
            revision,
          );
        }
        await validateFigBuffer(bytes);
        const source = await asset(
          state,
          moves,
          stage,
          row,
          userId,
          bytes,
          OPEN_PENCIL_FIG_MIME,
        );
        changed = true;
        return dto(
          Object.assign(row, {
            source_asset_id: source.id,
            revision: revision + 1,
            last_commit_id: request.commitId,
            updated_at: new Date().toISOString(),
          }),
        );
      });
      if (changed) void preview(userId, saved, bytes);
      return saved;
    },
    duplicateAsCopy(userId: string, id: string, bytes: Buffer) {
      const document = dto(documentFor(readState(id), userId, id));
      return importFigDocument(
        userId,
        document.projectId,
        `${document.title.slice(0, 194)}（副本）`,
        bytes,
      );
    },
  };
}

export type OpenPencilDocumentService = ReturnType<
  typeof createOpenPencilDocumentService
>;
