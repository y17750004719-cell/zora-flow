import { createHash } from "node:crypto";
import { type FileHandle, open } from "node:fs/promises";
import type { AssetBucket, AssetObject, Database } from "@zora/shared";

import type { AuthenticatedUser, LocalClient } from "../../database/user.js";
import {
  validateFileSize,
  validateFileType,
} from "../../lib/file-validation.js";
import { sanitizeSvg } from "../../lib/svg-sanitizer.js";
import { DeletionError, createTrashService } from "../cleanup/trash-service.js";

import {
  LocalAssetError as UploadServiceError,
  localAssetPath,
  localAssetUrl,
  readLocalAsset,
  unlinkLocalAsset,
  writeLocalAsset,
} from "../../storage/local-assets.js";
export {
  LocalAssetError as UploadServiceError,
  listLocalAssetNames,
  localAssetUrl,
  localStorageObjectUrl,
  readLocalAsset,
  removeLocalAsset,
  writeLocalAsset,
} from "../../storage/local-assets.js";

export type UploadFileInput = {
  maxFileSize?: 26214400 | undefined;
  bucket: AssetBucket;
  fileName: string;
  fileBuffer: Buffer;
  mimeType: string;
  workspaceId: string;
  projectId?: string | undefined;
  canvasId?: string | undefined;
};

export type OpenAssetFile = {
  handle: FileHandle;
  mimeType: string;
  length: number;
  version: string;
};

export type UploadService = {
  uploadFile(
    user: AuthenticatedUser,
    input: UploadFileInput,
  ): Promise<{ asset: AssetObject; url: string }>;

  getAssetUrl(user: AuthenticatedUser, assetId: string): Promise<string>;

  deleteAsset(user: AuthenticatedUser, assetId: string): Promise<void>;
  openAssetFile(
    user: AuthenticatedUser,
    assetId: string,
  ): Promise<OpenAssetFile>;
};

const SIGNED_URL_EXPIRY_SECONDS = 3600;

