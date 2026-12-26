// Adapted from stablyai/orca (src/renderer/src/components/status-bar/usage/StatusBarProviderSegment.tsx @ 77cb0af3), MIT License, Copyright (c) 2026 Lovecast Inc.
// Adapted from stablyai/orca (src/renderer/src/components/status-bar/usage/usage-meter.tsx @ 77cb0af3), MIT License, Copyright (c) 2026 Lovecast Inc.
"use client";

import {
  ProviderIcon,
  providerIconPath,
} from "@/components/settings/provider-accounts/provider-icon";
import type {
  AgentAccountRuntimeStatus,
  ProviderAccountsOverviewResponse,
  UsageProviderSnapshot,
} from "@zora/shared";
import { Fragment } from "react";
import {
  clampUsedPercent,
  summarizeAntigravityPools,
} from "./antigravity-pools";
import {
  type QuotaDisplay,
  type QuotaView,
  accountQuotaWindows,
  quotaPercent,
  usageProviderWindows,
} from "./quota-display";
import { formatResetCountdownFromSeconds } from "./reset-countdown";

export type AccountProviderItem =
  ProviderAccountsOverviewResponse["providers"][number];

const PROVIDER_DISPLAY_NAMES: Record<string, string> = {
  codex: "Codex",
  claude: "Claude",
  antigravity: "Antigravity",
  deepseek: "DeepSeek",
  zcode: "GLM",
  "opencode-go": "OpenCode Go",
  copilot: "GitHub Copilot",
  minimax: "MiniMax",
  grok: "Grok",
  cursor: "Cursor",
};

export function getStatusBarProviderLabel(id: string, fallback?: string) {
  return PROVIDER_DISPLAY_NAMES[id] ?? fallback ?? id;
}

export function getActiveAccountStatus(
  provider: AccountProviderItem,
): AgentAccountRuntimeStatus | undefined {
  const activeId = provider.activeAccountId ?? provider.accounts[0]?.id;
  return activeId ? provider.accountStatuses?.[activeId] : undefined;
}

export function isAccountProviderVisible(
  provider: AccountProviderItem,
): boolean {
  if (provider.accounts.some((account) => account.kind === "managed")) {
    return true;
  }
  return provider.accounts.some((account) => {
    const status = provider.accountStatuses?.[account.id];
    if (!status) return false;
    return (
      status.loggedIn ||
      status.usageStatus === "available" ||
      Boolean(
        status.rateLimits?.primary ||
          status.rateLimits?.secondary ||
          status.rateLimits?.buckets?.length,
      )
    );
  });
}

export function isUsageProviderVisible(item: UsageProviderSnapshot): boolean {
  return item.status === "available" || item.status === "error";
}

export function formatWindowDurationShort(mins: number | null): string {
  if (mins === 300) return "5h";
  if (mins === 10080) return "周";
  if (mins && mins >= 1440) {
    const days = Math.round(mins / 1440);
    return days === 7 ? "周" : `${days}天`;
  }
  if (mins && mins >= 60) return `${Math.round(mins / 60)}h`;
  if (mins && mins > 0) return `${mins}m`;
  return "";
}

export function formatUsageWindowNameShort(
  name: string,
  mins: number | null,
): string {
  const fromDuration = formatWindowDurationShort(mins);
  if (fromDuration) return fromDuration;
  const lower = name.toLowerCase();
  if (lower.includes("session") || lower.includes("5h")) return "5h";
  if (lower.includes("week")) return "周";
  if (lower.includes("month")) return "月";
  return name;
}

export function MiniQuotaBar({
  percent,
  compact = false,
}: {
  percent: number;
  compact?: boolean;
}) {
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  return (
    <span
      data-usage-bar=""
      aria-hidden="true"
      className={`inline-block shrink-0 overflow-hidden rounded-full bg-muted-foreground/20 ${compact ? "h-[5px] w-7" : "h-1.5 w-9"}`}
    >
      <span
        className="block h-full rounded-full bg-muted-foreground/65 transition-[width] duration-300"
        style={{ width: `${clamped}%` }}
      />
    </span>
  );
}

