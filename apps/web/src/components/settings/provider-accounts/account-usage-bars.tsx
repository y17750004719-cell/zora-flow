// Adapted from stablyai/orca (src/renderer/src/components/settings/accounts/account-card-usage.tsx @ d79403de), MIT License, Copyright (c) 2026 Lovecast Inc.
"use client";
import type {
  AgentRunnerRateLimitWindow,
  AgentRunnerRateLimits,
} from "@zora/shared";

import {
  type QuotaDisplay,
  quotaPercent,
} from "../../status-bar/quota-display";

export function UsageBar({
  window,
  label,
  display = "remaining",
  detailed = false,
}: {
  window: AgentRunnerRateLimitWindow;
  label: string;
  display?: QuotaDisplay;
  detailed?: boolean;
}) {
  const remaining = Math.max(0, Math.min(100, 100 - window.usedPercent));
  const color =
    remaining >= 35
      ? "bg-emerald-600 dark:bg-emerald-500"
      : remaining >= 15
        ? "bg-yellow-600 dark:bg-yellow-500"
        : "bg-red-500";
  const percent = quotaPercent(window.usedPercent, display);
  const fill = (
    <span
      className={`block h-full ${color}`}
      style={{ width: `${percent}%` }}
    />
  );
  if (detailed) {
    const reset = window.resetsAt ? new Date(window.resetsAt * 1000) : null;
    const today = reset?.toDateString() === new Date().toDateString();
    const timestamp =
      reset &&
      `${today ? "今日" : `${reset.getMonth() + 1}月${reset.getDate()}日`} ${reset.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false })} 重置`;
    return (
      <div className="space-y-1.5 text-xs" data-usage-window={label}>
        <div className="flex items-baseline gap-2">
          <span className="font-medium">{label}</span>
          {timestamp && (
            <span className="text-[11px] text-muted-foreground">
              {timestamp}
            </span>
          )}
          <span className="ml-auto font-medium tabular-nums">{percent}%</span>
        </div>
        <div className="h-1.5 overflow-hidden rounded-full bg-muted">
          {fill}
        </div>
      </div>
    );
  }
  return (
    <div
      className="flex items-center gap-2 text-xs"
      title={
        window.resetsAt
          ? `重置：${new Date(window.resetsAt * 1000).toLocaleString()}`
          : undefined
      }
    >
      <span className="w-8 shrink-0 text-muted-foreground">{label}</span>
      <span className="h-1.5 w-20 shrink-0 overflow-hidden rounded-full bg-muted">
        {fill}
      </span>
      <span className="w-20 shrink-0 whitespace-nowrap text-right tabular-nums">
        剩余 {Math.round(remaining)}%
      </span>
    </div>
  );
}
export function AccountUsageBars({
  limits,
}: { limits?: AgentRunnerRateLimits | null | undefined }) {
  if (!limits?.primary && !limits?.secondary)
    return (
      <span className="shrink-0 whitespace-nowrap text-xs text-muted-foreground">
        用量不可用
      </span>
    );
  const windows = [limits.primary, limits.secondary]
    .filter((entry): entry is AgentRunnerRateLimitWindow => Boolean(entry))
    .sort((a, b) => (b.windowDurationMins ?? 0) - (a.windowDurationMins ?? 0));
  return (
    <div className="shrink-0 space-y-1">
      {windows.map((entry, index) => (
        <UsageBar
          key={`${entry.windowDurationMins}-${index}`}
          window={entry}
          label={
            (entry.windowDurationMins ?? 0) >= 10080
              ? "每周"
              : (entry.windowDurationMins ?? 0) >= 60
                ? `${Math.round((entry.windowDurationMins ?? 0) / 60)}h`
                : "额度"
          }
        />
      ))}
    </div>
  );
}
