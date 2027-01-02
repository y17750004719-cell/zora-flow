import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, open, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  PHOTOCRAFT_APP_ID,
  PHOTOCRAFT_EDITOR_VERSION,
  PHOTOCRAFT_MIME,
  type PhotoCraftSaveDocumentRequest,
  photocraftDocumentSchema,
} from "@zora/shared";
import {
  type FileDatabase,
  type FileState,
  type RecordData,
  tableRows,
} from "../../database/file-store.js";
import { insertRecord } from "../../database/records.js";
import { localAssetPath } from "../../storage/local-assets.js";
import {
  assignProjectFolder,
  ensureDesignStudio,
  personalWorkspace,
  projectFolderTables,
  pruneProjectFolders,
  updateDesignDocumentCards,
} from "../projects/project-folder-service.js";
import {
  designAssetBucket,
  designProjectFor,
  stageDesignAsset,
} from "./design-document-assets.js";
import { validatePhotoCraftPackage } from "./pcraft-package.js";

const tables = [...projectFolderTables, "asset_objects"];
const defaultIntegrationRoot = fileURLToPath(
  new URL("../../../../../integrations/photocraft/", import.meta.url),
);
const blankTemplateHashes = {
  pcraft: "6a989693150f66df36dca72ecfcf473bb8bb6c019338a215d7e2ec609910f66c",
  png: "59d18ca87ea73c36341a64a2e9d5f9d1aeae99dcf0d6a19fd8077db9db858d55",
};

export class PhotoCraftDocumentError extends Error {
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
  throw new PhotoCraftDocumentError(
    404,
    "design_document_not_found",
    "找不到项目或 PhotoCraft 设计稿。",
  );
}

