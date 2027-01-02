import { z } from "zod";

import {
  assetObjectSchema,
  canvasTypeSchema,
  chatMessageSchema,
  chatSessionSummarySchema,
  modelInfoSchema,
  projectSummarySchema,
  runIdSchema,
  viewerProfileSchema,
  workflowCanvasContentSchema,
  workflowCanvasDetailSchema,
  workspaceMembershipSchema,
  workspaceSettingsSchema,
  workspaceSummarySchema,
} from "./contracts.js";

export const healthResponseSchema = z.object({
  ok: z.literal(true),
  service: z.literal("zora-server"),
  version: z.string().min(1),
});

export const runCancelResponseSchema = z.object({
  runId: runIdSchema,
  status: z.enum(["canceling", "canceled"]),
});

export const viewerResponseSchema = z.object({
  profile: viewerProfileSchema,
  workspace: workspaceSummarySchema,
  membership: workspaceMembershipSchema,
});

export const projectListResponseSchema = z.object({
  projects: z.array(projectSummarySchema),
});

export const projectCreateRequestSchema = z.object({
  folderId: z.string().uuid().optional(),
  name: z.string().trim().min(1),
  description: z.string().trim().min(1).optional(),
  canvasType: canvasTypeSchema.optional(),
});

export const projectCreateResponseSchema = z.object({
  project: projectSummarySchema,
});

export const unauthenticatedErrorResponseSchema = z.object({
  error: z.object({
    code: z.literal("unauthorized"),
    message: z.string().min(1),
  }),
});

export const applicationErrorCodeSchema = z.enum([
  "ambiguous_match",
  "anchor_limit_reached",
  "anchor_not_found",
  "asset_lookup_failed",
  "avatar_not_found",
  "avatar_too_large",
  "conflict",
  "duplicate_anchor",
  "invalid_asset_ref",
  "invalid_avatar_type",
  "invalid_canvas",
  "invalid_canvas_id",
  "invalid_design_document_request",
  "invalid_fig",
  "invalid_legacy_memory",
  "invalid_ops",
  "invalid_path",
  "invalid_preset",
  "invalid_slug",
  "invalid_snapshot",
  "legacy_memory_too_long",
  "memory_changed_since_preview",
  "memory_not_found",
  "model_unavailable",
  "secret_detected",
  "snapshot_not_found",
  "soul_too_large",
  "tidy_up_invalid_output",
  "tidy_up_model_failed",
  "tidy_up_timeout",
  "topic_limit_reached",
  "topic_not_found",
  "topic_too_large",
  "application_error",
  "invalid_request",
  "provider_not_configured",
  "service_unavailable",
  "bootstrap_failed",
  "brand_kit_not_found",
  "brand_kit_create_failed",
  "brand_kit_update_failed",
  "brand_kit_delete_failed",
  "brand_kit_query_failed",
  "brand_kit_asset_not_found",
  "brand_kit_asset_create_failed",
  "canvas_not_found",
  "canvas_save_failed",
  "canvas_version_conflict",
  "chat_error",
  "profile_update_failed",
  "project_query_failed",
  "project_create_failed",
  "project_delete_failed",
  "project_not_found",
  "folder_not_found",
  "folder_limit_reached",
  "folder_update_failed",
  "design_document_not_found",
  "project_slug_taken",
  "project_update_failed",
  "session_not_found",
  "settings_not_found",
  "settings_update_failed",
  "upload_failed",
  "asset_not_found",
  "web_image_token_invalid",
  "web_image_token_expired",
  "web_image_unsupported_type",
  "web_image_fetch_failed",
  "no_visible_layers",
  "job_not_found",
  "job_create_failed",
  "job_query_failed",
  "job_cancel_failed",
  "skill_not_found",
  "skill_create_failed",
  "skill_update_failed",
  "skill_delete_failed",
  "skill_query_failed",
  "skill_install_failed",
  "skill_uninstall_failed",
  "skill_toggle_failed",
  "skill_import_failed",
  "import_timeout",
  "import_budget_exceeded",
  "import_interrupted",
  "skill_file_query_failed",
  "marketplace_search_failed",
  "marketplace_detail_failed",
  "marketplace_install_failed",
  "insufficient_credits",
  "credit_query_failed",
  "credit_claim_failed",
  "credit_deduct_failed",
  "credit_refund_failed",
  "credit_plan_update_failed",
  "model_not_accessible",
  "resolution_not_allowed",
  "concurrency_limit",
  "variant_not_found",
  "checkout_failed",
  "generation_failed",
  "invalid_input",
  "invalid_output",
  "unsupported_option",
  "unsupported_format",
  "model_not_found",
  "provider_not_found",
  "no_output",
  "api_error",
  "safety_filter",
  "invalid_gif_size",
  "input_fetch_error",
  "sync_not_supported",
  "provider_generation_failed",
  "provider_timeout",
  "provider_submit_failed",
  "provider_query_failed",
  "provider_query_unavailable",
  "provider_query_network_error",
  "image_download_failed",
  "image_download_invalid",
  "storage_upload_failed",
]);

