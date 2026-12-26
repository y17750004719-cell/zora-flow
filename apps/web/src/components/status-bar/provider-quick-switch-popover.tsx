// Adapted from stablyai/orca (status-bar/usage/ProviderDetailsMenu.tsx, provider-usage-panel.tsx and PrepaidBalanceDetails.tsx @ 77cb0af3), MIT License, Copyright (c) 2026 Lovecast Inc.
// Adapted from stablyai/orca (status-bar/accounts/ProviderIdentityCard.tsx, AccountSwitchList.tsx, AccountSwitchRowItem.tsx, CodexSwitcherMenu.tsx, ClaudeSwitcherMenu.tsx and AntigravitySwitcherMenu.tsx @ 77cb0af3), MIT License, Copyright (c) 2026 Lovecast Inc.
"use client";

import type { AddAccountProvider } from "@/components/settings/provider-accounts/account-sign-in-row";
import { UsageBar } from "@/components/settings/provider-accounts/account-usage-bars";
import { ProviderIcon } from "@/components/settings/provider-accounts/provider-icon";
import {
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";
import { accountOperation, updateAccount } from "@/lib/provider-accounts-api";
import {
  refreshProviderAccounts,
  setProviderAccountsOverview,
} from "@/lib/provider-accounts-store";
import type { AgentAccountMeta, AgentAccountRuntimeStatus } from "@zora/shared";
import { ArrowRight, Check, Plus, RefreshCw } from "lucide-react";
import { useState } from "react";
import { summarizeAntigravityPools } from "./antigravity-pools";
import {
  type QuotaDisplay,
  type QuotaView,
  accountQuotaWindows,
  quotaPercent,
} from "./quota-display";
import { QuotaRosterRow } from "./quota-roster-row";
import {
  type AccountProviderItem,
  formatWindowDurationShort,
  getActiveAccountStatus,
  getStatusBarProviderLabel,
} from "./status-bar-provider-chip";

function accountDisplayLabel(
  account: AgentAccountMeta,
  status: AgentAccountRuntimeStatus | undefined,
): string {
  if (account.kind === "system") return "系统默认";
  return account.label ?? status?.email ?? "托管账户（未登录）";
}

function formatCompactAccountQuota(
  status: AgentAccountRuntimeStatus | undefined,
  display: QuotaDisplay,
): string {
  const windows = accountQuotaWindows(status?.rateLimits);
  return windows.length
    ? windows
        .map((window) => `${quotaPercent(window.usedPercent, display)}%`)
        .join(" · ")
    : status?.loggedIn
      ? "--"
      : "未登录";
}

export function ProviderQuickSwitchPopover({
  token,
  provider,
  nowMs,
  display,
  view,
  onAddAccount,
  onManageAccounts,
}: {
  token: string;
  provider: AccountProviderItem;
  nowMs: number;
  display: QuotaDisplay;
  view: QuotaView;
  onAddAccount: (provider: AddAccountProvider) => void;
  onManageAccounts: (providerId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [switchingId, setSwitchingId] = useState<string | null>(null);

  const displayName = getStatusBarProviderLabel(provider.id);
  const activeAccount =
    provider.accounts.find((item) => item.id === provider.activeAccountId) ??
    provider.accounts[0];
  const activeStatus = getActiveAccountStatus(provider);
  const plan = activeStatus?.planType ?? activeStatus?.rateLimits?.planType;
  const displayPlan = plan && plan.charAt(0).toUpperCase() + plan.slice(1);
  const supportsMultiAccount =
    provider.id === "codex" || provider.id === "claude";

  const handleRefreshSingle = async () => {
    if (refreshing || !activeAccount) return;
    setRefreshing(true);
    try {
      await accountOperation(
        token,
        provider.id,
        activeAccount.id,
        "refresh-usage",
      );
      await refreshProviderAccounts(token, false, false);
    } finally {
      setRefreshing(false);
    }
  };

  const handleSwitchAccount = async (accountId: string) => {
    if (accountId === provider.activeAccountId || switchingId) return;
    setSwitchingId(accountId);
    try {
      await updateAccount(token, provider.id, accountId, { active: true });
      setProviderAccountsOverview(
        token,
        (previous) =>
          previous && {
            ...previous,
            providers: previous.providers.map((item) =>
              item.id === provider.id
                ? { ...item, activeAccountId: accountId }
                : item,
            ),
          },
      );
      await refreshProviderAccounts(token, false, false);
    } catch {
      await refreshProviderAccounts(token, false, false);
    } finally {
      setSwitchingId(null);
    }
  };

  const antigravitySummary =
    provider.id === "antigravity"
      ? summarizeAntigravityPools(activeStatus?.rateLimits)
      : null;

  const groups = antigravitySummary?.pools.length
    ? antigravitySummary.pools.map((pool) =>
        pool.windows.map((window) => ({
          ...window,
          label: [pool.label, window.label].filter(Boolean).join(" ") || "额度",
        })),
      )
    : [
        accountQuotaWindows(activeStatus?.rateLimits).map((window) => ({
          ...window,
          label: formatWindowDurationShort(window.windowDurationMins) || "额度",
        })),
      ];

  return (
    <DropdownMenuSub open={open} onOpenChange={setOpen}>
      <DropdownMenuSubTrigger
        aria-label={displayName}
        openOnHover
        onClick={() => setOpen(true)}
        className="gap-2 px-2.5 py-2.5"
        data-quota-provider={provider.id}
      >
        <QuotaRosterRow
          id={provider.id}
          name={displayName}
          plan={displayPlan ?? null}
          groups={groups}
          display={display}
          view={view}
          nowMs={nowMs}
        />
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent
        side="right"
        align="start"
        sideOffset={8}
        data-status-bar-popover={provider.id}
        className="w-[360px] max-w-[calc(100vw-1rem)] p-0"
      >
        <div className="flex items-start justify-between gap-2 px-3 py-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <ProviderIcon id={provider.id} className="size-4" />
            <div className="min-w-0">
              <div className="truncate text-xs font-semibold text-foreground">
                {displayName}
              </div>
              <div className="truncate text-[11px] text-muted-foreground">
                {[
                  activeStatus?.email ??
                    (activeAccount
                      ? accountDisplayLabel(activeAccount, activeStatus)
                      : undefined),
                  displayPlan,
                ]
                  .filter(Boolean)
                  .join(" · ") || "未登录"}
              </div>
            </div>
          </div>
          <button
            type="button"
            aria-label={`刷新 ${displayName} 用量`}
            disabled={refreshing}
            onClick={() => void handleRefreshSingle()}
            className="grid size-6 shrink-0 place-items-center rounded text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-foreground/45 disabled:opacity-40"
          >
            <RefreshCw
              className={`size-3.5 ${refreshing ? "animate-spin" : ""}`}
            />
          </button>
        </div>

        <div className="space-y-3 border-t border-border/70 px-3 py-2.5">
          {groups.flat().map((window, index) => (
            <UsageBar
              key={`${window.label}-${index}`}
              window={window}
              label={window.label}
              display={display}
              detailed
            />
          ))}
          {!groups.some((group) => group.length) && (
            <p className="text-xs text-muted-foreground">用量不可用</p>
          )}
        </div>

        {supportsMultiAccount && (
          <>
            <DropdownMenuSeparator className="my-0" />
            <DropdownMenuGroup className="p-1">
              <DropdownMenuLabel className="flex items-center justify-between px-2 py-1 text-[11px]">
                <span>切换账户</span>
                <span>{display === "remaining" ? "剩余" : "已用"}</span>
              </DropdownMenuLabel>
              <div className="max-h-52 overflow-y-auto">
                {provider.accounts.map((account) => {
                  const status = provider.accountStatuses?.[account.id];
                  const active = provider.activeAccountId === account.id;
                  const label = accountDisplayLabel(account, status);
                  const subtitle =
                    status?.email && status.email !== label
                      ? status.email
                      : undefined;
                  return (
                    <DropdownMenuItem
                      key={account.id}
                      disabled={switchingId === account.id}
                      data-account-option={account.id}
                      onClick={() => void handleSwitchAccount(account.id)}
                      className={`flex items-center gap-2 px-2 py-1.5 text-xs ${
                        active ? "bg-foreground/10 font-medium" : ""
                      }`}
                    >
                      <span className="flex size-3.5 shrink-0 items-center justify-center">
                        {active ? <Check className="size-3.5" /> : null}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5">
                          <span className="truncate">{label}</span>
                          {active && (
                            <span className="shrink-0 rounded bg-muted px-1 text-[10px] font-normal text-muted-foreground">
                              当前使用
                            </span>
                          )}
                          {account.paused && (
                            <span className="shrink-0 rounded bg-muted px-1 text-[10px] font-normal text-muted-foreground">
                              已暂停
                            </span>
                          )}
                        </span>
                        {subtitle && (
                          <span className="block truncate text-[10px] text-muted-foreground">
                            {subtitle}
                          </span>
                        )}
                      </span>
                      <span className="w-20 shrink-0 text-right text-[11px] tabular-nums text-muted-foreground">
                        {formatCompactAccountQuota(status, display)}
                      </span>
                    </DropdownMenuItem>
                  );
                })}
              </div>
            </DropdownMenuGroup>
          </>
        )}

        <DropdownMenuSeparator className="my-0" />
        <div className="p-1">
          {supportsMultiAccount && (
            <DropdownMenuItem
              onClick={() => {
                onAddAccount(provider.id as AddAccountProvider);
              }}
              className="flex items-center gap-1.5 px-2 py-1.5 text-xs"
            >
              <Plus className="size-3.5" />
              <span>添加账号</span>
            </DropdownMenuItem>
          )}
          <DropdownMenuItem
            onClick={() => {
              onManageAccounts(provider.id);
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
