import type { storedImageToolRequestSchema } from "@zora/shared";
import sharp from "sharp";
import { sanitizeSvg } from "../../../lib/svg-sanitizer.js";
import { insertGeneratedMedia } from "../../canvas/generated-media-writer.js";
import {
  findGeneratedAsset,
  retryTransientDownload,
  writeGeneratedBuffer,
} from "./executor-shared.js";

import type {
  GeneratedImage,
  ImageGenerateParams,
} from "../../../generation/types.js";
import { downloadImageBuffer } from "../../../generation/utils.js";
import { localAssetUrl } from "../../uploads/upload-service.js";
import type { ExecutorContext } from "../job-executor.js";

import type { Database } from "@zora/shared";
import {
  ImageJobError,
  getFileExtension,
  getMimeType,
} from "./image-generation-shared.js";
type JobRow = Database["public"]["Tables"]["background_jobs"]["Row"];
type ImagePayload = Record<string, unknown> & {
  prompt?: string;
  model?: string;
  title?: string;
  node_id?: string;
  input_images?: string[];
};

import type { ProviderConnection } from "../../../config/env.js";
type ImageEdit =
  | ReturnType<typeof storedImageToolRequestSchema.parse>
  | undefined;

export async function downloadAndValidateGeneratedImage(
  admin: ReturnType<ExecutorContext["getAdminClient"]>,
  ctx: ExecutorContext,
  jobId: string,
  jobRow: JobRow,
  initialGenerated: GeneratedImage,
  params: ImageGenerateParams,
  edit: ImageEdit,
  model: string,
  providerConnection: ProviderConnection | undefined,
  lap: (label: string) => void,
) {
  let generated = initialGenerated;
  let buffer: Buffer;
  try {
    const generatedOutput = generated;
    buffer = await retryTransientDownload(
      (attempt) =>
        generatedOutput.url.startsWith("data:") || !ctx.downloadRemoteAsset
          ? downloadImageBuffer(
              generatedOutput.url,
              `Failed to download generated image from ${model}`,
              ctx.signal,
            )
          : ctx.downloadRemoteAsset(generatedOutput.url, {
              maxBytes: 512 * 1024 * 1024,
              headersTimeoutMs: 30_000,
              idleTimeoutMs: 45_000,
              totalTimeoutMs: 300_000,
              logContext: { jobId, jobType: "image_generation", attempt },
              proxy: providerConnection?.proxy,
              ...(ctx.signal ? { signal: ctx.signal } : {}),
            }),
      ctx.signal,
      { logContext: { jobId, jobType: "image_generation" } },
    );
  } catch (error) {
    if (
      jobRow.vendor_prediction_id &&
      [401, 403, 404, 410].includes(
        Number((error as { statusCode?: number })?.statusCode),
      )
    )
      await admin
        .from("background_jobs")
        .update({ vendor_output: null })
        .eq("id", jobId);
    throw new ImageJobError(
      "image_download_failed",
      `图片下载失败：${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }

  let metadata: Partial<sharp.Metadata>;
  const isSvg =
    params.outputFormat === "svg" || generated.mimeType === "image/svg+xml";
  if (isSvg) {
    try {
      buffer = sanitizeSvg(buffer);
      generated = { ...generated, mimeType: "image/svg+xml" };
    } catch {
      throw new ImageJobError(
        "image_download_invalid",
        "供应商返回的 SVG 无效或包含不支持的内容。",
      );
    }
  }
  try {
    metadata = await sharp(buffer).metadata();
  } catch (error) {
    if (isSvg) metadata = {};
    else
      throw new ImageJobError(
        "image_download_invalid",
        `下载的图片无法解析：${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
  }
  if (
    edit?.operation === "cutout" &&
    (metadata.format !== "png" ||
      !metadata.hasAlpha ||
      (await sharp(buffer).stats()).isOpaque)
  ) {
    throw new ImageJobError(
      "image_download_invalid",
      "抠图模型未返回带透明背景的 PNG。",
    );
  }
  generated = {
    ...generated,
    width: metadata.width ?? generated.width,
    height: metadata.height ?? generated.height,
    mimeType: isSvg
      ? "image/svg+xml"
      : getMimeType(metadata.format, generated.mimeType),
  };

  const { error: downloadStateError } = await admin
    .from("background_jobs")
    .update({ download_completed_at: new Date().toISOString() })
    .eq("id", jobId);
  if (downloadStateError) {
    throw new ImageJobError(
      "job_state_persist_failed",
      `Failed to record completed image download: ${downloadStateError.message}`,
    );
  }
  lap("image_download_done");

  return { buffer, generated };
}

export async function storeAndPlaceGeneratedImage(
  admin: ReturnType<ExecutorContext["getAdminClient"]>,
  ctx: ExecutorContext,
  jobId: string,
  jobRow: JobRow,
  payload: ImagePayload,
  generated: GeneratedImage,
  buffer: Buffer,
  edit: ImageEdit,
  editLabel: string,
  workspaceId: string,
  createdBy: string | null,
  model: string,
  lap: (label: string) => void,
) {
  const objectPath = `${workspaceId}/generated/${jobId}.${getFileExtension(generated.mimeType)}`;
  try {
    await writeGeneratedBuffer(ctx, objectPath, buffer);
  } catch (error) {
    throw new ImageJobError(
      "storage_upload_failed",
      `图片存储失败：${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  lap("storage_upload_done");

  let assetId: string | undefined;
  const { data: existingAsset, error: lookupError } = await findGeneratedAsset(
    admin,
    objectPath,
  );
  if (lookupError) {
    throw new ImageJobError(
      "asset_record_failed",
      `图片记录查询失败：${lookupError.message}`,
    );
  }
  if (typeof existingAsset?.id === "string") {
    assetId = existingAsset.id;
  } else {
    const { data: assetRow, error: assetError } = await admin
      .from("asset_objects")
      .insert({
        workspace_id: workspaceId,
        ...(edit ? { project_id: jobRow.project_id } : {}),
        bucket: "project-assets",
        object_path: objectPath,
        mime_type: generated.mimeType,
        byte_size: buffer.length,
        ...(createdBy ? { created_by: createdBy } : {}),
      })
      .select("id")
      .single();
    if (assetError || !assetRow) {
      throw new ImageJobError(
        "asset_record_failed",
        `图片记录创建失败：${assetError?.message ?? "unknown error"}`,
      );
    }
    assetId = assetRow.id as string;
  }

  lap("asset_record_done");
  const signedUrl = localAssetUrl(`http://localhost:${ctx.env.port}`, assetId);

  const mediaResult = {
    asset_id: assetId,
    signed_url: signedUrl,
    object_path: objectPath,
    width: generated.width,
    height: generated.height,
    mime_type: generated.mimeType,
  };
  const placement =
    jobRow.canvas_id && !payload.node_id
      ? await insertGeneratedMedia(
          admin,
          jobRow.canvas_id,
          jobId,
          mediaResult,
          edit
            ? {
                model,
                title: `${editLabel}结果`,
                eraseSourceNodeId: edit.sourceNodeId,
              }
            : payload,
        )
      : {};
  lap("total");
  return { ...mediaResult, ...placement };
}
