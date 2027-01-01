import { z } from "zod";
import {
  expandPaddingSchema,
  imageEraseBindingSchema,
  upscaleResolutionSchema,
} from "../image-erase.js";
import {
  imageExactSizeFields,
  imageOutputFields,
  imageOutputFormatField,
  imageThinkingLevelField,
} from "../image-option-fields.js";
import {
  layerCompositeRequestSchema,
  layerDecompositionOptionsSchema,
} from "../layer-frame.js";
import { mjParamsSchema, mjResultSchema } from "../midjourney/schema.js";
import {
  OPEN_PENCIL_APP_ID,
  openPencilEditorModeSchema,
} from "./open-pencil.js";
import { PHOTOCRAFT_APP_ID } from "./photocraft.js";
import { identifierSchema } from "./primitives.js";

const workflowImageSettings = z.object({
  aspectRatio: z.string().optional(),
  ...imageExactSizeFields,
  quality: z.string().optional(),
  thinkingLevel: imageThinkingLevelField,
  resolution: z.string().optional(),
  outputFormat: imageOutputFormatField,
  ...imageOutputFields,
});

export const imageMarkerSchema = z.object({
  id: identifierSchema,
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  instruction: z.string().max(500),
});
export type ImageMarker = z.infer<typeof imageMarkerSchema>;

export const workflowCanvasNodeSchema = z.object({
  id: identifierSchema,
  width: z.number().finite().positive().optional(),
  height: z.number().finite().positive().optional(),
  type: identifierSchema.max(64),
  position: z.object({ x: z.number().finite(), y: z.number().finite() }),
  data: z
    .object({
      label: z.string().default("图片"),
      markers: z.array(imageMarkerSchema).max(20).optional(),
      markersVisible: z.boolean().optional(),
      origin: z.literal("agent").optional(),
      assetId: identifierSchema.optional(),
      appId: z.enum([OPEN_PENCIL_APP_ID, PHOTOCRAFT_APP_ID]).optional(),
      editorMode: openPencilEditorModeSchema.optional(),
      previewRevision: z.number().int().positive().nullable().optional(),
      designDocumentId: identifierSchema.optional(),
      previewAssetId: identifierSchema.optional(),
      sourceRevision: z.number().int().nonnegative().optional(),
      canvasWidth: layerCompositeRequestSchema.shape.canvasWidth.optional(),
      canvasHeight: layerCompositeRequestSchema.shape.canvasHeight.optional(),
      layers: layerCompositeRequestSchema.shape.layers.optional(),
      compositeSignature: z.string().optional(),
      fileName: z.string().optional(),
      mimeType: z.string().min(1).max(128).optional(),
      mjParams: mjParamsSchema.optional(),
      mjResult: mjResultSchema.optional(),
      mjAction: z
        .object({
          sourceNodeId: identifierSchema,
          sourceJobId: identifierSchema.optional(),
          customId: z.string(),
          remixPrompt: z.string().optional(),
        })
        .passthrough()
        .optional(),
      mjRunKey: z.string().max(200).optional(),
      mjProgress: z.string().max(64).optional(),
      prompt: z.string().optional(),
      text: z.string().max(100_000).optional(),
      model: z.string().optional(),
      ...workflowImageSettings.shape,
      duration: z.number().int().positive().optional(),
      enableAudio: z.boolean().optional(),
      firstFrameAssetId: identifierSchema.optional(),
      lastFrameAssetId: identifierSchema.optional(),
      referenceImageOrder: z.array(identifierSchema).optional(),
      referenceTextOrder: z.array(identifierSchema).optional(),
      n: z.number().int().min(1).max(10).optional(),
      imageSettingsByModel: z
        .record(z.string().min(1).max(512), workflowImageSettings)
        .refine((settings) => Object.keys(settings).length <= 24)
        .optional(),
      status: z
        .enum(["idle", "queued", "running", "succeeded", "failed"])
        .optional(),
      jobId: identifierSchema.optional(),
      uncertainJobId: identifierSchema.optional(),
      recoverableDownloadJobId: z.string().uuid().optional(),
      originJobId: identifierSchema.optional(),
      originRunId: identifierSchema.optional(),
      imageAction: z
        .object({
          kind: z.enum([
            "cutout",
            "erase",
            "repaint",
            "expand",
            "upscale",
            "decompose",
          ]),
          expand: expandPaddingSchema.optional(),
          resolution: upscaleResolutionSchema.optional(),
          params: z
            .record(
              z.string().min(1).max(256),
              z.union([
                z.string().max(10_000),
                z.number().finite(),
                z.boolean(),
              ]),
            )
            .optional(),
          decomposeOptions: layerDecompositionOptionsSchema.optional(),
          requestId: z.string().uuid().optional(),
          note: z.string().trim().max(10_000).optional(),
          sourceNodeId: identifierSchema,
          imageAssetId: z.string().uuid(),
          maskAssetId: z.string().uuid().optional(),
          source: z
            .object({ type: z.string().min(1).max(128) })
            .passthrough()
            .optional(),
        })
        .passthrough()
        .refine(
          ({ kind, resolution }) => kind === "upscale" || resolution !== "8k",
          { path: ["resolution"], message: "仅高清任务支持 8K。" },
        )
        .refine(
          ({ kind, note }) =>
            kind === "decompose" || (note?.length ?? 0) <= 2000,
          { path: ["note"], message: "说明最多 2000 字符。" },
        )
        .optional(),
      error: z.string().optional(),
      currentOutputId: identifierSchema.optional(),
      outputs: z
        .array(
          z.object({
            id: identifierSchema,
            assetId: identifierSchema,
            width: z.number().positive(),
            height: z.number().positive(),
            mimeType: z.string(),
            createdAt: z.string(),
            jobId: identifierSchema,
            mjResult: mjResultSchema.optional(),
            durationSeconds: z.number().nonnegative().optional(),
            sourceModel: z.string().optional(),
            providerOptions: z.record(z.string(), z.unknown()).optional(),
            providerMetadata: z.record(z.string(), z.unknown()).optional(),
          }),
        )
        .optional(),
    })
    .passthrough(),
});

