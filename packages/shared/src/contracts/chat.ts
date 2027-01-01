import { z } from "zod";
import { agentEngineIdSchema } from "../agent-runners.js";
import { toolArtifactSchema } from "../artifacts.js";
import { brandKitAssetTypeSchema } from "../brand-kit-contracts.js";
import { compactionDetailsSchema, contextStatusSchema } from "../context.js";
import {
  imageGenerationPreferenceSchema,
  videoGenerationPreferenceSchema,
} from "../media-preferences.js";
import { thinkingEffortSchema } from "../providers/thinking.js";
import {
  canvasIdSchema,
  canvasVisibleBoundsSchema,
  chatSessionIdSchema,
  conversationIdSchema,
  identifierSchema,
  runIdSchema,
  sessionIdSchema,
  timestampSchema,
} from "./primitives.js";

export const imageAttachmentSchema = z.object({
  assetId: z.string().min(1),
  url: z.string().url(),
  mimeType: z.string().min(1),
  name: z.string().min(1).optional(),
});

export const imageModelMentionSchema = z.object({
  mentionType: z.literal("image-model"),
  id: z.string().min(1),
  label: z.string().min(1),
});

export const brandKitAssetMentionSchema = z.object({
  mentionType: z.literal("brand-kit-asset"),
  id: z.string().min(1),
  label: z.string().min(1),
  assetType: brandKitAssetTypeSchema,
  textContent: z.string().nullable().optional(),
  fileUrl: z.string().url().nullable().optional(),
});

export const skillMentionSchema = z.object({
  mentionType: z.literal("skill"),
  id: z.string().min(1),
  label: z.string().min(1),
  slug: z.string().min(1),
});

export const messageMentionSchema = z.discriminatedUnion("mentionType", [
  imageModelMentionSchema,
  brandKitAssetMentionSchema,
  skillMentionSchema,
]);

import { openPencilRevisionSchema } from "./open-pencil.js";

const activeDesignDocumentSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("project-document"),
    documentId: identifierSchema.max(200),
    revision: openPencilRevisionSchema,
    title: z.string().max(200).optional(),
  }),
  z.object({ mode: z.literal("standalone") }),
]);

export const runCreateRequestSchema = z.object({
  agentEngine: agentEngineIdSchema.optional(),
  agentAccountId: z.string().min(1).optional(),
  sessionId: sessionIdSchema,
  conversationId: conversationIdSchema,
  prompt: z.string(),
  canvasId: canvasIdSchema.optional(),
  canvasVisibleBounds: canvasVisibleBoundsSchema.optional(),
  attachments: z.array(imageAttachmentSchema).optional(),
  activeDesignDocument: activeDesignDocumentSchema.optional(),
  imageGenerationPreference: imageGenerationPreferenceSchema.optional(),
  videoGenerationPreference: videoGenerationPreferenceSchema.optional(),
  mentions: z.array(messageMentionSchema).optional(),
  accessToken: z.string().optional(),
  model: z.string().optional(),
  thinkingEffort: thinkingEffortSchema.optional(),
});

export const runCreateResponseSchema = z.object({
  runId: runIdSchema,
  sessionId: sessionIdSchema,
  conversationId: conversationIdSchema,
  status: z.literal("accepted"),
});

export const chatSessionSummarySchema = z.object({
  agentEngine: agentEngineIdSchema.optional(),
  agentAccountId: z.string().min(1).nullish(),
  agentModel: z.string().nullish(),
  reasoningEffort: thinkingEffortSchema.nullish(),
  id: chatSessionIdSchema,
  title: z.string(),
  updatedAt: timestampSchema,
});

export const textBlockPhaseSchema = z.enum(["progress", "final"]);
export type TextBlockPhase = z.infer<typeof textBlockPhaseSchema>;

export const textBlockSchema = z.object({
  type: z.literal("text"),
  text: z.string(),
  phase: textBlockPhaseSchema.optional(),
  sourceMessageId: z.string().min(1).max(200).optional(),
});

export const thinkingBlockSchema = z.object({
  type: z.literal("thinking"),
  thinking: z.string(),
  startedAt: z.number().nonnegative().optional(),
  durationMs: z.number().nonnegative().optional(),
});

