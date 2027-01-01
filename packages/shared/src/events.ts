import { z } from "zod";
import { contextStatusSchema, tokenUsageSchema } from "./context.js";
import { runPerformanceSchema, sessionStatsSchema } from "./session-stats.js";
import {
  userQuestionRequestSchema,
  userQuestionResolutionSchema,
} from "./user-question.js";

import { agentEngineIdSchema } from "./agent-runners.js";
import { toolArtifactSchema } from "./artifacts.js";
import {
  conversationIdSchema,
  messageIdSchema,
  runIdSchema,
  sessionIdSchema,
  textBlockPhaseSchema,
  timestampSchema,
  toolCallIdSchema,
} from "./contracts.js";
import type { SystemNoticeBlock } from "./contracts.js";
import { openPencilDocumentSchema } from "./contracts/open-pencil.js";
import { normalizeZoraError, zoraErrorSchema } from "./errors.js";

export {
  imageArtifactSchema,
  videoArtifactSchema,
  toolArtifactSchema,
} from "./artifacts.js";
export type {
  ImageArtifact,
  VideoArtifact,
  ToolArtifact,
} from "./artifacts.js";

export const runStartedEventSchema = z.object({
  type: z.literal("run.started"),
  runId: runIdSchema,
  sessionId: sessionIdSchema,
  conversationId: conversationIdSchema,
  timestamp: timestampSchema,
});

export const messageDeltaEventSchema = z.object({
  type: z.literal("message.delta"),
  runId: runIdSchema,
  messageId: messageIdSchema,
  delta: z.string(),
  phase: textBlockPhaseSchema.optional(),
  timestamp: timestampSchema,
});

export const messagePhaseEventSchema = z.object({
  type: z.literal("message.phase"),
  runId: runIdSchema,
  messageId: messageIdSchema,
  phase: textBlockPhaseSchema,
  timestamp: timestampSchema,
});

export const toolStartedEventSchema = z.object({
  type: z.literal("tool.started"),
  runId: runIdSchema,
  toolCallId: toolCallIdSchema,
  toolName: z.string().min(1),
  input: z.record(z.unknown()).optional(),
  timestamp: timestampSchema,
});

export const toolUpdatedEventSchema = toolStartedEventSchema.extend({
  type: z.literal("tool.updated"),
  input: z.record(z.unknown()),
});

export const toolCompletedEventSchema = z.object({
  type: z.literal("tool.completed"),
  runId: runIdSchema,
  toolCallId: toolCallIdSchema,
  toolName: z.string().min(1),
  input: z.record(z.unknown()).optional(),
  durationMs: z.number().nonnegative().optional(),
  output: z.record(z.unknown()).optional(),
  outputSummary: z.string().optional(),
  artifacts: z.array(toolArtifactSchema).optional(),
  timestamp: timestampSchema,
});

export const runCompletedEventSchema = z.object({
  usage: tokenUsageSchema.optional(),
  performance: runPerformanceSchema.optional(),
  sessionStats: sessionStatsSchema.optional(),
  type: z.literal("run.completed"),
  assistantMessageId: messageIdSchema.optional(),
  runId: runIdSchema,
  timestamp: timestampSchema,
});

export const runCanceledEventSchema = z.object({
  usage: tokenUsageSchema.optional(),
  type: z.literal("run.canceled"),
  assistantMessageId: messageIdSchema.optional(),
  runId: runIdSchema,
  timestamp: timestampSchema,
});

export const runFailedEventSchema = z.object({
  assistantMessageId: messageIdSchema.optional(),
  usage: tokenUsageSchema.optional(),
  type: z.literal("run.failed"),
  runId: runIdSchema,
  error: zoraErrorSchema,
  timestamp: timestampSchema,
});

export const thinkingDeltaEventSchema = z.object({
  type: z.literal("thinking.delta"),
  runId: runIdSchema,
  messageId: messageIdSchema,
  delta: z.string(),
  timestamp: timestampSchema,
});

export const canvasSyncEventSchema = z.object({
  type: z.literal("canvas.sync"),
  runId: runIdSchema,
  timestamp: timestampSchema,
});

