import {
  fitRegionSizeToBounds,
  pickNearestAspectRatio,
} from "@zora/addon-sdk/image-size";
import {
  type ImageModelCapabilities,
  PHOTOCRAFT_FILL_MAX_PIXELS,
  type StoredPhotoCraftFill,
  resolveRegionEditStrategy,
  type storedImageToolRequestSchema,
} from "@zora/shared";
import sharp from "sharp";
import { regionEditInstruction } from "../../../agent/erase-instruction.js";

import type { ImageGenerateParams } from "../../../generation/types.js";
import { structuredLogger } from "../../../utils/structured-logger.js";
import {
  buildPhotoCraftFillPrompt,
  preparePhotoCraftFillInputs,
} from "../../editors/photocraft-fill-image.js";
import { readPhotoCraftFillInputs } from "../../editors/photocraft-fill-service.js";
import {
  type eraseProvider,
  prepareEraseAssets,
  prepareExpandAssets,
  prepareUpscaleAsset,
  readEraseAssets,
  readImageToolAsset,
} from "../image-erase.js";
import type { ExecutorContext } from "../job-executor.js";
import { buildRegionEditGenerateParams } from "../region-edit-request.js";
import { buildUpscaleGenerateParams } from "../upscale-request.js";

import type { Database } from "@zora/shared";
import { ImageJobError } from "./image-generation-shared.js";
type JobRow = Database["public"]["Tables"]["background_jobs"]["Row"];
type ImagePayload = Record<string, unknown> & {
  prompt?: string;
  model?: string;
  title?: string;
  node_id?: string;
  input_images?: string[];
};

type ImageEdit =
  | ReturnType<typeof storedImageToolRequestSchema.parse>
  | undefined;

export async function prepareImageToolParams(
  admin: ReturnType<ExecutorContext["getAdminClient"]>,
  ctx: ExecutorContext,
  edit: ImageEdit,
  editProvider: ReturnType<typeof eraseProvider> | undefined,
  editLabel: string,
  workspaceId: string,
  createdBy: string | null,
  jobId: string,
  model: string,
  initialParams: ImageGenerateParams,
) {
  let params = initialParams;
  const assetScope = { workspaceId, userId: createdBy ?? "" };
  const regionEdit =
    edit?.operation === "cutout" || edit?.operation === "upscale"
      ? undefined
      : edit;
  if (edit?.operation === "upscale") {
    const original = await readImageToolAsset(
      admin,
      ctx.env,
      edit.imageAssetId,
      assetScope,
    );
    const image = await prepareUpscaleAsset(original);
    params = buildUpscaleGenerateParams(
      params,
      image,
      editProvider?.modelInfo.imageCapabilities,
      edit.resolution,
    );
    structuredLogger.info("image_upscale_params_resolved", {
      jobId,
      model,
      width: image.width,
      height: image.height,
      size: params.size,
      resolution: params.resolution,
      requestedResolution: edit.resolution,
      aspectRatio: params.aspectRatio,
    });
  }
  const region =
    regionEdit?.operation === "expand"
      ? await prepareExpandAssets(
          await readImageToolAsset(
            admin,
            ctx.env,
            regionEdit.imageAssetId,
            assetScope,
          ),
          regionEdit.expand,
          regionEdit.resolution,
        )
      : regionEdit
        ? await prepareEraseAssets(
            ...(await readEraseAssets(admin, ctx.env, regionEdit, assetScope)),
          )
        : undefined;
  if (edit?.operation === "cutout") {
    const input = await readImageToolAsset(
      admin,
      ctx.env,
      edit.imageAssetId,
      assetScope,
    );
    const { data: original, info } = await sharp(input, {
      limitInputPixels: 24_000_000,
    })
      .rotate()
      .png()
      .toBuffer({ resolveWithObject: true });
    params.inputImages = [
      `data:image/png;base64,${original.toString("base64")}`,
    ];
    params.outputFormat = "png";
    params.background = "transparent";
    const caps = editProvider?.modelInfo.imageCapabilities;
    const customSize = caps?.customSize;
    if (customSize) {
      const fitted = fitRegionSizeToBounds(info.width, info.height, customSize);
      if (fitted) params.size = `${fitted.width}x${fitted.height}`;
      else if (caps.resolutions.includes("auto")) params.resolution = "auto";
    } else if (caps?.providerAspectRatio) {
      params.aspectRatioMode = "provider";
    } else if (caps?.aspectRatios?.length) {
      params.aspectRatio = pickNearestAspectRatio(
        info.width,
        info.height,
        caps.aspectRatios,
      );
    }
    params.prompt =
      "Remove the background entirely and keep only the main subject from the reference image. Preserve the subject’s shape, colors, details, and edges. Use a transparent background without any added elements.";
  }
  if (region && regionEdit) {
    try {
      params.prompt = await regionEditInstruction(
        ctx.env,
        region.original,
        region.marked,
        regionEdit.operation,
        regionEdit.note,
      );
    } catch {
      throw new ImageJobError(
        "erase_instruction_failed",
        `默认 Agent 未能生成${editLabel}指令。请核对模型连接后重试。`,
      );
    }
    params = await buildRegionEditGenerateParams(
      params,
      region,
      editProvider?.modelInfo.imageCapabilities,
      regionEdit.operation === "expand" ? regionEdit.resolution : undefined,
    );
  }

  return { params, region };
}

export async function preparePhotoCraftFillParams(
  env: ExecutorContext["env"],
  fill: StoredPhotoCraftFill,
  caps: ImageModelCapabilities,
  model: string,
): Promise<ImageGenerateParams> {
  const strategy = resolveRegionEditStrategy(caps);
  if (!strategy)
    throw new ImageJobError(
      "unsupported_option",
      "所选模型不支持 PhotoCraft 选区填充。",
    );
  const files = await readPhotoCraftFillInputs(env, fill);
  const { source, editMask, guide } = await preparePhotoCraftFillInputs(
    files.image,
    files.mask,
    fill.snapshot.crop,
    strategy,
  );
  const references = await Promise.all(
    files.references.map((bytes) =>
      sharp(bytes, { limitInputPixels: PHOTOCRAFT_FILL_MAX_PIXELS })
        .rotate()
        .resize(2048, 2048, { fit: "inside", withoutEnlargement: true })
        .toColourspace("srgb")
        .png()
        .toBuffer(),
    ),
  );
  const png = (bytes: Buffer) =>
    `data:image/png;base64,${bytes.toString("base64")}`;
  return {
    model,
    prompt: buildPhotoCraftFillPrompt(fill.prompt, strategy, references.length),
    inputImages: [source, ...(guide ? [guide] : []), ...references].map(png),
    ...(editMask ? { editMask } : {}),
    ...(caps.outputFormats.includes("png") ? { outputFormat: "png" } : {}),
    ...(fill.quality ? { quality: fill.quality } : {}),
    ...(fill.resolution ? { resolution: fill.resolution } : {}),
    aspectRatio: "1:1",
  };
}
