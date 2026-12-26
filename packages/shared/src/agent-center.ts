import { z } from "zod";
import {
  agentEngineIdSchema,
  agentRunnerRateLimitsSchema,
} from "./agent-runners.js";
import { thinkingEffortSchema } from "./providers/thinking.js";

export const globalAgentPermissionModeSchema = z.enum(["safe", "workspace"]);
export const agentPermissionOverrideSchema = z.enum([
  "inherit",
  "safe",
  "workspace",
]);
export const agentAccountKindSchema = z.enum(["system", "managed"]);
export const agentMultiAccountSupportSchema = z.enum([
  "isolated",
  "single-system",
]);
export const agentAccountIdSchema = z
  .string()
  .min(1)
  .max(80)
  .regex(/^[a-z0-9][a-z0-9_-]*$/);
export const agentAccountMetaSchema = z
  .object({
    id: agentAccountIdSchema,
    kind: agentAccountKindSchema,
    label: z.string().min(1).max(200).optional(),
    paused: z.boolean().default(false),
    createdAt: z.string().datetime(),
  })
  .strict()
  .refine(
    (account) =>
      account.kind === "system"
        ? account.id === "system"
        : account.id !== "system",
    "Invalid account kind",
  );
export const agentAccountRuntimeStatusSchema = z.object({
  email: z.string().optional(),
  planType: z.string().nullish(),
  loggedIn: z.boolean(),
  authMode: z.string().optional(),
  rateLimits: agentRunnerRateLimitsSchema.nullish(),
  usageStatus: z.enum(["available", "unavailable", "error"]),
  usageUnavailableReason: z.string().optional(),
  liveCheckedAt: z.string().datetime(),
});
export const usageProviderSnapshotSchema = z.object({
  region: z.enum(["cn", "overseas"]).optional(),
  providerId: z.string().min(1),
  displayName: z.string(),
  category: z.enum(["usage-only", "more"]),
  status: z.enum(["available", "not-configured", "unsupported", "error"]),
  balanceAvailable: z.boolean().optional(),
  balances: z
    .array(
      z.object({
        currency: z.string(),
        totalBalance: z.number(),
        grantedBalance: z.number().optional(),
        toppedUpBalance: z.number().optional(),
      }),
    )
    .optional(),
  windows: z
    .record(
      z.string(),
      z
        .object({
          usedPercent: z.number().min(0).max(100),
          windowDurationMins: z.number().positive().nullable(),
          resetsAt: z.number().nonnegative().nullable(),
        })
        .nullable(),
    )
    .optional(),
  buckets: z
    .array(
      z.object({
        name: z.string(),
        usedPercent: z.number().min(0).max(100),
        windowDurationMins: z.number().positive().nullable(),
        resetsAt: z.number().nonnegative().nullable(),
      }),
    )
    .optional(),
  message: z.string().optional(),
  checkedAt: z.string().datetime(),
});
export const acpDistributionSchema = z.object({
  binary: z
    .record(
      z.object({
        archive: z.string().url(),
        cmd: z.string().min(1),
        args: z.array(z.string()).optional(),
        sha256: z
          .string()
          .regex(/^[a-fA-F0-9]{64}$/)
          .optional(),
      }),
    )
    .optional(),
  npx: z
    .object({
      package: z.string().min(1),
      args: z.array(z.string()).optional(),
      env: z.record(z.string()).optional(),
    })
    .optional(),
  uvx: z
    .object({
      package: z.string().min(1),
      args: z.array(z.string()).optional(),
      env: z.record(z.string()).optional(),
    })
    .optional(),
});
export const agentCatalogItemSchema = z.object({
  id: agentEngineIdSchema,
  name: z.string().min(1),
  version: z.string(),
  description: z.string().optional(),
  icon: z.string().url().optional(),
  distribution: acpDistributionSchema,
});
export const agentInstallProgressSchema = z.object({
  agentId: agentEngineIdSchema,
  status: z.enum([
    "pending",
    "downloading",
    "installing",
    "completed",
    "failed",
  ]),
  progress: z.number().min(0).max(100).optional(),
  message: z.string().optional(),
});
export const agentLoginMethodSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().optional(),
});
export const agentLoginSessionSchema = z.object({
  id: z.string(),
  agentId: agentEngineIdSchema,
  accountId: agentAccountIdSchema.optional(),
  status: z.enum(["pending", "completed", "failed", "canceled"]),
  authUrl: z.string().url().optional(),
  verificationUrl: z.string().url().optional(),
  userCode: z.string().optional(),
  message: z.string().optional(),
  committedAccountId: agentAccountIdSchema.optional(),
  committedLabel: z.string().min(1).max(200).optional(),
  deduplicated: z.boolean().optional(),
});
export const managedAgentInstallSchema = z
  .object({
    version: z.string().min(1),
    distributionType: z.enum(["binary", "npx", "uvx"]),
    executablePath: z.string().min(1),
    args: z.array(z.string()).optional(),
    installedAt: z.string().datetime(),
  })
  .strict();