export function StatusBarAccountProviderChip({
  provider,
  nowMs,
  display,
  view,
}: {
  provider: AccountProviderItem;
  nowMs: number;
  display: QuotaDisplay;
  view: QuotaView;
}) {
  const status = getActiveAccountStatus(provider);
  const limits = status?.rateLimits;

  if (provider.id === "antigravity") {
    const summary = summarizeAntigravityPools(limits);
    if (summary.pools.length === 0) {
      return (
        <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
          <ProviderIcon id={provider.id} className="size-3.5" />
          <span className="text-muted-foreground">--</span>
        </span>
      );
    }
    const percent = quotaPercent(
      (view === "detailed" ? summary.primaryTightestUsedPercent : null) ??
        100 - (summary.tightestRemainingPercent ?? 0),
      display,
    );
    return (
      <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
        <ProviderIcon id={provider.id} className="size-3.5" />
        <MiniQuotaBar percent={percent} />
        <span className="inline-flex items-center gap-1.5">
          {view === "compact" ? (
            <span>{percent}%</span>
          ) : (
            summary.pools.map((pool, poolIndex) => (
              <Fragment key={pool.key}>
                {poolIndex > 0 && (
                  <span className="text-border select-none">{" | "}</span>
                )}
                <span className="inline-flex items-center gap-1">
                  {pool.label && (
                    <span className="text-foreground/90">{`${pool.label} `}</span>
                  )}
                  {pool.windows.map((window, winIndex) => (
                    <Fragment key={`${pool.key}-${window.label}-${winIndex}`}>
                      {winIndex > 0 && (
                        <span className="text-muted-foreground/70">
                          {" · "}
                        </span>
                      )}
                      <span>
                        <span className="text-foreground">
                          {quotaPercent(window.usedPercent, display)}%
                        </span>
                        {window.label ? (
                          <span className="text-muted-foreground">
                            {" "}
                            {window.label}
                          </span>
                        ) : null}
                      </span>
                    </Fragment>
                  ))}
                </span>
              </Fragment>
            ))
          )}
        </span>
      </span>
    );
  }

  const windows = accountQuotaWindows(limits);

  if (windows.length === 0) {
    return (
      <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
        <ProviderIcon id={provider.id} className="size-3.5" />
        <span className="text-muted-foreground">--</span>
      </span>
    );
  }

  const tightestUsed = windows.reduce(
    (max, item) => Math.max(max, clampUsedPercent(item.usedPercent)),
    0,
  );
  const percent = quotaPercent(tightestUsed, display);

  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      <ProviderIcon id={provider.id} className="size-3.5" />
      <MiniQuotaBar percent={percent} />
      <span className="inline-flex items-center gap-1">
        {view === "compact" ? (
          <span>{percent}%</span>
        ) : (
          windows.map((window, index) => {
            const remaining = quotaPercent(window.usedPercent, display);
            const countdown = formatResetCountdownFromSeconds(
              window.resetsAt,
              nowMs,
            );
            const fallbackLabel = formatWindowDurationShort(
              window.windowDurationMins,
            );
            const suffix = countdown ?? fallbackLabel;
            return (
              <Fragment key={`${window.windowDurationMins}-${index}`}>
                {index > 0 && (
                  <span className="text-muted-foreground/70">{" · "}</span>
                )}
                <span>
                  <span className="text-foreground">{remaining}%</span>
                  {suffix ? (
                    <span className="text-muted-foreground"> {suffix}</span>
                  ) : null}
                </span>
              </Fragment>
            );
          })
        )}
      </span>
    </span>
  );
}

export function StatusBarUsageProviderChip({
  item,
  display,
  view,
}: {
  item: UsageProviderSnapshot;
  display: QuotaDisplay;
  view: QuotaView;
}) {
  const hasIcon = Boolean(providerIconPath(item.providerId));
  const shortName = getStatusBarProviderLabel(
    item.providerId,
    item.displayName,
  );
  const badge = hasIcon ? (
    <ProviderIcon id={item.providerId} className="size-3.5" />
  ) : (
    <span className="font-medium text-foreground/85">{shortName}</span>
  );

  const windowEntries = usageProviderWindows(item);
  if (windowEntries.length > 0) {
    const tightestUsed = windowEntries.reduce(
      (max, entry) => Math.max(max, clampUsedPercent(entry.usedPercent)),
      0,
    );
    const visibleEntries = windowEntries.slice(0, 2);
    return (
      <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
        {badge}
        <MiniQuotaBar percent={quotaPercent(tightestUsed, display)} />
        <span className="inline-flex items-center gap-1">
          {view === "compact" ? (
            <span>{quotaPercent(tightestUsed, display)}%</span>
          ) : (
            visibleEntries.map((entry, index) => (
              <Fragment key={`${entry.label}-${index}`}>
                {index > 0 && (
                  <span className="text-muted-foreground/70">{" · "}</span>
                )}
                <span>
                  <span className="text-foreground">
                    {quotaPercent(entry.usedPercent, display)}%
                  </span>
                  {entry.label ? (
                    <span className="text-muted-foreground">
                      {" "}
                      {formatUsageWindowNameShort(
                        entry.label,
                        entry.windowDurationMins,
                      )}
                    </span>
                  ) : null}
                </span>
              </Fragment>
            ))
          )}
        </span>
      </span>
    );
  }

  if (item.balances && item.balances.length > 0) {
    const balanceText = item.balances
      .map(
        (balance) => `${balance.currency} ${balance.totalBalance.toFixed(2)}`,
      )
      .join(" · ");
    return (
      <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
        {badge}
        <span className="text-foreground">{balanceText}</span>
      </span>
    );
  }

  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      {badge}
      <span className="text-muted-foreground">--</span>
    </span>
  );
}
