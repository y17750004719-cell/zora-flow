import {
  MAX_IMAGE_EXPAND_DIMENSION,
  MAX_IMAGE_EXPAND_PADDING,
} from "@zora/addon-sdk/image-size";
import { z } from "zod";

import {
  type ImageModelCapabilities,
  isLayerDecompositionOnlyModel,
} from "./image-generation.js";

type ImageToolModel = {
  id: string;
  providerId?: string;
  connectionId?: string;
  model?: string;
  protocol?: string | undefined;
  imageCapabilities?: ImageModelCapabilities;
};

export type RegionEditStrategy = "mask" | "reference-images";

export function resolveRegionEditStrategy(
  capabilities: ImageModelCapabilities | undefined,
): RegionEditStrategy | undefined {
  if (!capabilities) return undefined;
  if (capabilities.supportsEditMask === true) return "mask";
  if (
    capabilities.inputModes.includes("image-to-image") &&
    (capabilities.maxInputImages ?? 1) >= 2
  )
    return "reference-images";
}

export function supportsImageUpscale(
  capabilities: ImageModelCapabilities | undefined,
): capabilities is ImageModelCapabilities {
  return (
    !!capabilities &&
    !isLayerDecompositionOnlyModel(capabilities) &&
    capabilities.inputModes.includes("image-to-image")
  );
}

export function imageToolModelBindingFor(
  model: ImageToolModel,
  operation: RegionEditOperation | "cutout" | "upscale" | "decompose",
) {
  if (operation === "upscale")
    return supportsImageUpscale(model.imageCapabilities)
      ? imageToolConnection(model)
      : undefined;
  if (operation === "decompose") {
    if (model.imageCapabilities?.layerDecomposition)
      return imageToolConnection(model);
    return;
  }
  if (operation !== "cutout") {
    if (resolveRegionEditStrategy(model.imageCapabilities))
      return imageToolConnection(model);
    return;
  }
  const capabilities = model.imageCapabilities;
  if (
    capabilities?.backgrounds?.includes("transparent") &&
    capabilities.inputModes.includes("image-to-image") &&
    capabilities.outputFormats.includes("png")
  )
    return imageToolConnection(model);
}

function imageToolConnection(model: ImageToolModel) {
  if (!model.providerId || !model.connectionId || !model.model) return;
  const connectionId = `${model.providerId}/${model.connectionId}`;
  if (model.id === `${connectionId}:${model.model}`)
    return { connectionId, modelId: model.model };
}

export const imageEraseBindingSchema = z.object({
  connectionId: z.string().min(1).max(256),
  modelId: z.string().min(1).max(256),
});

export const imageEraseRequestSchema = z
  .object({
    canvasId: z.string().uuid(),
    sourceNodeId: z.string().min(1).max(512),
    imageAssetId: z.string().uuid(),
    selectionAssetId: z.string().uuid(),
    binding: imageEraseBindingSchema,
    note: z.string().trim().max(2000).default(""),
    requestId: z.string().uuid(),
  })
  .strict();

const regionEditOperationSchema = z.enum(["erase", "repaint", "expand"]);
const selectionOperationSchema = regionEditOperationSchema.exclude(["expand"]);
export type RegionEditOperation = z.infer<typeof regionEditOperationSchema>;

export const imageRegionEditRequestSchema = imageEraseRequestSchema.extend({
  operation: selectionOperationSchema,
});
export const storedImageRegionEditRequestSchema =
  imageRegionEditRequestSchema.extend({
    operation: selectionOperationSchema.default("erase"),
  });
export type ImageRegionEditRequest = z.infer<
  typeof imageRegionEditRequestSchema
>;

export { MAX_IMAGE_EXPAND_DIMENSION, MAX_IMAGE_EXPAND_PADDING };
const expandSide = z.number().int().min(0).max(MAX_IMAGE_EXPAND_PADDING);
export const expandPaddingSchema = z
  .strictObject({
    left: expandSide,
    top: expandSide,
    right: expandSide,
    bottom: expandSide,
  })
  .refine(({ left, top, right, bottom }) => left + top + right + bottom > 0);
export type ImageExpandPadding = z.infer<typeof expandPaddingSchema>;

export const expandResolutionSchema = z.enum(["2k", "4k"]);
export type ImageExpandResolution = z.infer<typeof expandResolutionSchema>;