export const agentConfigSchema = z
  .object({
    enabled: z.boolean().default(false),
    explicitlyDisabled: z.literal(true).optional(),
    binaryPath: z.string().min(1).optional(),
    defaultModel: z.string().min(1).optional(),
    defaultReasoningEffort: thinkingEffortSchema.default("default"),
    permissionMode: agentPermissionOverrideSchema.default("inherit"),
    workspaceDir: z.string().min(1).optional(),
    activeAccountId: agentAccountIdSchema.default("system"),
    accounts: z.array(agentAccountMetaSchema).min(1),
    managedInstall: managedAgentInstallSchema.optional(),
  })
  .strict()
  .superRefine((config, ctx) => {
    const ids = config.accounts.map((account) => account.id);
    if (
      new Set(ids).size !== ids.length ||
      !ids.includes("system") ||
      !ids.includes(config.activeAccountId)
    )
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Invalid accounts or active account",
      });
  });
export const agentCenterOverviewResponseSchema = z.object({
  defaultEngine: agentEngineIdSchema,
  defaultReasoningEffort: thinkingEffortSchema,
  globalPermissionMode: globalAgentPermissionModeSchema,
  agents: z.array(
    z.object({ id: agentEngineIdSchema, config: agentConfigSchema }),
  ),
  catalog: z.array(agentCatalogItemSchema),
});
export const providerAccountsOverviewResponseSchema = z.object({
  autoSwitchAccounts: z.boolean(),
  providers: z.array(
    z.object({
      id: agentEngineIdSchema,
      accounts: z.array(agentAccountMetaSchema),
      activeAccountId: agentAccountIdSchema,
      accountStatuses: z
        .record(z.string(), agentAccountRuntimeStatusSchema)
        .optional(),
    }),
  ),
  usageProviders: z.array(usageProviderSnapshotSchema),
});
export type GlobalAgentPermissionMode = z.infer<
  typeof globalAgentPermissionModeSchema
>;
export type AgentAccountKind = z.infer<typeof agentAccountKindSchema>;
export type AgentMultiAccountSupport = z.infer<
  typeof agentMultiAccountSupportSchema
>;
export type AgentPermissionOverride = z.infer<
  typeof agentPermissionOverrideSchema
>;
export type AgentAccountMeta = z.infer<typeof agentAccountMetaSchema>;
export type AgentConfig = z.infer<typeof agentConfigSchema>;
export type AgentAccountRuntimeStatus = z.infer<
  typeof agentAccountRuntimeStatusSchema
>;
export type UsageProviderSnapshot = z.infer<typeof usageProviderSnapshotSchema>;
export type AcpDistribution = z.infer<typeof acpDistributionSchema>;
export type AgentCatalogItem = z.infer<typeof agentCatalogItemSchema>;
export type AgentInstallProgress = z.infer<typeof agentInstallProgressSchema>;
export type AgentLoginMethod = z.infer<typeof agentLoginMethodSchema>;
export type AgentLoginSession = z.infer<typeof agentLoginSessionSchema>;
export type AgentCenterOverviewResponse = z.infer<
  typeof agentCenterOverviewResponseSchema
>;
export type ProviderAccountsOverviewResponse = z.infer<
  typeof providerAccountsOverviewResponseSchema
>;
