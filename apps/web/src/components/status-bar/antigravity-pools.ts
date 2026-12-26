// Adapted from stablyai/orca (src/shared/agent-usage/rate-limits/antigravity-usage-buckets.ts @ 77cb0af3), MIT License, Copyright (c) 2026 Lovecast Inc.
// Adapted from stablyai/orca (src/main/antigravity/agy-quota-group.ts @ 77cb0af3), MIT License, Copyright (c) 2026 Lovecast Inc.
import type {
  AgentRunnerRateLimitBucket,
  AgentRunnerRateLimitWindow,
  AgentRunnerRateLimits,
} from "@zora/shared";

const GEMINI_BUCKET_ID_RE = /^gemini(?:-|$)/i;
const GEMINI_GROUP_NAME_RE = /^gemini\b/i;

export type AgyQuotaGroup = "gemini" | "3p" | "all";

/** Maps an Antigravity model id to its shared quota group; unknown models affect all groups. */
export function agyQuotaGroup(model?: string): AgyQuotaGroup {
  const id = model?.trim();
  if (!id) return "all";
  if (/^(?:google\/)?(?:gemini|gemma)-|^tab_/i.test(id)) return "gemini";
  if (/^(?:anthropic\/|openai\/)?(?:claude-|gpt-|o[134](?:-|$))/i.test(id))
    return "3p";
  return "all";
}

export function isAntigravityPrimaryBucket(
  bucket: Pick<AgentRunnerRateLimitBucket, "id" | "group">,
): boolean {
  return bucket.id
    ? GEMINI_BUCKET_ID_RE.test(bucket.id)
    : GEMINI_GROUP_NAME_RE.test(bucket.group ?? "");
}

export function isAntigravitySecondaryBucket(
  buckets: readonly AgentRunnerRateLimitBucket[] | undefined,
  bucket: AgentRunnerRateLimitBucket,
): boolean {
  if (!buckets?.length) return false;
  let hasPrimary = false;
  let matchesSecondary = false;
  for (const item of buckets) {
    if (isAntigravityPrimaryBucket(item)) {
      hasPrimary = true;
    } else if (item === bucket) {
      matchesSecondary = true;
    }
  }
  return hasPrimary && matchesSecondary;
}

/** Primary (Gemini) buckets for rollups when present; otherwise all buckets. */
export function selectAntigravitySummaryBuckets<
  T extends AgentRunnerRateLimitBucket,
>(buckets: readonly T[]): readonly T[] {
  const primary = buckets.filter(isAntigravityPrimaryBucket);
  return primary.length > 0 ? primary : buckets;
}

export function clampUsedPercent(usedPercent: number): number {
  if (!Number.isFinite(usedPercent)) return 0;
  return Math.max(0, Math.min(100, usedPercent));
}

export function remainingPercentFromUsed(usedPercent: number): number {
  return Math.round(100 - clampUsedPercent(usedPercent));
}

export function formatAntigravityGroupLabel(
  group: string | undefined,
  isPrimary: boolean,
): string {
  const trimmed = group?.trim();
  if (!trimmed) return isPrimary ? "Gemini" : "Claude/GPT";
  const shortened = trimmed
    .replace(/\s+models$/i, "")
    .replace(/\s+and\s+/gi, "/")
    .trim();
  return shortened || trimmed;
}

function formatAntigravityWindowLabel(
  windowDurationMins: number | null,
  fallbackName?: string,
): string {
  if (windowDurationMins === 300) return "5h";
  if (windowDurationMins === 10080) return "周";
  if (windowDurationMins && windowDurationMins >= 1440) {
    const days = Math.round(windowDurationMins / 1440);
    return days === 7 ? "周" : `${days}天`;
  }
  if (windowDurationMins && windowDurationMins >= 60) {
    return `${Math.round(windowDurationMins / 60)}h`;
  }
  if (windowDurationMins && windowDurationMins > 0) {
    return `${windowDurationMins}m`;
  }
  return fallbackName?.replace(/\s*limit remaining$/i, "").trim() ?? "";
}

export type AntigravityPoolWindow = {
  label: string;
  usedPercent: number;
  remainingPercent: number;
  windowDurationMins: number | null;
  resetsAt: number | null;
};

export type AntigravityPoolSummary = {
  key: string;
  label: string;
  isPrimary: boolean;
  fiveHour: AntigravityPoolWindow | null;
  weekly: AntigravityPoolWindow | null;
  windows: AntigravityPoolWindow[];
  tightestUsedPercent: number;
  tightestRemainingPercent: number;
};

export type AntigravityPoolsSummary = {
  pools: AntigravityPoolSummary[];
  /** Tightest used percent across primary (Gemini) pool if present, else all pools. */
  primaryTightestUsedPercent: number | null;
  /** Tightest used percent across every visible pool. */
  tightestUsedPercent: number | null;
  tightestRemainingPercent: number | null;
  summaryText: string;
};

function toPoolWindow(
  window: Pick<
    AgentRunnerRateLimitWindow,
    "usedPercent" | "windowDurationMins" | "resetsAt"
  > & { name?: string | undefined },
): AntigravityPoolWindow {
  const usedPercent = clampUsedPercent(window.usedPercent);
  return {
    label: formatAntigravityWindowLabel(window.windowDurationMins, window.name),
    usedPercent,
    remainingPercent: remainingPercentFromUsed(usedPercent),
    windowDurationMins: window.windowDurationMins,
    resetsAt: window.resetsAt,
  };
}