export const upscaleResolutionSchema = z.enum(["2k", "4k", "8k"]);
export type ImageUpscaleResolution = z.infer<typeof upscaleResolutionSchema>;
export const IMAGE_UPSCALE_RESOLUTIONS = upscaleResolutionSchema.options;

export function upscaleResolutionSupport(
  capabilities?: ImageModelCapabilities,
) {
  const unsupported = {
    supports2k: false,
    supports4k: false,
    supports8k: false,
  };
  if (!supportsImageUpscale(capabilities)) return unsupported;
  const tiers = capabilities.resolutions
    .filter((value) => /^\d+(?:\.\d+)?k$/i.test(value))
    .map((value) => value.toLowerCase());
  if (tiers.length)
    return {
      supports2k: tiers.includes("2k"),
      supports4k: tiers.includes("4k"),
      supports8k: tiers.includes("8k"),
    };
  if (capabilities.customSize) {
    const { maxEdge, maxArea } = capabilities.customSize;
    return {
      supports2k: maxEdge >= 2048 && maxArea >= 2_097_152,
      supports4k: maxEdge >= 3840 && maxArea >= 8_294_400,
      supports8k: maxEdge >= 7680 && maxArea >= 33_177_600,
    };
  }
  const edges =
    capabilities.exactSizes?.flatMap((size) => {
      const match = /^(\d+)x(\d+)$/i.exec(size);
      return match ? [Math.max(Number(match[1]), Number(match[2]))] : [];
    }) ?? [];
  const maxExactEdge = Math.max(0, ...edges);
  return {
    supports2k: maxExactEdge >= 2048,
    supports4k: maxExactEdge >= 3072,
    supports8k: maxExactEdge >= 6144,
  };
}

export function isUpscaleResolutionSupported(
  capabilities: ImageModelCapabilities | undefined,
  resolution: ImageUpscaleResolution,
) {
  return upscaleResolutionSupport(capabilities)[`supports${resolution}`];
}

export function expandResolutionSupport(capabilities?: ImageModelCapabilities) {
  const tiers = capabilities?.resolutions.filter((value) =>
    /^\d+(?:\.\d+)?k$/i.test(value),
  );
  const bounds = capabilities?.customSize;
  const supports4k = tiers?.length
    ? tiers.some((value) => value.toLowerCase() === "4k")
    : bounds
      ? bounds.maxEdge >= 3840 && bounds.maxArea >= 8_294_400
      : (capabilities?.exactSizes?.some((size) => {
          const match = /^(\d+)x(\d+)$/i.exec(size);
          return (
            !!match && Math.max(Number(match[1]), Number(match[2])) >= 3072
          );
        }) ?? false);
  return { supports2k: true, supports4k };
}

export const imageExpandRequestSchema = imageEraseRequestSchema
  .omit({ selectionAssetId: true })
  .extend({
    operation: z.literal("expand"),
    expand: expandPaddingSchema,
    resolution: expandResolutionSchema.optional(),
    nodeId: z.string().min(1).max(512).optional(),
  });
export type ImageExpandRequest = z.infer<typeof imageExpandRequestSchema>;

export const imageUpscaleRequestSchema = imageEraseRequestSchema
  .omit({ selectionAssetId: true })
  .extend({
    operation: z.literal("upscale"),
    resolution: upscaleResolutionSchema.optional(),
    nodeId: z.string().min(1).max(512).optional(),
  });
export type ImageUpscaleRequest = z.infer<typeof imageUpscaleRequestSchema>;

const imageCutoutRequestSchema = imageEraseRequestSchema
  .omit({ selectionAssetId: true })
  .extend({
    operation: z.literal("cutout"),
  });
export const imageToolRequestSchema = z.union([
  imageRegionEditRequestSchema,
  imageCutoutRequestSchema,
  imageExpandRequestSchema,
  imageUpscaleRequestSchema,
]);
export const storedImageToolRequestSchema = z.union([
  storedImageRegionEditRequestSchema,
  imageCutoutRequestSchema,
  imageExpandRequestSchema,
  imageUpscaleRequestSchema,
]);
export type ImageToolRequest = z.infer<typeof imageToolRequestSchema>;

export function isImageExpandRequest(
  request: ImageToolRequest,
): request is ImageExpandRequest {
  return request.operation === "expand";
}
