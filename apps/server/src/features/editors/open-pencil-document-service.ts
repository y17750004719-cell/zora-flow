import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  OPEN_PENCIL_APP_ID,
  OPEN_PENCIL_EDITOR_VERSION,
  OPEN_PENCIL_FIG_MIME,
  type OpenPencilDocument,
  type OpenPencilSaveDocumentRequest,
  openPencilDocumentSchema,
  openPencilTitleSchema,
  workflowCanvasContentSchema,
} from "@zora/shared";
import sharp from "sharp";
import {
  type FileDatabase,
  type FileMove,
  type FileState,
  type RecordData,
  tableRows,
} from "../../database/file-store.js";
import { insertRecord } from "../../database/records.js";
import { localAssetPath } from "../../storage/local-assets.js";
import { extractFigThumbnailPng, validateFigBuffer } from "./fig-package.js";

import {
  type OpenPencilCanvasTarget,
  openPencilCanvasFor,
  writeOpenPencilCanvasCard,
} from "../canvas/open-pencil-canvas-writer.js";
import {
  assignProjectFolder,
  ensureDesignStudio,
  projectFolderTables,
  pruneProjectFolders,
  updateDesignDocumentCards,
} from "../projects/project-folder-service.js";
import {
  designAssetBucket as bucket,
  designProjectFor,
  stageDesignAsset,
} from "./design-document-assets.js";

type SaveOptions = {
  awaitPreview?: boolean;
  canvas?: OpenPencilCanvasTarget;
  signal?: AbortSignal;
  folder?: { id: string; defaultModel?: string };
};

type DocumentWrite = {
  id: string;
  request: OpenPencilSaveDocumentRequest;
  bytes: Buffer;
};

const tables = ["projects", "workspaces", "design_documents", "asset_objects"];
const templateHash =
  "ed1d787b08b7498ed4f358fb4abf54688da603f20aa52e300d62e1ef193e96fd";

