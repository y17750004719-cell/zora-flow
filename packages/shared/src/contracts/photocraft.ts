import { z } from "zod";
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
  generativeFill: false,
} as const;

export const photocraftStatusResponseSchema = openPencilStatusResponseSchema;
export type PhotoCraftStatusResponse = z.infer<
  typeof photocraftStatusResponseSchema
>;
export const photocraftDocumentSchema = openPencilDocumentSchema.extend({
  appId: z.literal(PHOTOCRAFT_APP_ID),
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
    generativeFill: z.literal(false),
  }),
});

export const photoCraftStatus = z.discriminatedUnion("hasDocument", [
  z.object({ hasDocument: z.literal(false) }),
  z.object({
    hasDocument: z.literal(true),
    documentId: z.string().min(1),
    revision: z.number().int().nonnegative(),
    name: z.string(),
    dirty: z.boolean(),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
  }),
]);

export type PhotoCraftStatus = z.infer<typeof photoCraftStatus>;