export const applicationErrorResponseSchema = z.object({
  error: z.object({
    code: applicationErrorCodeSchema,
    message: z.string().min(1),
  }),
});

export const canvasSaveResponseSchema = z.object({
  ok: z.literal(true),
  version: z.number().int().positive(),
});

export const workflowCanvasGetResponseSchema = z.object({
  canvas: workflowCanvasDetailSchema,
});

export const workflowCanvasSaveRequestSchema = z.object({
  content: workflowCanvasContentSchema,
  expectedVersion: z.number().int().positive().optional(),
});

export type HealthResponse = z.infer<typeof healthResponseSchema>;
export type RunCancelResponse = z.infer<typeof runCancelResponseSchema>;
export type ViewerResponse = z.infer<typeof viewerResponseSchema>;
export type ProjectListResponse = z.infer<typeof projectListResponseSchema>;
export type ProjectCreateRequest = z.infer<typeof projectCreateRequestSchema>;
export type ProjectCreateResponse = z.infer<typeof projectCreateResponseSchema>;
export type UnauthenticatedErrorResponse = z.infer<
  typeof unauthenticatedErrorResponseSchema
>;
export type ApplicationErrorCode = z.infer<typeof applicationErrorCodeSchema>;
export type ApplicationErrorResponse = z.infer<
  typeof applicationErrorResponseSchema
>;
export const profileUpdateResponseSchema = z.object({
  profile: viewerProfileSchema,
});

export const workspaceSettingsResponseSchema = z.object({
  settings: workspaceSettingsSchema,
});

export const workspaceSettingsUpdateRequestSchema = workspaceSettingsSchema
  .partial()
  .refine(
    (value) =>
      value.defaultModel !== undefined ||
      value.imageActions !== undefined ||
      value.agentAvatar !== undefined,
    {
      message: "At least one workspace setting must be provided.",
    },
  );

export const modelListResponseSchema = z.object({
  defaultModel: z.string().optional(),
  models: z.array(modelInfoSchema),
});

export const sessionListResponseSchema = z.object({
  sessions: z.array(chatSessionSummarySchema),
});

export const sessionCreateResponseSchema = z.object({
  session: chatSessionSummarySchema,
});

export const messageListResponseSchema = z.object({
  messages: z.array(chatMessageSchema),
  nextCursor: z.string().nullable().optional(),
});

export const messageCreateResponseSchema = z.object({
  message: chatMessageSchema,
});

export type SessionListResponse = z.infer<typeof sessionListResponseSchema>;
export type SessionCreateResponse = z.infer<typeof sessionCreateResponseSchema>;
export type MessageListResponse = z.infer<typeof messageListResponseSchema>;
export type MessageCreateResponse = z.infer<typeof messageCreateResponseSchema>;
export type CanvasSaveResponse = z.infer<typeof canvasSaveResponseSchema>;
export type WorkflowCanvasGetResponse = z.infer<
  typeof workflowCanvasGetResponseSchema
>;
export type WorkflowCanvasSaveRequest = z.infer<
  typeof workflowCanvasSaveRequestSchema
>;
export type ProfileUpdateResponse = z.infer<typeof profileUpdateResponseSchema>;
export type WorkspaceSettingsResponse = z.infer<
  typeof workspaceSettingsResponseSchema
>;
export type WorkspaceSettingsUpdateRequest = z.infer<
  typeof workspaceSettingsUpdateRequestSchema
>;
export type ModelListResponse = z.infer<typeof modelListResponseSchema>;

export const uploadResponseSchema = z.object({
  asset: assetObjectSchema,
  url: z.string().min(1),
});

export const assetSignedUrlResponseSchema = z.object({
  url: z.string().min(1),
});

export type UploadResponse = z.infer<typeof uploadResponseSchema>;
export type AssetSignedUrlResponse = z.infer<
  typeof assetSignedUrlResponseSchema
>;

export const projectUpdateRequestSchema = z.object({
  name: z.string().min(1).max(100).optional(),
});
export type ProjectUpdateRequest = z.infer<typeof projectUpdateRequestSchema>;
