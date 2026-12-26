import { z } from "zod";
import { agentAvatarConfigSchema } from "../agent-avatar.js";
import { modelContextSchema } from "../context.js";
import { chatModelThinkingCapabilitySchema } from "../providers/thinking.js";
import {
  canvasIdSchema,
  canvasTypeSchema,
  projectIdSchema,
  timestampSchema,
  userIdSchema,
  workspaceIdSchema,
  workspaceRoleSchema,
  workspaceTypeSchema,
} from "./primitives.js";
import { workflowActionsSchema } from "./workflow-nodes.js";

export const viewerProfileSchema = z.object({
  id: userIdSchema,
  email: z.string().email(),
  displayName: z.string().min(1),
  avatarUrl: z.string().url().nullable().optional(),
});

export const workspaceSummarySchema = z.object({
  id: workspaceIdSchema,
  name: z.string().min(1),
  type: workspaceTypeSchema,
  ownerUserId: userIdSchema,
});

export const workspaceMembershipSchema = z.object({
  workspaceId: workspaceIdSchema,
  userId: userIdSchema,
  role: workspaceRoleSchema,
});

export const canvasSummarySchema = z.object({
  id: canvasIdSchema,
  name: z.string().min(1),
  isPrimary: z.boolean(),
  canvasType: canvasTypeSchema.default("workflow"),
});

export const projectSummarySchema = z.object({
  id: projectIdSchema,
  name: z.string().min(1),
  slug: z.string().min(1),
  description: z.string().nullable(),
  thumbnailUrl: z.string().nullable().optional(),
  workspace: workspaceSummarySchema,
  primaryCanvas: canvasSummarySchema,
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});

export const profileUpdateRequestSchema = z.object({
  displayName: z.string().trim().min(1).max(100),
});

export const workspaceSettingsSchema = z.object({
  defaultModel: z.string().min(1),
  imageActions: workflowActionsSchema.optional(),
  agentAvatar: agentAvatarConfigSchema.optional(),
});

export const modelInfoSchema = z.object({
  context: modelContextSchema.optional(),
  thinking: chatModelThinkingCapabilitySchema.optional(),
  id: z.string().min(1),
  name: z.string().min(1),
  displayName: z.string().min(1).optional(),
  model: z.string().min(1).optional(),
  provider: z.string().min(1),
  providerId: z.string().min(1).optional(),
  connectionId: z.string().min(1).optional(),
  protocol: z.string().min(1).optional(),
  capabilities: z.array(z.string().min(1)).optional(),
});

export type ProfileUpdateRequest = z.infer<typeof profileUpdateRequestSchema>;

export type WorkspaceSettings = z.infer<typeof workspaceSettingsSchema>;

export type ModelInfo = z.infer<typeof modelInfoSchema>;

export type ViewerProfile = z.infer<typeof viewerProfileSchema>;

export type WorkspaceSummary = z.infer<typeof workspaceSummarySchema>;

export type WorkspaceMembership = z.infer<typeof workspaceMembershipSchema>;

export type CanvasSummary = z.infer<typeof canvasSummarySchema>;

export type ProjectSummary = z.infer<typeof projectSummarySchema>;
