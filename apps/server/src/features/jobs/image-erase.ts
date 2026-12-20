import {
  buildExpandAssets,
  validateExpandAssets as checkExpandAssets,
} from "@zora/addon-sdk/image-expand";
import {
  type ImageExpandPadding,
  type ImageExpandResolution,
  type ImageRegionEditRequest,
  MAX_IMAGE_EXPAND_DIMENSION,
  type RegionEditOperation,
  imageToolModelBindingFor,
} from "@zora/shared";
import sharp from "sharp";
import type { ServerEnv } from "../../config/env.js";
import type { LocalClient } from "../../database/user.js";
import {
  getAvailableImageModels,
  getImageProvider,
} from "../../generation/providers/registry.js";
import { readLocalAsset } from "../../storage/local-assets.js";
import { JobServiceError } from "./job-service.js";

const IMAGE_TOOL_PIXEL_LIMIT = 24_000_000;

export function eraseProvider(
  env: ServerEnv,
  binding: ImageRegionEditRequest["binding"],
  operation: RegionEditOperation | "cutout" | "upscale" | "decompose" = "erase",
) {
  const model = `${binding.connectionId}:${binding.modelId}`;
  const entry = getAvailableImageModels(operation === "decompose").find(
    (item) =>
      item.id === model &&
      item.provider === binding.connectionId &&
      imageToolModelBindingFor(item, operation),
  );
  if (
    !entry ||
    !env.providerConnections.some(
      (connection) =>
        connection.enabled &&
        connection.apiKey &&
        connection.providerId === entry.providerId &&
        connection.connectionId === entry.connectionId &&
        connection.protocol === entry.protocol &&
        connection.models.includes(binding.modelId),
    )
  ) {
    throw new JobServiceError(
      "job_create_failed",
      "局部编辑模型连接未启用或不支持该型号。",
      400,
    );
  }
  const provider = getImageProvider(entry.provider);
  return { model, provider, modelInfo: entry };
}

function upscaleInputError() {
  return new JobServiceError(
    "job_create_failed",
    "高清原图无法读取或超过 2400 万像素上限。",
    400,
  );
}

export async function validateUpscaleAsset(original: Buffer) {
  try {
    const image = sharp(original, { limitInputPixels: IMAGE_TOOL_PIXEL_LIMIT });
    const { autoOrient } = await image.metadata();
    if (
      !(
        autoOrient.width > 0 &&
        autoOrient.height > 0 &&
        autoOrient.width * autoOrient.height <= IMAGE_TOOL_PIXEL_LIMIT
      )
    )
      throw upscaleInputError();
    await image.stats();
  } catch {
    throw upscaleInputError();
  }
}

export async function prepareUpscaleAsset(original: Buffer) {
  try {
    const { data, info } = await sharp(original, {
      limitInputPixels: IMAGE_TOOL_PIXEL_LIMIT,
    })
      .rotate()
      .png()
      .toBuffer({ resolveWithObject: true });
    return {
      dataUrl: `data:image/png;base64,${data.toString("base64")}`,
      width: info.width,
      height: info.height,
    };
  } catch {
    throw upscaleInputError();
  }
}

export async function readEraseAssets(
  client: LocalClient,
  env: ServerEnv,
  request: Pick<ImageRegionEditRequest, "imageAssetId" | "selectionAssetId">,
  scope: { workspaceId: string; userId: string },
) {
  return Promise.all([
    readImageToolAsset(client, env, request.imageAssetId, scope),
    readImageToolAsset(client, env, request.selectionAssetId, scope, true),
  ]);
}