function dto(row: RecordData) {
  return photocraftDocumentSchema.parse({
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

function authorizeDocument(
  state: FileState,
  row: RecordData | undefined,
  userId: string,
) {
  if (!row || row.deleted_at || row.app_id !== PHOTOCRAFT_APP_ID) notFound();
  const project = designProjectFor(state, userId, row.project_id, notFound);
  if (project.workspace_id !== row.workspace_id) notFound();
  return row;
}

export function createPhotoCraftDocumentService(
  database: FileDatabase,
  warn: (error: unknown, message: string) => void,
  integrationRoot = defaultIntegrationRoot,
) {
  function readDocument(userId: string, id: string) {
    const row = database.rows("design_documents", [id])[0];
    if (!row) notFound();
    const state = {
      projects: database.rows("projects", [String(row.project_id)]),
      workspaces: database.rows("workspaces", [String(row.workspace_id)]),
    };
    return dto(authorizeDocument(state, row, userId));
  }

  async function saveDocumentSnapshot(
    userId: string,
    id: string,
    request: Omit<PhotoCraftSaveDocumentRequest, "projectId"> & {
      projectId?: string;
    },
    bytes: Buffer,
    preview: Buffer,
    folderId?: string,
  ) {
    let stage: string | undefined;
    try {
      return await database.transaction(async (state, moves) => {
        const requested = request.projectId
          ? designProjectFor(state, userId, request.projectId, notFound)
          : undefined;
        const existing = tableRows(state, "design_documents").find(
          (item) => item.id === id,
        );
        const row = existing
          ? authorizeDocument(state, existing, userId)
          : undefined;
        if (row && row.workspace_id !== requested?.workspace_id) notFound();
        if (row?.last_commit_id === request.commitId) return dto(row);
        const revision = row ? Number(row.revision) : 0;
        if (request.baseRevision !== revision) {
          throw new PhotoCraftDocumentError(
            409,
            "revision_conflict",
            "设计稿已有新版本，当前编辑仍保留。",
            revision,
          );
        }
        await validatePhotoCraftPackage(bytes, preview);
        await mkdir(database.storageRoot, { recursive: true, mode: 0o700 });
        stage = await mkdtemp(join(database.storageRoot, ".photocraft-"));
        const workspaceId =
          requested?.workspace_id ?? personalWorkspace(state, userId)?.id;
        if (!workspaceId) notFound();
        const owner = row ?? {
          id: ensureDesignStudio(state, workspaceId, userId).projectId,
          workspace_id: workspaceId,
        };
        const source = await stageDesignAsset(
          database,
          state,
          moves,
          join(stage, "source"),
          owner,
          userId,
          bytes,
          PHOTOCRAFT_MIME,
        );
        const cover = await stageDesignAsset(
          database,
          state,
          moves,
          join(stage, "preview"),
          owner,
          userId,
          preview,
          "image/png",
        );
        const fields = {
          source_asset_id: source.id,
          preview_asset_id: cover.id,
          preview_revision: revision + 1,
          revision: revision + 1,
          editor_version: PHOTOCRAFT_EDITOR_VERSION,
          last_commit_id: request.commitId,
          title: request.title,
          updated_at: new Date().toISOString(),
        };
        const document = row
          ? Object.assign(row, fields)
          : insertRecord(state, "design_documents", {
              ...fields,
              id,
              project_id: owner.id,
              workspace_id: workspaceId,
              app_id: PHOTOCRAFT_APP_ID,
              created_by: userId,
            });
        if (folderId)
          assignProjectFolder(state, workspaceId, `photocraft:${id}`, folderId);
        return dto(document);
      }, tables);
    } finally {
      if (stage) {
        const intent = database.sqlite
          .prepare("SELECT data FROM file_commits WHERE id=1")
          .get() as { data: string } | undefined;
        if (!intent?.data.includes(stage))
          await rm(stage, { force: true, recursive: true }).catch(
            (error: unknown) =>
              warn(error, "Could not remove PhotoCraft staging directory"),
          );
      }
    }
  }
  let template: Promise<[Buffer, Buffer]> | undefined;
  function blankTemplate() {
    const load = async (ext: keyof typeof blankTemplateHashes) => {
      const file = join(
        "templates",
        `blank-${PHOTOCRAFT_EDITOR_VERSION}.${ext}`,
      );
      const bytes = await readFile(join(integrationRoot, file)).catch(
        (error: NodeJS.ErrnoException) => {
          if (
            error.code !== "ENOENT" ||
            integrationRoot === defaultIntegrationRoot
          )
            throw error;
          return readFile(join(defaultIntegrationRoot, file));
        },
      );
      if (
        createHash("sha256").update(bytes).digest("hex") !==
        blankTemplateHashes[ext]
      )
        throw new Error("PhotoCraft 空白模板校验失败。");
      return bytes;
    };
    template ??= Promise.all([load("pcraft"), load("png")]).catch(
      (error: unknown) => {
        template = undefined;
        throw error;
      },
    );
    return template;
  }

  return {
    getDocument: readDocument,
    renameDocument(userId: string, id: string, title: string) {
      return database.transaction((state) => {
        const row = authorizeDocument(
          state,
          tableRows(state, "design_documents").find((item) => item.id === id),
          userId,
        );
        row.title = title;
        row.updated_at = new Date().toISOString();
        updateDesignDocumentCards(state, row, title);
        pruneProjectFolders(state, row.workspace_id);
        return dto(row);
      }, projectFolderTables);
    },
    deleteDocument(userId: string, id: string) {
      return database.transaction((state) => {
        const row = authorizeDocument(
          state,
          tableRows(state, "design_documents").find((item) => item.id === id),
          userId,
        );
        row.deleted_at = row.updated_at = new Date().toISOString();
        updateDesignDocumentCards(state, row);
        pruneProjectFolders(state, row.workspace_id);
      }, projectFolderTables);
    },
    openDocumentSource(userId: string, id: string) {
      return database.withWriteLock(async () => {
        const document = readDocument(userId, id);
        const asset = database.rows("asset_objects", [
          document.sourceAssetId,
        ])[0];
        if (
          !asset ||
          asset.bucket !== designAssetBucket ||
          asset.mime_type !== PHOTOCRAFT_MIME
        )
          throw new Error("PhotoCraft 源稿条目缺失。");
        const file = await open(
          localAssetPath(
            database.storageRoot,
            designAssetBucket,
            String(asset.object_path),
          ),
          "r",
        );
        return { document, stream: file.createReadStream() };
      });
    },
    saveDocumentSnapshot,
    async createBlankDocument(
      userId: string,
      title = "未命名设计稿",
      folderId?: string,
    ) {
      const [bytes, preview] = await blankTemplate();
      const document = await saveDocumentSnapshot(
        userId,
        randomUUID(),
        {
          title,
          baseRevision: 0,
          commitId: randomUUID(),
        },
        bytes,
        preview,
        folderId,
      );
      return { document, projectId: document.projectId };
    },
  };
}

export type PhotoCraftDocumentService = ReturnType<
  typeof createPhotoCraftDocumentService
>;
