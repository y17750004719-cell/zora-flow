// Adapted from stablyai/orca (status-bar/usage/ProviderDetailsMenu.tsx, provider-usage-panel.tsx and PrepaidBalanceDetails.tsx @ 77cb0af3), MIT License, Copyright (c) 2026 Lovecast Inc.
"use client";

import { UsageBar } from "@/components/settings/provider-accounts/account-usage-bars";
import { ProviderIcon } from "@/components/settings/provider-accounts/provider-icon";
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";
import { refreshUsageProvider } from "@/lib/provider-accounts-api";
import { refreshProviderAccounts } from "@/lib/provider-accounts-store";
import type { UsageProviderSnapshot } from "@zora/shared";
import { ArrowRight, RefreshCw } from "lucide-react";
import { useState } from "react";
import {
  type QuotaDisplay,
  type QuotaView,
  usageProviderWindows,
} from "./quota-display";
import { QuotaRosterRow } from "./quota-roster-row";
import { formatUsageWindowNameShort } from "./status-bar-provider-chip";

export function UsageProviderQuickPopover({
  token,
  item,
  display,
  view,
  nowMs,
  onManageAccounts,
}: {
  token: string;
  item: UsageProviderSnapshot;
  display: QuotaDisplay;
  view: QuotaView;
  nowMs: number;
  onManageAccounts: (providerId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const handleRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await refreshUsageProvider(token, item.providerId);
      await refreshProviderAccounts(token, false, false);
    } finally {
      setRefreshing(false);
    }
  };

  const windows = usageProviderWindows(item).map((window) => ({
    ...window,
    label: formatUsageWindowNameShort(window.label, window.windowDurationMins),
  }));
  const balanceText = item.balances
    ?.map((balance) => `${balance.currency} ${balance.totalBalance.toFixed(2)}`)
    .join(" · ");

  return (
    <DropdownMenuSub open={open} onOpenChange={setOpen}>
      <DropdownMenuSubTrigger
        aria-label={item.displayName}
        openOnHover
        onClick={() => setOpen(true)}
        className="gap-2 px-2.5 py-2.5"
        data-quota-provider={item.providerId}
      >
        <QuotaRosterRow
          id={item.providerId}
          name={item.displayName}
          groups={[windows]}
          balance={balanceText ?? ""}
          display={display}
          view={view}
          nowMs={nowMs}
        />
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent
        side="right"
        align="start"
        sideOffset={8}
        data-status-bar-popover={item.providerId}
        className="w-[360px] max-w-[calc(100vw-1rem)] p-0"
      >
        <div className="flex items-center justify-between gap-2 px-3 py-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <ProviderIcon id={item.providerId} className="size-4" />
            <div className="min-w-0">
              <div className="truncate text-xs font-semibold text-foreground">
                {item.displayName}
              </div>
              <div className="truncate text-[11px] text-muted-foreground">
                {item.status === "available"
                  ? item.balanceAvailable === false
                    ? "余额不可用"
                    : "已连接"
                  : (item.message ?? "状态异常")}
              </div>
            </div>
          </div>
          <button
            type="button"
            aria-label={`刷新 ${item.displayName} 用量`}
            disabled={refreshing}
            onClick={() => void handleRefresh()}
            className="grid size-6 shrink-0 place-items-center rounded text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-foreground/45 disabled:opacity-40"
          >
            <RefreshCw
              className={`size-3.5 ${refreshing ? "animate-spin" : ""}`}
            />
          </button>
        </div>

        <div className="space-y-1.5 border-t border-border/70 px-3 py-2.5 text-xs">
          {item.balances?.map((balance) => (
            <div
              key={balance.currency}
              className="space-y-1 rounded-md bg-muted/40 px-2 py-1.5"
            >
              {[
                ["可用余额", balance.totalBalance],
                ["充值余额", balance.toppedUpBalance],
                ["赠金余额", balance.grantedBalance],
              ].map(
                ([label, value]) =>
                  typeof value === "number" && (
                    <div
                      key={label}
                      className="flex items-center justify-between tabular-nums"
                    >
                      <span className="text-muted-foreground">{label}</span>
                      <span>
                        {balance.currency} {value.toFixed(2)}
                      </span>
                    </div>
                  ),
              )}
            </div>
          ))}
          {windows.map((window, index) => (
            <UsageBar
              key={`${window.label}-${index}`}
              label={window.label}
              window={window}
              display={display}
              detailed
            />
          ))}
          {!item.balances?.length &&
            !Object.values(item.windows ?? {}).some(Boolean) &&
            !item.buckets?.length && (
              <p className="text-muted-foreground">
                {item.message || "用量不可用"}
              </p>
            )}
        </div>

        <DropdownMenuSeparator className="my-0" />
        <div className="p-1">
          <DropdownMenuItem
            onClick={() => {
              onManageAccounts(item.providerId);
            }}
            className="flex items-center justify-between px-2 py-1.5 text-xs text-muted-foreground"
          >
            <span>管理账户</span>
            <ArrowRight className="size-3.5" />
          </DropdownMenuItem>
        </div>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}