export class OpenPencilDocumentError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
    readonly currentRevision?: number,
    readonly documentId?: string,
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
  const project = designProjectFor(
    state,
    userId,
    document.project_id,
    notFound,
  );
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
  async function publish<T>(
    work: (state: FileState, moves: FileMove[], stage: string) => Promise<T>,
    canvas?: OpenPencilCanvasTarget,
    folder?: SaveOptions["folder"],
    createsDocument = false,
  ) {
    const stage = join(database.storageRoot, `.open-pencil-${randomUUID()}`);
    try {
      return await database.transaction(
        async (state, moves) => {
          await mkdir(stage, { mode: 0o700, recursive: true });
          return work(state, moves, stage);
        },
        folder
          ? [...projectFolderTables, "asset_objects"]
          : canvas || createsDocument
            ? [...tables, "canvases"]
            : tables,
      );
    } finally {
      const intent = database.sqlite
        .prepare("SELECT data FROM file_commits WHERE id=1")
        .get() as { data: string } | undefined;
      if (!intent?.data.includes(stage))
        await rm(stage, { force: true, recursive: true }).catch(
          (error: unknown) =>
            warn(error, "Could not remove the OpenPencil staging file"),
        );
    }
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
          ? await stageDesignAsset(
              database,
              state,
              moves,
              join(stage, randomUUID()),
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

  async function stagePreview(
    state: FileState,
    moves: FileMove[],
    stage: string,
    row: RecordData,
    userId: string,
    thumbnail: Buffer | null,
  ) {
    const cover =
      thumbnail &&
      (await stageDesignAsset(
        database,
        state,
        moves,
        join(stage, randomUUID()),
        row,
        userId,
        thumbnail,
        "image/png",
      ));
    row.preview_asset_id = cover ? cover.id : null;
    row.preview_revision = row.revision;
    if (thumbnail) {
      const { width, height } = await sharp(thumbnail).metadata();
      return { width, height };
    }
  }

  async function importFigDocument(
    userId: string,
    projectId: string,
    title: string,
    bytes: Buffer,
    options: SaveOptions = {},
  ) {
    await validateFigBuffer(bytes);
    const thumbnail = options.awaitPreview
      ? await extractFigThumbnailPng(bytes)
      : null;
    const saved = await publish(
      async (state, moves, stage) => {
        options.signal?.throwIfAborted();
        const requested = designProjectFor(state, userId, projectId, notFound);
        if (
          options.canvas &&
          !tableRows(state, "canvases").some(
            (canvas) =>
              canvas.id === options.canvas?.canvasId &&
              tableRows(state, "projects").some(
                (project) =>
                  project.id === canvas.project_id &&
                  !project.deleted_at &&
                  project.workspace_id === requested.workspace_id,
              ) &&
              canvas.canvas_type === "workflow" &&
              !canvas.deleted_at,
          )
        )
          throw new OpenPencilDocumentError(
            400,
            "invalid_canvas",
            "画布不属于当前工作区或已删除。",
          );
        const studio = ensureDesignStudio(
          state,
          requested.workspace_id,
          userId,
        );
        const project = designProjectFor(
          state,
          userId,
          studio.projectId,
          notFound,
        );
        const source = await stageDesignAsset(
          database,
          state,
          moves,
          join(stage, randomUUID()),
          project,
          userId,
          bytes,
          OPEN_PENCIL_FIG_MIME,
        );
        const row = insertRecord(state, "design_documents", {
          project_id: project.id,
          workspace_id: project.workspace_id,
          app_id: OPEN_PENCIL_APP_ID,
          title: openPencilTitleSchema.parse(title),
          source_asset_id: source.id,
          editor_version: OPEN_PENCIL_EDITOR_VERSION,
          created_by: userId,
        });
        const size = options.awaitPreview
          ? await stagePreview(state, moves, stage, row, userId, thumbnail)
          : undefined;
        if (options.canvas)
          writeOpenPencilCanvasCard(
            state,
            options.canvas,
            dto(row),
            size,
            true,
          );
        if (options.folder)
          assignProjectFolder(
            state,
            project.workspace_id,
            `open-pencil:${row.id}`,
            options.folder.id,
            options.folder.defaultModel,
          );
        options.signal?.throwIfAborted();
        return dto(row);
      },
      options.canvas,
      options.folder,
      true,
    );
    return options.awaitPreview ? saved : preview(userId, saved, bytes);
  }

  async function saveDocuments(
    userId: string,
    writes: DocumentWrite[],
    options: SaveOptions,
  ) {
    const results = await publish(async (state, moves, stage) => {
      const rows = writes.map(({ id, request }) => {
        const row = documentFor(state, userId, id);
        const changed = request.commitId !== row.last_commit_id;
        const revision = Number(row.revision);
        if (changed && request.baseRevision !== revision)
          throw new OpenPencilDocumentError(
            409,
            "revision_conflict",
            "设计稿已有新版本。可用 design_duplicate_document 将当前编辑另存为副本。",
            revision,
            id,
          );
        return { row, changed };
      });
      const results: { saved: OpenPencilDocument; changed: boolean }[] = [];
      for (const [index, { row, changed }] of rows.entries()) {
        options.signal?.throwIfAborted();
        const write = writes[index];
        if (!write) throw new Error("缺少设计稿写入内容。");
        if (changed) {
          const { bytes, request } = write;
          await validateFigBuffer(bytes);
          const thumbnail = options.awaitPreview
            ? await extractFigThumbnailPng(bytes)
            : null;
          if (options.awaitPreview && !thumbnail)
            throw new Error("OpenPencil 设计稿缺少有效封面。");
          const source = await stageDesignAsset(
            database,
            state,
            moves,
            join(stage, randomUUID()),
            row,
            userId,
            bytes,
            OPEN_PENCIL_FIG_MIME,
          );
          Object.assign(row, {
            source_asset_id: source.id,
            revision: Number(row.revision) + 1,
            last_commit_id: request.commitId,
            updated_at: new Date().toISOString(),
          });
          const size = options.awaitPreview
            ? await stagePreview(state, moves, stage, row, userId, thumbnail)
            : undefined;
          if (options.canvas)
            writeOpenPencilCanvasCard(
              state,
              options.canvas,
              dto(row),
              size,
              false,
            );
        }
        results.push({ saved: dto(row), changed });
      }
      options.signal?.throwIfAborted();
      return results;
    }, options.canvas);
    return results;
  }

  let template: Buffer | undefined;
  return {
    async createBlankDocument(
      userId: string,
      projectId: string,
      title = "未命名设计稿",
      options?: SaveOptions,
    ) {
      if (!template) {
        const bytes = await readFile(
          join(integrationRoot, "templates", "blank-v0.19.0.fig"),
        );
        if (createHash("sha256").update(bytes).digest("hex") !== templateHash)
          throw new Error("OpenPencil 空白模板校验失败。");
        template = bytes;
      }
      return importFigDocument(userId, projectId, title, template, options);
    },
    renameDocument(userId: string, id: string, title: string) {
      return database.transaction((state) => {
        const row = documentFor(state, userId, id);
        row.title = openPencilTitleSchema.parse(title);
        row.updated_at = new Date().toISOString();
        updateDesignDocumentCards(state, row, String(row.title));
        pruneProjectFolders(state, row.workspace_id);
        return dto(row);
      }, projectFolderTables);
    },
    deleteDocument(userId: string, id: string) {
      return database.transaction((state) => {
        const row = documentFor(state, userId, id);
        row.deleted_at = row.updated_at = new Date().toISOString();
        updateDesignDocumentCards(state, row);
        pruneProjectFolders(state, row.workspace_id);
      }, projectFolderTables);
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
    projectForCanvas(userId: string, canvasId: string) {
      const canvas = openPencilCanvasFor(
        { canvases: database.rows("canvases", [canvasId]) },
        canvasId,
      );
      const projectId = String(canvas.project_id);
      const projects = database.rows("projects", [projectId]);
      const workspaceId = String(projects[0]?.workspace_id);
      designProjectFor(
        {
          projects,
          workspaces: database.rows("workspaces", [workspaceId]),
        },
        userId,
        projectId,
        notFound,
      );
      return projectId;
    },
    getCanvasDocument(
      userId: string,
      canvasProjectId: string,
      documentId: string,
    ) {
      const row = documentFor(readState(documentId), userId, documentId);
      const canvasProject = database.rows("projects", [canvasProjectId])[0];
      if (
        !canvasProject ||
        canvasProject.deleted_at ||
        canvasProject.workspace_id !== row.workspace_id
      )
        notFound();
      return dto(row);
    },
    listCanvasDocuments(userId: string, projectId: string, canvasId: string) {
      const canvas = openPencilCanvasFor(
        { canvases: database.rows("canvases", [canvasId]) },
        canvasId,
      );
      if (canvas.project_id !== projectId) notFound();
      const projects = database.rows("projects");
      const workspaceId = projects.find(
        (project) => project.id === projectId,
      )?.workspace_id;
      designProjectFor(
        {
          projects,
          workspaces: database.rows("workspaces", [String(workspaceId)]),
        },
        userId,
        projectId,
        notFound,
      );
      const referenced = new Set(
        workflowCanvasContentSchema
          .parse(canvas.content)
          .nodes.filter((node) => node.type === "open-pencil")
          .map((node) => node.data.designDocumentId),
      );
      const visibleProjects = new Set(
        projects
          .filter(
            (project) =>
              project.workspace_id === workspaceId && !project.deleted_at,
          )
          .map((project) => project.id),
      );
      return database
        .rows("design_documents")
        .filter(
          (row) =>
            row.workspace_id === workspaceId &&
            row.app_id === OPEN_PENCIL_APP_ID &&
            !row.deleted_at &&
            visibleProjects.has(row.project_id) &&
            (row.project_id === projectId || referenced.has(String(row.id))),
        )
        .map(dto);
    },
    async saveDocumentSource(
      userId: string,
      id: string,
      request: OpenPencilSaveDocumentRequest,
      bytes: Buffer,
      options: SaveOptions = {},
    ) {
      const [result] = await saveDocuments(
        userId,
        [{ id, request, bytes }],
        options,
      );
      if (!result) throw new Error("设计稿写入未返回结果。");
      if (result.changed && !options.awaitPreview)
        void preview(userId, result.saved, bytes);
      return result.saved;
    },
    async saveAgentDocuments(
      userId: string,
      writes: DocumentWrite[],
      options: SaveOptions,
    ) {
      return (
        await saveDocuments(userId, writes, { ...options, awaitPreview: true })
      ).map(({ saved }) => saved);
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