export async function readImageToolAsset(
  client: LocalClient,
  env: ServerEnv,
  id: string,
  scope: { workspaceId: string; userId: string },
  selection = false,
) {
  const { data } = await client
    .from("asset_objects")
    .select(
      "bucket, object_path, mime_type, byte_size, workspace_id, created_by",
    )
    .eq("id", id)
    .single();
  // Uploads are content-addressed across projects in the same workspace.
  if (
    !data ||
    data.bucket !== "project-assets" ||
    data.workspace_id !== scope.workspaceId ||
    data.created_by !== scope.userId ||
    ![
      "image/png",
      "image/jpeg",
      "image/webp",
      "image/gif",
      "image/avif",
    ].includes(data.mime_type ?? "") ||
    data.byte_size === null ||
    data.byte_size >
      (data.object_path.startsWith(
        `${scope.workspaceId}/content/${scope.userId}/`,
      )
        ? 100
        : 25) *
        1024 *
        1024 ||
    (selection && data.mime_type !== "image/png")
  )
    throw new JobServiceError(
      "job_create_failed",
      "没有权限读取局部编辑素材，或素材格式不受支持。",
      403,
    );
  return readLocalAsset(env.localStorageRoot, data.bucket, data.object_path);
}

export async function validateRegionEditAssets(
  original: Buffer,
  selection: Buffer,
) {
  const mask = sharp(selection, { limitInputPixels: IMAGE_TOOL_PIXEL_LIMIT });
  let width: number;
  let height: number;
  let alpha: Buffer;
  try {
    const image = await sharp(original, {
      limitInputPixels: IMAGE_TOOL_PIXEL_LIMIT,
    }).metadata();
    const meta = await mask.metadata();
    ({ width, height } = image.autoOrient);
    if (
      meta.format !== "png" ||
      !meta.hasAlpha ||
      meta.width !== width ||
      meta.height !== height
    )
      throw new Error("Selection does not match the original image");
    alpha = await mask.extractChannel("alpha").raw().toBuffer();
  } catch {
    throw new JobServiceError(
      "job_create_failed",
      "选区必须是与原图像素尺寸一致的透明 PNG。",
      400,
    );
  }
  if (
    !alpha.some((value) => value > 0) ||
    !alpha.some((value) => value === 0)
  ) {
    throw new JobServiceError(
      "job_create_failed",
      "请标记要编辑的部分区域。",
      400,
    );
  }
  return { width, height, alpha };
}

export async function prepareEraseAssets(original: Buffer, selection: Buffer) {
  const { width, height, alpha } = await validateRegionEditAssets(
    original,
    selection,
  );
  const clean = await sharp(original, {
    limitInputPixels: IMAGE_TOOL_PIXEL_LIMIT,
  })
    .rotate()
    .ensureAlpha()
    .png()
    .toBuffer();
  return buildRegionEditAssets(clean, width, height, alpha);
}

export async function validateExpandAssets(
  original: Buffer,
  expand: ImageExpandPadding,
  resolution?: ImageExpandResolution,
) {
  try {
    await checkExpandAssets(original, expand, {
      maxEdge: resolution === "2k" ? 2048 : MAX_IMAGE_EXPAND_DIMENSION,
    });
  } catch (error) {
    throw new JobServiceError(
      "job_create_failed",
      error instanceof Error ? error.message : "无法读取扩图素材。",
      400,
    );
  }
}

export async function prepareExpandAssets(
  original: Buffer,
  expand: ImageExpandPadding,
  resolution?: ImageExpandResolution,
) {
  const { clean, width, height, alpha } = await buildExpandAssets(
    original,
    expand,
    { maxEdge: resolution === "2k" ? 2048 : MAX_IMAGE_EXPAND_DIMENSION },
  );
  return buildRegionEditAssets(clean, width, height, alpha);
}

async function buildRegionEditAssets(
  clean: Buffer,
  width: number,
  height: number,
  alpha: Buffer,
) {
  const rgba = Buffer.alloc(alpha.length * 4, 255);
  for (let i = 0; i < alpha.length; i++) {
    rgba[i * 4 + 1] = 0;
    rgba[i * 4 + 3] = Math.round((alpha[i] ?? 0) * 0.62);
  }
  const marked = await sharp(clean)
    .composite([{ input: rgba, raw: { width, height, channels: 4 } }])
    .png()
    .toBuffer();
  const png = (data: Buffer) =>
    `data:image/png;base64,${data.toString("base64")}`;
  return {
    original: png(clean),
    marked: png(marked),
    selection: alpha,
    width,
    height,
  };
}