export const workflowCanvasEdgeSchema = z.object({
  id: identifierSchema,
  source: identifierSchema,
  target: identifierSchema,
  sourceHandle: z.string().min(1).max(256).nullable().optional(),
  targetHandle: z.string().min(1).max(256).nullable().optional(),
  type: z.string().optional(),
});

export const workflowModelActionSourceSchema = imageEraseBindingSchema
  .partial({ connectionId: true })
  .extend({ type: z.literal("model") });

export const workflowActionSourceSchema = z.union([
  workflowModelActionSourceSchema,
  z
    .object({
      type: z
        .string()
        .min(1)
        .max(128)
        .refine((type) => type !== "model"),
    })
    .passthrough(),
]);

export type WorkflowActionSource = z.infer<typeof workflowActionSourceSchema>;

const optionalImageActionSource = workflowActionSourceSchema.optional();

export const workflowActionsSchema = z.object({
  decompose: workflowModelActionSourceSchema.optional(),
  cutout: optionalImageActionSource,
  erase: optionalImageActionSource,
  repaint: optionalImageActionSource,
  expand: optionalImageActionSource,
  upscale: optionalImageActionSource,
});

export type WorkflowActions = z.infer<typeof workflowActionsSchema>;

export function normalizeWorkflowActions(
  actions: WorkflowActions | null | undefined,
): WorkflowActions | undefined {
  if (!actions) return undefined;
  const normalized: WorkflowActions = {};
  if (actions.decompose?.type === "model")
    normalized.decompose = actions.decompose;
  if (actions.cutout !== undefined) normalized.cutout = actions.cutout;
  if (actions.erase !== undefined) normalized.erase = actions.erase;
  if (actions.repaint !== undefined) normalized.repaint = actions.repaint;
  if (actions.expand !== undefined) normalized.expand = actions.expand;
  if (actions.upscale !== undefined) normalized.upscale = actions.upscale;
  return Object.keys(normalized).length ? normalized : undefined;
}

export type WorkflowCanvasNode = z.infer<typeof workflowCanvasNodeSchema>;

export type WorkflowCanvasEdge = z.infer<typeof workflowCanvasEdgeSchema>;
