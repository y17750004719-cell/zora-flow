// Adapted from stablyai/orca (usage/UsageRosterPanel.tsx, UsageRosterRowSummary.tsx and usage-roster-metrics.tsx @ 77cb0af3), MIT License, Copyright (c) 2026 Lovecast Inc.
import { ProviderIcon } from "@/components/settings/provider-accounts/provider-icon";
import type { AgentRunnerRateLimitWindow } from "@zora/shared";
import {
  type QuotaDisplay,
  type QuotaView,
  quotaPercent,
} from "./quota-display";
import { formatResetCountdownFromSeconds } from "./reset-countdown";
import { MiniQuotaBar } from "./status-bar-provider-chip";

export type QuotaWindow = AgentRunnerRateLimitWindow & { label: string };

export function QuotaRosterRow({
  id,
  name,
  plan,
  groups,
  balance,
  display,
  view,
  nowMs,
}: {
  id: string;
  name: string;
  plan?: string | null;
  groups: QuotaWindow[][];
  balance?: string;
  display: QuotaDisplay;
  view: QuotaView;
  nowMs: number;
}) {
  const windows = groups.flat();
  if (view === "compact") {
    const percent = windows.length
      ? quotaPercent(
          Math.max(...windows.map((window) => window.usedPercent)),
          display,
        )
      : null;
    return (
      <div
        title={name}
        className="flex min-w-0 flex-1 items-center gap-2.5 text-xs tabular-nums"
      >
        <ProviderIcon id={id} className="size-4" />
        {percent !== null ? (
          <>
            <MiniQuotaBar percent={percent} compact />
            <span>{percent}%</span>
          </>
        ) : (
          <span className="text-muted-foreground">
            {balance || "用量不可用"}
          </span>
        )}
      </div>
    );
  }
  const nextReset = windows
    .map((window) => window.resetsAt)
    .filter((reset) => reset != null)
    .sort((a, b) => a - b)[0];
  const countdown = formatResetCountdownFromSeconds(nextReset, nowMs);
  return (
    <div className="min-w-0 flex-1 space-y-1.5">
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
        <span className="flex size-5 items-center justify-center rounded-md border bg-muted">
          <ProviderIcon id={id} className="size-3.5" />
        </span>
        <span className="text-[13px] font-medium">
          {name}
          {plan && (
            <span className="font-normal text-muted-foreground"> · {plan}</span>
          )}
        </span>
        <span className="text-[11px] text-muted-foreground">
          {countdown
            ? countdown === "即将重置"
              ? countdown
              : `${countdown}后重置`
            : balance || (!windows.length ? "用量不可用" : "")}
        </span>
      </div>
      {groups.map(
        (group) =>
          group.length > 0 && (
            <div
              key={group[0]?.label}
              className="flex flex-wrap items-center gap-x-2.5 gap-y-1 pl-[30px]"
            >
              {group.map((window, index) => {
                const percent = quotaPercent(window.usedPercent, display);
                return (
                  <span
                    key={`${window.label}-${index}`}
                    className="flex items-center gap-1.5 whitespace-nowrap text-xs tabular-nums"
                  >
                    <span className="text-[11px] text-muted-foreground">
                      {window.label}
                    </span>
                    <MiniQuotaBar percent={percent} compact />
                    <span>{percent}%</span>
                  </span>
                );
              })}
            </div>
          ),
      )}
    </div>
  );
}
