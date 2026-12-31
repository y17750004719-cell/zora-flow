import { z } from "zod";

export const OPEN_PENCIL_NODE_TYPE = "open-pencil";
export const OPEN_PENCIL_APP_ID = "open-pencil";
export const openPencilEditorModeSchema = z.enum(["launcher", "document"]);
export const openPencilStatusResponseSchema = z.object({
  available: z.boolean(),
  version: z.string().nullable(),
  upstreamCommit: z.string().nullable(),
  url: z.string().nullable(),
  origin: z.string().nullable(),
  reason: z
    .enum(["missing_bundle", "invalid_manifest", "server_unavailable"])
    .optional(),
});
export type OpenPencilStatusResponse = z.infer<
  typeof openPencilStatusResponseSchema
>;
