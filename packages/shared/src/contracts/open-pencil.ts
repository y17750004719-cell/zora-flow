import { z } from "zod";

export const OPEN_PENCIL_NODE_TYPE = "open-pencil";
export const OPEN_PENCIL_APP_ID = "open-pencil";
export const openPencilEditorModeSchema = z.enum(["launcher", "document"]);
export const openPencilStatusResponseSchema = z.object({
  enabled: z.boolean().optional(),
  available: z.boolean(),
  version: z.string().nullable(),
  upstreamCommit: z.string().nullable(),
  url: z.string().nullable(),
  origin: z.string().nullable(),
  reason: z
    .enum([
      "missing_bundle",
      "invalid_manifest",
      "server_unavailable",
      "disabled",
    ])
    .optional(),
});
export type OpenPencilStatusResponse = z.infer<
  typeof openPencilStatusResponseSchema
>;

export const OPEN_PENCIL_FIG_MIME = "application/x-open-pencil-fig";
export const OPEN_PENCIL_MAX_FIG_BYTES = 100 * 1024 * 1024;
export const OPEN_PENCIL_EDITOR_VERSION = "v0.19.0";
export const openPencilRevisionSchema = z.number().int().positive();
export const openPencilTitleSchema = z.string().trim().min(1).max(200);
export const openPencilDocumentSchema = z.object({
  id: z.string().uuid(),
  projectId: z.string().uuid(),
  appId: z.literal(OPEN_PENCIL_APP_ID),
  title: openPencilTitleSchema,
  sourceAssetId: z.string().uuid(),
  previewAssetId: z.string().uuid().nullable(),
  previewRevision: openPencilRevisionSchema.nullable(),
  revision: openPencilRevisionSchema,
  editorVersion: z.string(),
  updatedAt: z.string().datetime(),
});
export const openPencilCreateDocumentRequestSchema = z.object({
  title: openPencilTitleSchema.optional(),
});
export const openPencilSaveDocumentRequestSchema = z.object({
  baseRevision: openPencilRevisionSchema,
  commitId: z.string().uuid(),
});
export const openPencilSaveDocumentResponseSchema = openPencilDocumentSchema;
export const openPencilConflictErrorSchema = z.object({
  error: z.object({
    code: z.literal("revision_conflict"),
    message: z.string(),
    currentRevision: openPencilRevisionSchema,
  }),
});
export type OpenPencilDocument = z.infer<typeof openPencilDocumentSchema>;
export type OpenPencilSaveDocumentRequest = z.infer<
  typeof openPencilSaveDocumentRequestSchema
>;

export const OPEN_PENCIL_STANDALONE_SLUG = "open-pencil-studio";
export const OPEN_PENCIL_STANDALONE_NAME = "OpenPencil 工作台";
export const openPencilStandaloneWorkspaceResponseSchema = z.object({
  projectId: z.string().uuid(),
  canvasId: z.string().uuid(),
  projectName: z.string(),
  slug: z.literal(OPEN_PENCIL_STANDALONE_SLUG),
});
export const openPencilStandaloneCreateDocRequestSchema =
  openPencilCreateDocumentRequestSchema.extend({
    folderId: z.string().uuid().optional(),
  });
export const openPencilStandaloneCreateDocResponseSchema =
  openPencilStandaloneWorkspaceResponseSchema
    .pick({ projectId: true, canvasId: true })
    .extend({ document: openPencilDocumentSchema });
export const designDocumentRenameRequestSchema = z.object({
  title: openPencilTitleSchema,
});
export type OpenPencilStandaloneWorkspace = z.infer<
  typeof openPencilStandaloneWorkspaceResponseSchema
>;