export function createUploadService(options: {
  createUserClient: (accessToken: string) => LocalClient;
  localStorageRoot?: string;
  localBaseUrl?: string;
}): UploadService {
  const localStorageRoot = options.localStorageRoot;
  const localBaseUrl = options.localBaseUrl ?? "http://localhost:3001";
  return {
    async uploadFile(user, sourceInput) {
      try {
        validateFileSize(
          sourceInput.fileBuffer.length,
          sourceInput.maxFileSize,
        );
      } catch (error) {
        throw new UploadServiceError(
          "upload_failed",
          error instanceof Error ? error.message : "Invalid upload file.",
          400,
        );
      }
      let input = sourceInput;
      if (input.mimeType === "image/svg+xml") {
        try {
          input = {
            ...input,
            fileBuffer: sanitizeSvg(input.fileBuffer),
            fileName: `${input.fileName.replace(/\.[^./\\]*$/, "")}.svg`,
          };
        } catch {
          throw new UploadServiceError(
            "upload_failed",
            "Invalid or unsupported SVG file.",
            400,
          );
        }
      }
      const client = options.createUserClient(user.accessToken);

      if (input.canvasId) {
        if (!input.projectId) {
          throw new UploadServiceError(
            "upload_failed",
            "A project is required for canvas uploads.",
            400,
          );
        }
        const { data: canvas, error } = await client
          .from("canvases")
          .select("project_id")
          .eq("id", input.canvasId)
          .maybeSingle();
        if (error || canvas?.project_id !== input.projectId) {
          throw new UploadServiceError(
            "upload_failed",
            "Canvas does not belong to the selected project.",
            400,
          );
        }
      }

      try {
        if (input !== sourceInput)
          validateFileSize(input.fileBuffer.length, input.maxFileSize);
        await validateFileType(input.fileBuffer, input.mimeType);
      } catch (error) {
        throw new UploadServiceError(
          "upload_failed",
          error instanceof Error ? error.message : "Invalid upload file.",
          400,
        );
      }

      const sha256 = createHash("sha256")
        .update(input.fileBuffer)
        .digest("hex");
      if (localStorageRoot) {
        const { data: existing, error: lookupError } = await client
          .from("asset_objects")
          .select("*")
          .eq("workspace_id", input.workspaceId)
          .eq("bucket", input.bucket)
          .eq("sha256", sha256)
          .limit(1)
          .maybeSingle();
        if (lookupError)
          throw new UploadServiceError(
            "upload_failed",
            lookupError.message,
            500,
          );
        if (existing) {
          try {
            await writeLocalAsset(
              localStorageRoot,
              input.bucket,
              existing.object_path,
              input.fileBuffer,
            );
          } catch (error) {
            if (
              (error as NodeJS.ErrnoException).code !== "EEXIST" ||
              !input.fileBuffer.equals(
                await readLocalAsset(
                  localStorageRoot,
                  input.bucket,
                  existing.object_path,
                ),
              )
            )
              throw error;
          }
          return {
            asset: mapAssetRow(existing),
            url: localAssetUrl(localBaseUrl, existing.id),
          };
        }
      }
      const objectPath = localStorageRoot
        ? `${input.workspaceId}/content/${sha256}`
        : buildObjectPath(
            input.workspaceId,
            input.projectId,
            input.canvasId,
            input.fileName,
          );

      let storageError: { message: string } | null = null;
      if (localStorageRoot) {
        try {
          try {
            await writeLocalAsset(
              localStorageRoot,
              input.bucket,
              objectPath,
              input.fileBuffer,
            );
          } catch (error) {
            if (
              (error as NodeJS.ErrnoException).code !== "EEXIST" ||
              !input.fileBuffer.equals(
                await readLocalAsset(
                  localStorageRoot,
                  input.bucket,
                  objectPath,
                ),
              )
            )
              throw error;
          }
        } catch (error) {
          storageError = {
            message: error instanceof Error ? error.message : "write failed",
          };
        }
      } else {
        const result = await client.storage
          .from(input.bucket)
          .upload(objectPath, input.fileBuffer, {
            contentType: input.mimeType,
            upsert: false,
          });
        storageError = result.error;
      }

      if (storageError) {
        throw new UploadServiceError(
          "upload_failed",
          `Storage upload failed: ${storageError.message}`,
          500,
        );
      }

      const metadata = {
        workspace_id: input.workspaceId,
        bucket: input.bucket,
        object_path: objectPath,
        mime_type: input.mimeType,
        byte_size: input.fileBuffer.length,
        sha256,
        created_by: user.id,
        ...(input.projectId ? { project_id: input.projectId } : {}),
      };
      const query = client.from("asset_objects");
      const { data: assetRow, error: insertError } = await (localStorageRoot
        ? query.upsert(metadata, {
            onConflict: "bucket,object_path",
            ignoreDuplicates: true,
          })
        : query.insert(metadata)
      )
        .select(
          "id, bucket, object_path, mime_type, byte_size, workspace_id, project_id, created_at",
        )
        .single();

      if (insertError || !assetRow) {
        // Clean up the uploaded file on DB insert failure
        await removeStoredAsset(
          client,
          localStorageRoot,
          input.bucket,
          objectPath,
        );
        throw new UploadServiceError(
          "upload_failed",
          "Failed to record asset metadata.",
          500,
        );
      }

      let url: string;
      try {
        url = localStorageRoot
          ? localAssetUrl(localBaseUrl, assetRow.id)
          : await getAssetUrl(client, input.bucket, objectPath);
      } catch (error) {
        await removeStoredAsset(
          client,
          localStorageRoot,
          input.bucket,
          objectPath,
        );
        await client.from("asset_objects").delete().eq("id", assetRow.id);
        throw error;
      }

      return {
        asset: mapAssetRow(assetRow),
        url,
      };
    },

    async getAssetUrl(user, assetId) {
      const client = options.createUserClient(user.accessToken);

      const { data: assetRow, error } = await client
        .from("asset_objects")
        .select("bucket, object_path")
        .eq("id", assetId)
        .single();

      if (error || !assetRow) {
        throw new UploadServiceError(
          "asset_not_found",
          "Asset not found.",
          404,
        );
      }

      return localStorageRoot
        ? localAssetUrl(localBaseUrl, assetId)
        : getAssetUrl(client, assetRow.bucket, assetRow.object_path);
    },

    async deleteAsset(user, assetId) {
      const client = options.createUserClient(user.accessToken);
      try {
        await createTrashService(client).deleteAsset(assetId);
      } catch (error) {
        throw new UploadServiceError(
          error instanceof DeletionError && error.statusCode === 404
            ? "asset_not_found"
            : "upload_failed",
          error instanceof DeletionError
            ? error.message
            : "Failed to delete asset.",
          error instanceof DeletionError ? error.statusCode : 500,
        );
      }
    },

    openAssetFile,
  };

  async function openAssetFile(user: AuthenticatedUser, assetId: string) {
    if (!localStorageRoot) {
      throw new UploadServiceError(
        "asset_not_found",
        "Local asset storage is disabled.",
        404,
      );
    }
    const { data: asset, error } = await options
      .createUserClient(user.accessToken)
      .from("asset_objects")
      .select("bucket, object_path, mime_type")
      .eq("id", assetId)
      .single();
    if (error || !asset) {
      throw new UploadServiceError("asset_not_found", "Asset not found.", 404);
    }
    let handle: FileHandle | undefined;
    try {
      handle = await open(
        localAssetPath(localStorageRoot, asset.bucket, asset.object_path),
        "r",
      );
      const stat = await handle.stat({ bigint: true });
      if (!stat.isFile()) throw new Error("Expected a regular asset file.");
      const contentHash = /\/content\/([a-f0-9]{64})$/.exec(
        asset.object_path,
      )?.[1];
      const version = createHash("sha256")
        .update(
          `${contentHash ?? ""}:${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`,
        )
        .digest("hex");
      return {
        handle,
        mimeType: asset.mime_type ?? "application/octet-stream",
        length: Number(stat.size),
        version,
      };
    } catch {
      await handle?.close();
      throw new UploadServiceError("asset_not_found", "Asset not found.", 404);
    }
  }
}

