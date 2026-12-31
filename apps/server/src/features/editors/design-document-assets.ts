import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import {
  type FileDatabase,
  type FileMove,
  type FileState,
  type RecordData,
  tableRows,
} from "../../database/file-store.js";
import { insertRecord, isVisibleRecord } from "../../database/records.js";
import { localAssetPath } from "../../storage/local-assets.js";

export const designAssetBucket = "project-assets";
const bucket = designAssetBucket;

export function designProjectFor(
  state: FileState,
  userId: string,
  projectId: unknown,
  notFound: () => never,
) {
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

export async function stageDesignAsset(
  database: FileDatabase,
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
