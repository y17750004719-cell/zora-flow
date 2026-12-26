import type {
  AgentRunnerRateLimits,
  UsageProviderSnapshot,
} from "@zora/shared";
import { remainingPercentFromUsed } from "./antigravity-pools";

export type QuotaDisplay = "remaining" | "used";
export type QuotaView = "detailed" | "compact";

export function quotaPercent(used: number, display: QuotaDisplay) {
  const remaining = remainingPercentFromUsed(used);
  return display === "remaining" ? remaining : 100 - remaining;
}

export function accountQuotaWindows(
  limits: AgentRunnerRateLimits | null | undefined,
) {
  return [limits?.primary, limits?.secondary]
    .filter((window) => window != null)
    .sort(
      (a, b) =>
        (a.windowDurationMins ?? Number.POSITIVE_INFINITY) -
        (b.windowDurationMins ?? Number.POSITIVE_INFINITY),
    );
}

export function usageProviderWindows(item: UsageProviderSnapshot) {
  return [
    ...Object.entries(item.windows ?? {}).flatMap(([label, window]) =>
      window ? [{ ...window, label }] : [],
    ),
    ...(item.buckets ?? []).map((bucket) => ({
      ...bucket,
      label: bucket.name,
    })),
  ];
}
