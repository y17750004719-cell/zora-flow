import { z } from "zod";

import {
  chatModelThinkingCapabilitySchema,
  thinkingEffortSchema,
} from "./providers/thinking.js";

export const agentEngineIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9][a-z0-9-]*$/);
export const externalAgentRunnerIdSchema = z.enum(["codex"]);
export const codexPermissionModeSchema = z.enum(["safe", "workspace"]);

export const codexRunnerConfigSchema = z.object({
  enabled: z.boolean().default(false),
  binaryPath: z.string().min(1).optional(),
  defaultModel: z.string().min(1).optional(),
  defaultReasoningEffort: thinkingEffortSchema.default("default"),
  permissionMode: codexPermissionModeSchema.default("safe"),
  workspaceDir: z.string().min(1).optional(),
});

export const agentRunnerRateLimitWindowSchema = z.object({
  usedPercent: z.number().min(0).max(100),
  windowDurationMins: z.number().int().positive().nullable(),
  resetsAt: z.number().int().nonnegative().nullable(),
});

export const agentRunnerRateLimitBucketSchema = z.object({
  id: z.string().min(1).optional(),
  group: z.string().min(1).optional(),
  name: z.string().min(1).optional(),
  usedPercent: z.number().min(0).max(100),
  windowDurationMins: z.number().int().positive().nullable(),
  resetsAt: z.number().int().nonnegative().nullable(),
});

export const agentRunnerRateLimitsSchema = z.object({
  ordinaryUsageAllowed: z.boolean().nullable(),
  planType: z.string().nullable(),
  primary: agentRunnerRateLimitWindowSchema.nullable(),
  secondary: agentRunnerRateLimitWindowSchema.nullable(),
  buckets: z.array(agentRunnerRateLimitBucketSchema).optional(),
  spendControlReached: z.boolean().nullable(),
  rateLimitReachedType: z.string().nullable(),
  credits: z
    .object({ balance: z.number().nonnegative(), unlimited: z.boolean() })
    .optional(),
  updatedAt: z.string(),
});

export const agentRunnerModelSchema = z.object({
  id: z.string(),
  displayName: z.string(),
  description: z.string().optional(),
  isDefault: z.boolean().optional(),
  thinking: chatModelThinkingCapabilitySchema.optional(),
});

export const agentRunnerProbeResultSchema = z.object({
  installed: z.boolean(),
  authenticated: z.boolean(),
  version: z.string().optional(),
  binaryPath: z.string().optional(),
  accountLabel: z.string().optional(),
  planType: z.string().nullable().optional(),
  loginCommand: z.string().optional(),
  models: z.array(agentRunnerModelSchema),
  defaultModel: z.string().optional(),
  rateLimits: agentRunnerRateLimitsSchema.nullable().optional(),
  warning: z.string().optional(),
  error: z.string().optional(),
  probedAt: z.string(),
});

export const agentRunnerDefaultsUpdateSchema = z.object({
  defaultEngine: agentEngineIdSchema.optional(),
  defaultReasoningEffort: thinkingEffortSchema.optional(),
  globalPermissionMode: z.enum(["safe", "workspace"]).optional(),
});

export const agentRunnersOverviewResponseSchema = z.object({
  defaultEngine: agentEngineIdSchema,
  defaultReasoningEffort: thinkingEffortSchema,
  runners: z.array(
    z.object({
      id: externalAgentRunnerIdSchema,
      displayName: z.string(),
      description: z.string(),
      enabled: z.boolean(),
      config: codexRunnerConfigSchema,
      probe: agentRunnerProbeResultSchema.nullable().optional(),
      rateLimits: agentRunnerRateLimitsSchema.nullable().optional(),
    }),
  ),
});

export const agentRunnerTestResponseSchema = z.object({
  ok: z.boolean(),
  latencyMs: z.number().nonnegative().optional(),
  message: z.string().optional(),
});

export type AgentEngineId = z.infer<typeof agentEngineIdSchema>;
export type ExternalAgentRunnerId = z.infer<typeof externalAgentRunnerIdSchema>;
export type CodexPermissionMode = z.infer<typeof codexPermissionModeSchema>;
export type CodexRunnerConfig = z.infer<typeof codexRunnerConfigSchema>;
export type AgentRunnerRateLimitWindow = z.infer<
  typeof agentRunnerRateLimitWindowSchema
>;
export type AgentRunnerRateLimitBucket = z.infer<
  typeof agentRunnerRateLimitBucketSchema
>;
export type AgentRunnerRateLimits = z.infer<typeof agentRunnerRateLimitsSchema>;
export type AgentRunnerModel = z.infer<typeof agentRunnerModelSchema>;
export type AgentRunnerProbeResult = z.infer<
  typeof agentRunnerProbeResultSchema
>;
export type AgentRunnerDefaultsUpdate = z.infer<
  typeof agentRunnerDefaultsUpdateSchema
>;
export type AgentRunnersOverviewResponse = z.infer<
  typeof agentRunnersOverviewResponseSchema
>;
export type AgentRunnerTestResponse = z.infer<
  typeof agentRunnerTestResponseSchema
>;
