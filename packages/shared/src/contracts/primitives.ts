import { z } from "zod";

export const identifierSchema = z.string().min(1);

export const timestampSchema = z.string().datetime({ offset: true });

export const sessionIdSchema = identifierSchema;

export const conversationIdSchema = identifierSchema;

export const runIdSchema = identifierSchema;

export const messageIdSchema = identifierSchema;

export const toolCallIdSchema = identifierSchema;

export const userIdSchema = identifierSchema;

export const workspaceIdSchema = identifierSchema;

export const projectIdSchema = identifierSchema;

export const canvasIdSchema = identifierSchema;

export const workspaceTypeSchema = z.enum(["personal", "team"]);

export const workspaceRoleSchema = z.enum(["owner", "admin", "member"]);

export const runStatusSchema = z.enum([
  "accepted",
  "running",
  "completed",
  "failed",
]);

export const canvasVisibleBoundsSchema = z
  .object({
    x: z.number().finite(),
    y: z.number().finite(),
    width: z.number().finite().positive(),
    height: z.number().finite().positive(),
  })
  .strict();

export type CanvasVisibleBounds = z.infer<typeof canvasVisibleBoundsSchema>;

export const canvasTypeSchema = z.literal("workflow");

export const chatSessionIdSchema = identifierSchema;

export const assetBucketSchema = z.enum(["project-assets", "user-avatars"]);

export const assetObjectSchema = z.object({
  id: identifierSchema,
  bucket: assetBucketSchema,
  objectPath: z.string().min(1),
  mimeType: z.string().min(1).nullable(),
  byteSize: z.number().int().nonnegative().nullable(),
  workspaceId: workspaceIdSchema,
  projectId: projectIdSchema.nullable(),
  createdAt: timestampSchema,
});

export type AssetBucket = z.infer<typeof assetBucketSchema>;

export type AssetObject = z.infer<typeof assetObjectSchema>;

export type CanvasType = z.infer<typeof canvasTypeSchema>;