export const systemNoticeBlockSchema = z.object({
  details: compactionDetailsSchema.optional(),
  type: z.literal("system_notice"),
  noticeType: z.enum(["compaction", "account_switched"]),
  message: z.string().min(1),
  timestamp: timestampSchema,
});

export const toolBlockSchema = z.object({
  type: z.literal("tool"),
  toolCallId: z.string().min(1),
  toolName: z.string().min(1),
  status: z.enum(["running", "completed"]),
  startedAt: z.number().nonnegative().optional(),
  completedAt: z.number().nonnegative().optional(),
  durationMs: z.number().nonnegative().optional(),
  input: z.record(z.unknown()).optional(),
  output: z.record(z.unknown()).optional(),
  outputSummary: z.string().optional(),
  artifacts: z.array(toolArtifactSchema).optional(),
});

export const imageBlockSchema = z.object({
  type: z.literal("image"),
  assetId: z.string().min(1),
  url: z.string().url(),
  mimeType: z.string().min(1),
  source: z.enum(["upload", "canvas-ref", "generated"]),
  name: z.string().min(1).optional(),
});

export const imageModelMentionBlockSchema = z.object({
  type: z.literal("mention"),
  mentionType: z.literal("image-model"),
  id: z.string().min(1),
  label: z.string().min(1),
});

export const brandKitAssetMentionBlockSchema = z.object({
  type: z.literal("mention"),
  mentionType: z.literal("brand-kit-asset"),
  id: z.string().min(1),
  label: z.string().min(1),
  assetType: brandKitAssetTypeSchema,
  textContent: z.string().nullable().optional(),
  fileUrl: z.string().url().nullable().optional(),
});

export const skillMentionBlockSchema = z.object({
  type: z.literal("mention"),
  mentionType: z.literal("skill"),
  id: z.string().min(1),
  label: z.string().min(1),
  slug: z.string().min(1),
});

export const mentionBlockSchema = z.union([
  imageModelMentionBlockSchema,
  brandKitAssetMentionBlockSchema,
  skillMentionBlockSchema,
]);

export const contentBlockSchema = z.union([
  z.object({ type: z.literal("context_status"), status: contextStatusSchema }),
  textBlockSchema,
  thinkingBlockSchema,
  systemNoticeBlockSchema,
  toolBlockSchema,
  imageBlockSchema,
  mentionBlockSchema,
]);

export const activityMetaSchema = z.object({
  startedAt: z.number().nonnegative().optional(),
  completedAt: z.number().nonnegative().optional(),
  durationMs: z.number().nonnegative().optional(),
  status: z.enum(["completed", "canceled", "failed"]).optional(),
});

export type ActivityMeta = z.infer<typeof activityMetaSchema>;

export const chatMessageSchema = z.object({
  id: identifierSchema,
  role: z.enum(["user", "assistant"]),
  content: z.string(),
  contentBlocks: z.array(contentBlockSchema).nullable().optional(),
  createdAt: timestampSchema,
  activityMeta: activityMetaSchema.optional(),
});

export const chatMessageCreateRequestSchema = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.string(),
  contentBlocks: z.array(contentBlockSchema).nullable().optional(),
});

export type TextBlock = z.infer<typeof textBlockSchema>;

export type ThinkingBlock = z.infer<typeof thinkingBlockSchema>;

export type SystemNoticeBlock = z.infer<typeof systemNoticeBlockSchema>;

export type ToolBlock = z.infer<typeof toolBlockSchema>;

export type ImageBlock = z.infer<typeof imageBlockSchema>;

export type MessageMention = z.infer<typeof messageMentionSchema>;

export type MentionBlock = z.infer<typeof mentionBlockSchema>;

export type ImageAttachment = z.infer<typeof imageAttachmentSchema>;

export type ContentBlock = z.infer<typeof contentBlockSchema>;

export type ChatSessionSummary = z.infer<typeof chatSessionSummarySchema>;

export type ChatMessage = z.infer<typeof chatMessageSchema>;

export type ChatMessageCreateRequest = z.infer<
  typeof chatMessageCreateRequestSchema
>;

export type RunCreateRequest = z.infer<typeof runCreateRequestSchema>;

export type RunCreateResponse = z.infer<typeof runCreateResponseSchema>;
