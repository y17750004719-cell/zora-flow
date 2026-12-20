export const COMPACTION_CONFIG = {
  userContextLimit: 256_000,
  compactThreshold: 0.8,
  fallbackBuffer: 20_000,
  retainedMessageBudget: 64_000,
  maxRetainedAgentTokens: 10_000,
  unknownCapacityLimit: 120_000,
  summaryTimeoutMs: 60_000,
} as const;

import { readEnvWithFallback } from "./env-fallback.js";

export function contextConfig(env: NodeJS.ProcessEnv = process.env) {
  const value = (name: string) =>
    readEnvWithFallback(env, name.replace(/^LOOMIC_/, "ZORA_"), name);
  const positive = (name: string, fallback: number) => {
    const raw = value(name);
    const parsed = Number(raw);
    if (!raw?.trim()) return fallback;
    if (!Number.isSafeInteger(parsed) || parsed <= 0)
      throw new Error(
        `${name.replace(/^LOOMIC_/, "ZORA_")} must be a positive integer`,
      );
    return parsed;
  };
  const ratio = Number(
    value("LOOMIC_COMPACT_THRESHOLD")?.trim() ||
      COMPACTION_CONFIG.compactThreshold,
  );
  if (!Number.isFinite(ratio) || ratio <= 0 || ratio > 1)
    throw new Error(
      "ZORA_COMPACT_THRESHOLD must be greater than 0 and at most 1",
    );
  const config = {
    userContextLimit: positive(
      "LOOMIC_USER_CONTEXT_LIMIT",
      COMPACTION_CONFIG.userContextLimit,
    ),
    compactThreshold: ratio,
    // Use an explicit ceiling only when model capacity is unknown.
    unknownCapacityLimit: value("LOOMIC_UNKNOWN_CONTEXT_LIMIT")?.trim()
      ? positive(
          "LOOMIC_UNKNOWN_CONTEXT_LIMIT",
          COMPACTION_CONFIG.unknownCapacityLimit,
        )
      : undefined,
    summaryTimeoutMs: positive(
      "LOOMIC_SUMMARY_TIMEOUT_MS",
      COMPACTION_CONFIG.summaryTimeoutMs,
    ),
    fallbackBuffer: positive(
      "LOOMIC_FALLBACK_BUFFER",
      COMPACTION_CONFIG.fallbackBuffer,
    ),
    retainedMessageBudget: positive(
      "LOOMIC_RETAINED_MESSAGE_BUDGET",
      COMPACTION_CONFIG.retainedMessageBudget,
    ),
    maxRetainedAgentTokens: positive(
      "LOOMIC_MAX_RETAINED_AGENT_TOKENS",
      COMPACTION_CONFIG.maxRetainedAgentTokens,
    ),
  };
  if (config.fallbackBuffer >= config.userContextLimit)
    throw new Error(
      "Compaction buffer must be smaller than user context limit",
    );
  return config;
}
