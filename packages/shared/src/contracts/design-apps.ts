import { z } from "zod";

export const designAppIdSchema = z.enum(["open-pencil", "photocraft"]);
export type DesignAppId = z.infer<typeof designAppIdSchema>;

export const designAppLifecycleStateSchema = z.enum([
  "running",
  "disabled",
  "missing_bundle",
  "invalid_bundle",
  "server_unavailable",
  "installing",
]);

export const designAppInfoSchema = z.object({
  id: designAppIdSchema,
  enabled: z.boolean(),
  state: designAppLifecycleStateSchema,
  port: z.number().int().min(0).max(65535),
  url: z.string().url().nullable(),
  version: z.string().nullable(),
  releaseTag: z.string().nullable(),
  upstreamCommit: z.string().nullable(),
  shortCommit: z.string().nullable(),
  fileCount: z.number().int().nonnegative().nullable(),
  totalBytes: z.number().int().nonnegative().nullable(),
  capabilities: z.array(z.string()),
  license: z.string(),
  directoryOverride: z.string().nullable(),
  portOverride: z.string().nullable(),
  integrity: z.enum(["passed", "missing", "failed"]).nullable(),
  install: z
    .object({
      state: z.enum(["installing", "verifying", "succeeded", "failed"]),
      message: z.string(),
    })
    .nullable(),
});

export type DesignAppInfo = z.infer<typeof designAppInfoSchema>;
export const designAppsResponseSchema = z.object({
  apps: z.array(designAppInfoSchema),
});
export const designAppResponseSchema = z.object({ app: designAppInfoSchema });
export const designAppToggleRequestSchema = z.object({ enabled: z.boolean() });
