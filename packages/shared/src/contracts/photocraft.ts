import { z } from "zod";
import {
  imageEraseBindingSchema,
  resolveRegionEditStrategy,
} from "../image-erase.js";
import {
  type ImageModelCapabilities,
  isLayerDecompositionOnlyModel,
} from "../image-generation.js";
import {
  openPencilConflictErrorSchema,
  openPencilDocumentSchema,
  openPencilStatusResponseSchema,
  openPencilTitleSchema,
} from "./open-pencil.js";

export const PHOTOCRAFT_NODE_TYPE = "photocraft";
export const PHOTOCRAFT_APP_ID = "photocraft";
export const PHOTOCRAFT_MIME = "application/x-photocraft-project";
export const PHOTOCRAFT_MAX_PROJECT_BYTES = 100 * 1024 * 1024;
export const PHOTOCRAFT_MAX_PREVIEW_BYTES = 8 * 1024 * 1024;
export const PHOTOCRAFT_EDITOR_VERSION = "v0.20.2";
export const PHOTOCRAFT_CAPABILITIES = {
  protocolVersion: 1,
  documentBridge: true,
  generativeFill: true,
} as const;

export const photocraftStatusResponseSchema = openPencilStatusResponseSchema;
export type PhotoCraftStatusResponse = z.infer<
  typeof photocraftStatusResponseSchema
>;
export const photocraftDocumentSchema = openPencilDocumentSchema.extend({
  appId: z.literal(PHOTOCRAFT_APP_ID),
});
export const photocraftStandaloneCreateDocRequestSchema = z.object({
  title: openPencilTitleSchema.optional(),
  folderId: z.string().uuid().optional(),
});
export const photocraftStandaloneCreateDocResponseSchema = z.object({
  document: photocraftDocumentSchema,
  projectId: z.string().uuid(),
});
export const photocraftSaveDocumentRequestSchema = z.object({
  projectId: z.string().uuid(),
  title: openPencilTitleSchema,
  baseRevision: z.number().int().nonnegative(),
  commitId: z.string().uuid(),
});
export const photocraftConflictErrorSchema = openPencilConflictErrorSchema;
export type PhotoCraftDocument = z.infer<typeof photocraftDocumentSchema>;
export type PhotoCraftSaveDocumentRequest = z.infer<
  typeof photocraftSaveDocumentRequestSchema
>;
export const photoCraftHandshakeSchema = z.object({
  capabilities: z.object({
    protocolVersion: z.literal(PHOTOCRAFT_CAPABILITIES.protocolVersion),
    documentBridge: z.literal(true),
    generativeFill: z.literal(true),
  }),
});

export const PHOTOCRAFT_FILL_MAX_PIXELS = 33_554_432;
export const PHOTOCRAFT_FILL_MAX_PNG_BYTES = 136 * 1024 * 1024;
export const PHOTOCRAFT_FILL_MAX_REFERENCE_BYTES = 10 * 1024 * 1024;
export const PHOTOCRAFT_FILL_MAX_REFERENCES = 14;

export const photoCraftRectSchema = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number().positive(),
  height: z.number().positive(),
});
export type PhotoCraftRect = z.infer<typeof photoCraftRectSchema>;

export const photoCraftSelectionSchema = z.object({
  bounds: z
    .tuple([z.number(), z.number(), z.number(), z.number()])
    .refine(([x0, y0, x1, y1]) => x1 > x0 && y1 > y0),
  screen: photoCraftRectSchema,
  viewport: photoCraftRectSchema,
  editing: z.boolean(),
});
export type PhotoCraftSelection = z.infer<typeof photoCraftSelectionSchema>;

export const photoCraftFillTokenSchema = z
  .number()
  .int()
  .positive()
  .max(0xffffffff);
export const photoCraftFillSnapshotMetaSchema = z.object({
  hasDocument: z.literal(true),
  fillToken: photoCraftFillTokenSchema,
  documentId: z.string().min(1).max(256),
  revision: z.number().int().nonnegative(),
  crop: z
    .object({
      x: z.number().int().nonnegative(),
      y: z.number().int().nonnegative(),
      width: z.number().int().positive(),
      height: z.number().int().positive(),
    })
    .refine(
      ({ width, height }) => width * height <= PHOTOCRAFT_FILL_MAX_PIXELS,
    ),
});
export const photoCraftFillOptionsSchema = z.object({
  binding: imageEraseBindingSchema,
  prompt: z.string().trim().max(2000),
  resolution: z.string().min(1).max(32).optional(),
  quality: z.string().min(1).max(32).optional(),
});
export type PhotoCraftFillOptions = z.infer<typeof photoCraftFillOptionsSchema>;
export const photoCraftFillRequestSchema = photoCraftFillOptionsSchema.extend({
  snapshot: photoCraftFillSnapshotMetaSchema,
  projectId: z.string().uuid().optional(),
  requestId: z.string().uuid(),
});
export type PhotoCraftFillRequest = z.infer<typeof photoCraftFillRequestSchema>;
export const storedPhotoCraftFillSchema = photoCraftFillRequestSchema.extend({
  inputKey: z.string().regex(/^[a-f0-9]{64}$/),
  referenceCount: z.number().int().min(0).max(PHOTOCRAFT_FILL_MAX_REFERENCES),
});
export type StoredPhotoCraftFill = z.infer<typeof storedPhotoCraftFillSchema>;
export const photoCraftFillResponseSchema = z.object({
  jobId: z.string().uuid(),
});

export function isPhotoCraftFillModelSupported(
  caps: ImageModelCapabilities | undefined,
) {
  return (
    !!caps &&
    !isLayerDecompositionOnlyModel(caps) &&
    !!resolveRegionEditStrategy(caps)
  );
}

export function photoCraftMaxReferenceImages(
  caps: ImageModelCapabilities | undefined,
) {
  if (!isPhotoCraftFillModelSupported(caps)) return 0;
  const reserved = resolveRegionEditStrategy(caps) === "mask" ? 1 : 2;
  return Math.min(
    PHOTOCRAFT_FILL_MAX_REFERENCES,
    Math.max(0, (caps?.maxInputImages ?? 1) - reserved),
  );
}

export const photoCraftStatus = z.discriminatedUnion("hasDocument", [
  z.object({ hasDocument: z.literal(false) }),
  z.object({
    hasDocument: z.literal(true),
    documentId: z.string().min(1),
    revision: z.number().int().nonnegative(),
    name: z.string(),
    dirty: z.boolean(),
    selection: photoCraftSelectionSchema.nullable().default(null),
    canUndo: z.boolean().default(false),
    canRedo: z.boolean().default(false),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
  }),
]);

export type PhotoCraftStatus = z.infer<typeof photoCraftStatus>;