async function removeStoredAsset(
  client: LocalClient,
  root: string | undefined,
  bucket: string,
  objectPath: string,
) {
  if (root) {
    // A content-addressed file may already serve another upload; orphan GC owns cleanup.
    if (!objectPath.includes("/content/"))
      await unlinkLocalAsset(root, bucket, objectPath);
  } else {
    await client.storage.from(bucket).remove([objectPath]);
  }
}

function buildObjectPath(
  workspaceId: string,
  projectId: string | undefined,
  canvasId: string | undefined,
  fileName: string,
): string {
  const timestamp = Date.now();
  const safeName = fileName.replace(/[^a-zA-Z0-9._-]/g, "_");
  if (canvasId) {
    return `${workspaceId}/canvas-files/${canvasId}/${timestamp}-${safeName}`;
  }
  if (projectId) {
    return `${workspaceId}/${projectId}/${timestamp}-${safeName}`;
  }
  return `${workspaceId}/${timestamp}-${safeName}`;
}

async function getAssetUrl(
  client: LocalClient,
  bucket: string,
  objectPath: string,
): Promise<string> {
  // Generated and uploaded assets live in private buckets. Always issue a
  // short-lived URL so callers never depend on a bucket's public setting.
  return createSignedUrl(client, bucket, objectPath);
}

async function createSignedUrl(
  client: LocalClient,
  bucket: string,
  objectPath: string,
): Promise<string> {
  const { data, error } = await client.storage
    .from(bucket)
    .createSignedUrl(objectPath, SIGNED_URL_EXPIRY_SECONDS);

  if (error || !data?.signedUrl) {
    throw new UploadServiceError(
      "upload_failed",
      "Failed to generate signed URL.",
      500,
    );
  }

  return data.signedUrl;
}

function mapAssetRow(
  row: Database["public"]["Tables"]["asset_objects"]["Row"],
): AssetObject {
  return {
    id: row.id,
    bucket: row.bucket as AssetBucket,
    objectPath: row.object_path,
    mimeType: row.mime_type,
    byteSize: row.byte_size,
    workspaceId: row.workspace_id,
    projectId: row.project_id,
    createdAt: row.created_at,
  };
}