export const contextCompactedEventSchema = z.object({
  type: z.literal("context.compacted"),
  runId: runIdSchema,
  timestamp: timestampSchema,
  metadata: z
    .object({
      beforeTokens: z.number().int().nonnegative(),
      afterTokens: z.number().int().nonnegative(),
      compactedMessageCount: z.number().int().nonnegative(),
      retainedMessageCount: z.number().int().nonnegative(),
      historyVersion: z.number().int().nonnegative(),
    })
    .optional(),
});

export const billingErrorCodeSchema = z.enum([
  "insufficient_credits",
  "model_not_accessible",
  "resolution_not_allowed",
  "concurrency_limit",
]);

export type BillingErrorCode = z.infer<typeof billingErrorCodeSchema>;

export const billingErrorEventSchema = z.object({
  type: z.literal("billing.error"),
  runId: runIdSchema,
  timestamp: timestampSchema,
  code: billingErrorCodeSchema,
  message: z.string(),
  // Credits-specific (only for insufficient_credits)
  currentBalance: z.number().optional(),
  requiredAmount: z.number().optional(),
  plan: z.string().optional(),
  dailyClaimed: z.boolean().optional(),
});

export const streamEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("account.switched"),
    runId: runIdSchema,
    timestamp: timestampSchema,
    engineId: agentEngineIdSchema,
    fromAccountId: z.string().min(1),
    fromAccountLabel: z.string(),
    toAccountId: z.string().min(1),
    toAccountLabel: z.string(),
    reason: z.string(),
    message: z.string().min(1),
  }),
  z.object({
    type: z.literal("context.updated"),
    runId: runIdSchema,
    timestamp: timestampSchema,
    status: contextStatusSchema,
  }),
  z.object({
    type: z.literal("user_question.requested"),
    runId: runIdSchema,
    timestamp: timestampSchema,
    request: userQuestionRequestSchema,
  }),
  z.object({
    type: z.literal("user_question.resolved"),
    runId: runIdSchema,
    timestamp: timestampSchema,
    resolution: userQuestionResolutionSchema,
  }),
  runStartedEventSchema,
  messageDeltaEventSchema,
  messagePhaseEventSchema,
  thinkingDeltaEventSchema,
  toolStartedEventSchema,
  toolUpdatedEventSchema,
  toolCompletedEventSchema,
  runCanceledEventSchema,
  runCompletedEventSchema,
  runFailedEventSchema,
  z.object({
    type: z.literal("run.save_pending"),
    runId: runIdSchema,
    timestamp: timestampSchema,
  }),
  canvasSyncEventSchema,
  z.object({
    type: z.literal("design_document.updated"),
    runId: runIdSchema,
    timestamp: timestampSchema,
    document: openPencilDocumentSchema,
  }),
  contextCompactedEventSchema,
  billingErrorEventSchema,
]);

export type StreamEvent = z.infer<typeof streamEventSchema>;

export function compactionNotice(
  event: Extract<StreamEvent, { type: "context.compacted" }>,
): SystemNoticeBlock {
  return {
    type: "system_notice",
    noticeType: "compaction",
    ...(event.metadata ? { details: event.metadata } : {}),
    message: "较早的对话已整理为摘要，历史消息和图片仍可查看。",
    timestamp: event.timestamp,
  };
}

export function accountSwitchNotice(
  event: Extract<StreamEvent, { type: "account.switched" }>,
): SystemNoticeBlock {
  return {
    type: "system_notice",
    noticeType: "account_switched",
    message: event.message,
    timestamp: event.timestamp,
  };
}

/**
 * Parse an untrusted wire event and repair the error payload on run.failed.
 * Returning null keeps malformed lifecycle events out of application state.
 */
export function normalizeStreamEvent(value: unknown): StreamEvent | null {
  if (typeof value !== "object" || value === null) return null;

  const record = value as Record<string, unknown>;
  const candidate =
    record.type === "run.failed"
      ? { ...record, error: normalizeZoraError(record.error) }
      : value;
  const result = streamEventSchema.safeParse(candidate);
  return result.success ? result.data : null;
}