function summarizeGroupBuckets(
  key: string,
  label: string,
  isPrimary: boolean,
  buckets: readonly AgentRunnerRateLimitBucket[],
): AntigravityPoolSummary {
  const sorted = [...buckets].sort((a, b) => {
    const aDur = a.windowDurationMins ?? Number.MAX_SAFE_INTEGER;
    const bDur = b.windowDurationMins ?? Number.MAX_SAFE_INTEGER;
    if (aDur !== bDur) return aDur - bDur;
    return b.usedPercent - a.usedPercent;
  });

  // Deduplicate by window duration (keeping the tightest / highest usedPercent bucket per window).
  const byWindow = new Map<string, AgentRunnerRateLimitBucket>();
  for (const bucket of sorted) {
    const windowKey =
      bucket.windowDurationMins !== null
        ? `dur:${bucket.windowDurationMins}`
        : `name:${bucket.name ?? bucket.id ?? "unknown"}`;
    const existing = byWindow.get(windowKey);
    if (!existing || bucket.usedPercent > existing.usedPercent) {
      byWindow.set(windowKey, bucket);
    }
  }

  const windows = [...byWindow.values()].map(toPoolWindow);
  const fiveHour = windows.find((w) => w.windowDurationMins === 300) ?? null;
  const weekly = windows.find((w) => w.windowDurationMins === 10080) ?? null;
  const tightestUsedPercent = windows.reduce(
    (max, item) => Math.max(max, item.usedPercent),
    0,
  );
  return {
    key,
    label,
    isPrimary,
    fiveHour,
    weekly,
    windows,
    tightestUsedPercent,
    tightestRemainingPercent: remainingPercentFromUsed(tightestUsedPercent),
  };
}

function formatPoolText(pool: AntigravityPoolSummary): string {
  const metrics = pool.windows
    .map((w) =>
      w.label ? `${w.remainingPercent}% ${w.label}` : `${w.remainingPercent}%`,
    )
    .join(" · ");
  if (!metrics) return "";
  return pool.label ? `${pool.label} ${metrics}` : metrics;
}

export function summarizeAntigravityPools(
  limits: AgentRunnerRateLimits | null | undefined,
): AntigravityPoolsSummary {
  if (!limits) {
    return {
      pools: [],
      primaryTightestUsedPercent: null,
      tightestUsedPercent: null,
      tightestRemainingPercent: null,
      summaryText: "",
    };
  }

  if (limits.buckets && limits.buckets.length > 0) {
    const grouped = new Map<
      string,
      {
        label: string;
        isPrimary: boolean;
        buckets: AgentRunnerRateLimitBucket[];
      }
    >();
    for (const bucket of limits.buckets) {
      const isPrimary = isAntigravityPrimaryBucket(bucket);
      const label = formatAntigravityGroupLabel(bucket.group, isPrimary);
      const key = isPrimary ? "gemini" : label.toLowerCase();
      const entry = grouped.get(key);
      if (entry) {
        entry.buckets.push(bucket);
      } else {
        grouped.set(key, { label, isPrimary, buckets: [bucket] });
      }
    }

    // Place Gemini primary pool first, preserving discovery order for other pools.
    const orderedEntries = [...grouped.entries()].sort(([, a], [, b]) => {
      if (a.isPrimary !== b.isPrimary) return a.isPrimary ? -1 : 1;
      return 0;
    });

    const pools = orderedEntries
      .map(([key, group]) =>
        summarizeGroupBuckets(key, group.label, group.isPrimary, group.buckets),
      )
      .filter((pool) => pool.windows.length > 0);

    if (pools.length === 0) {
      return {
        pools: [],
        primaryTightestUsedPercent: null,
        tightestUsedPercent: null,
        tightestRemainingPercent: null,
        summaryText: "",
      };
    }

    const summaryBuckets = selectAntigravitySummaryBuckets(limits.buckets);
    const primaryTightestUsedPercent = summaryBuckets.reduce(
      (max, bucket) => Math.max(max, clampUsedPercent(bucket.usedPercent)),
      0,
    );
    const tightestUsedPercent = pools.reduce(
      (max, pool) => Math.max(max, pool.tightestUsedPercent),
      0,
    );
    const summaryText = pools.map(formatPoolText).filter(Boolean).join(" | ");

    return {
      pools,
      primaryTightestUsedPercent,
      tightestUsedPercent,
      tightestRemainingPercent: remainingPercentFromUsed(tightestUsedPercent),
      summaryText,
    };
  }

  // Fallback for legacy responses without `buckets`: synthesize a single pool from primary/secondary.
  const fallbackWindows = [limits.primary, limits.secondary]
    .filter((entry): entry is AgentRunnerRateLimitWindow => Boolean(entry))
    .sort(
      (a, b) =>
        (a.windowDurationMins ?? Number.MAX_SAFE_INTEGER) -
        (b.windowDurationMins ?? Number.MAX_SAFE_INTEGER),
    )
    .map(toPoolWindow);

  if (fallbackWindows.length === 0) {
    return {
      pools: [],
      primaryTightestUsedPercent: null,
      tightestUsedPercent: null,
      tightestRemainingPercent: null,
      summaryText: "",
    };
  }

  const tightestUsedPercent = fallbackWindows.reduce(
    (max, item) => Math.max(max, item.usedPercent),
    0,
  );
  const pool: AntigravityPoolSummary = {
    key: "default",
    label: "",
    isPrimary: true,
    fiveHour: fallbackWindows.find((w) => w.windowDurationMins === 300) ?? null,
    weekly: fallbackWindows.find((w) => w.windowDurationMins === 10080) ?? null,
    windows: fallbackWindows,
    tightestUsedPercent,
    tightestRemainingPercent: remainingPercentFromUsed(tightestUsedPercent),
  };

  return {
    pools: [pool],
    primaryTightestUsedPercent: tightestUsedPercent,
    tightestUsedPercent,
    tightestRemainingPercent: remainingPercentFromUsed(tightestUsedPercent),
    summaryText: formatPoolText(pool),
  };
}
