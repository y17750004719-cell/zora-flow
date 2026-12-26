// Adapted from stablyai/orca (src/renderer/src/components/status-bar/StatusBarSurface.tsx @ 77cb0af3), MIT License, Copyright (c) 2026 Lovecast Inc.
// Adapted from stablyai/orca (status-bar/StatusBarUsageArea.tsx, usage/StatusBarUsageMenuPanel.tsx and UsageOptionsMenu.tsx @ 77cb0af3), MIT License, Copyright (c) 2026 Lovecast Inc.
"use client";

import { BeforeLeaveContext } from "@/components/app-shell";
import type { AddAccountProvider } from "@/components/settings/provider-accounts/account-sign-in-row";
import { AgentLoginDialog } from "@/components/settings/provider-accounts/agent-login-dialog";
import { useToast } from "@/components/toast";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useProviderAccounts } from "@/hooks/use-provider-accounts";
import { useAuth } from "@/lib/auth-context";
import type { AgentLoginSession } from "@zora/shared";
import { ChevronRight, RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useContext, useEffect, useMemo, useState } from "react";
import { ProviderQuickSwitchPopover } from "./provider-quick-switch-popover";
import type { QuotaDisplay, QuotaView } from "./quota-display";
import { QuotaOptionsMenu } from "./quota-options-menu";
import {
  StatusBarAccountProviderChip,
  StatusBarUsageProviderChip,
  getActiveAccountStatus,
  isAccountProviderVisible,
  isUsageProviderVisible,
} from "./status-bar-provider-chip";
import { UsageProviderQuickPopover } from "./usage-provider-quick-popover";
import { useResetCountdownClock } from "./use-reset-countdown-clock";

const VIEW_KEY = "zora.quota-view";
const DISPLAY_KEY = "zora.quota-percentage-display";
const PROVIDER_ORDER = ["codex", "antigravity", "claude"];

function WorkspaceQuotaStatusBarInner({ token }: { token: string }) {
  const { overview, refresh } = useProviderAccounts(token);
  const [refreshing, setRefreshing] = useState(false);
  const [display, setDisplay] = useState<QuotaDisplay>("remaining");
  const [view, setView] = useState<QuotaView>("detailed");
  useEffect(() => {
    if (localStorage.getItem(VIEW_KEY) === "compact") setView("compact");
    if (localStorage.getItem(DISPLAY_KEY) === "used") setDisplay("used");
  }, []);
  const [addingProvider, setAddingProvider] =
    useState<AddAccountProvider | null>(null);
  const beforeLeaveRef = useContext(BeforeLeaveContext);
  const router = useRouter();
  const { error: toastError, success: toastSuccess } = useToast();

  const navigateWithGuard = useCallback(
    (href: string) => {
      if (!beforeLeaveRef?.current) {
        router.push(href);
        return;
      }
      void beforeLeaveRef
        .current()
        .then(() => router.push(href))
        .catch((cause: unknown) =>
          toastError(
            cause instanceof Error ? cause.message : "操作失败，请重试。",
          ),
        );
    },
    [beforeLeaveRef, router, toastError],
  );

  const visibleAccountProviders = useMemo(
    () =>
      (overview?.providers ?? [])
        .filter(isAccountProviderVisible)
        .sort(
          (a, b) => PROVIDER_ORDER.indexOf(a.id) - PROVIDER_ORDER.indexOf(b.id),
        ),
    [overview?.providers],
  );
  const visibleUsageProviders = useMemo(
    () => (overview?.usageProviders ?? []).filter(isUsageProviderVisible),
    [overview?.usageProviders],
  );

  const resetTimes = useMemo(() => {
    const times: Array<number | null | undefined> = [];
    for (const provider of visibleAccountProviders) {
      const limits = getActiveAccountStatus(provider)?.rateLimits;
      if (!limits) continue;
      times.push(limits.primary?.resetsAt, limits.secondary?.resetsAt);
      for (const bucket of limits.buckets ?? []) {
        times.push(bucket.resetsAt);
      }
    }
    return times;
  }, [visibleAccountProviders]);

  const nowMs = useResetCountdownClock(
    resetTimes,
    visibleAccountProviders.length > 0,
  );

  const handleRefreshAll = useCallback(async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await refresh(true);
    } finally {
      setRefreshing(false);
    }
  }, [refresh, refreshing]);

  const handleManageAccounts = useCallback(
    (providerId: string) => {
      navigateWithGuard(
        `/settings?tab=provider-accounts&provider=${encodeURIComponent(providerId)}`,
      );
    },
    [navigateWithGuard],
  );

  const handleAddComplete = useCallback(
    (session?: AgentLoginSession) => {
      if (session?.deduplicated) {
        toastSuccess("已刷新该账号登录凭据");
      } else if (session?.committedLabel) {
        toastSuccess(`已添加账户：${session.committedLabel}`);
      }
      void refresh(false, false);
    },
    [refresh, toastSuccess],
  );

  const hasVisibleProviders =
    visibleAccountProviders.length > 0 || visibleUsageProviders.length > 0;

  return (
    <>
      <footer
        aria-label="提供商剩余额度状态栏"
        data-workspace-quota-status-bar=""
        className="z-30 flex h-7 shrink-0 items-center justify-between gap-2 border-t border-border/70 bg-sidebar/95 px-3 text-[11px] text-muted-foreground select-none backdrop-blur-sm"
      >
        <div className="flex min-w-0 flex-1 items-center">
          {hasVisibleProviders ? (
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger
                aria-label="使用量 · 所有智能体"
                data-quota-overview-trigger=""
                className="flex h-6 min-w-0 items-center gap-2 overflow-x-auto rounded px-1 no-scrollbar hover:bg-muted/70 focus-visible:ring-1 focus-visible:ring-foreground/45 data-[popup-open]:bg-muted"
              >
                <span className="shrink-0">
                  {display === "remaining" ? "剩余" : "已用"}
                </span>
                {visibleAccountProviders.map((provider) => (
                  <span
                    key={provider.id}
                    data-status-bar-chip={provider.id}
                    className="shrink-0 px-1"
                  >
                    <StatusBarAccountProviderChip
                      provider={provider}
                      nowMs={nowMs}
                      display={display}
                      view={view}
                    />
                  </span>
                ))}
                {visibleUsageProviders.map((item) => (
                  <span
                    key={item.providerId}
                    data-status-bar-chip={item.providerId}
                    className="shrink-0 px-1"
                  >
                    <StatusBarUsageProviderChip
                      item={item}
                      display={display}
                      view={view}
                    />
                  </span>
                ))}
              </DropdownMenuTrigger>
              <DropdownMenuContent
                side="top"
                align="start"
                sideOffset={6}
                data-quota-overview=""
                className="w-[440px] max-w-[calc(100vw-1rem)] rounded-xl border border-border/70 p-0 shadow-lg"
              >
                <div className="flex items-center justify-between gap-2 border-b border-border/70 px-3.5 py-2.5">
                  <div className="text-[13px]">
                    <strong>使用量</strong>
                    <span className="text-[11px] text-muted-foreground">
                      {" "}
                      · 所有智能体
                    </span>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      aria-label="刷新所有智能体用量"
                      disabled={refreshing}
                      onClick={() => void handleRefreshAll()}
                      className="grid size-6 place-items-center rounded text-muted-foreground hover:bg-muted focus-visible:outline-foreground/45"
                    >
                      <RefreshCw
                        className={`size-3.5 ${refreshing ? "animate-spin" : ""}`}
                      />
                    </button>
                    <QuotaOptionsMenu
                      view={view}
                      display={display}
                      onViewChange={(next) => {
                        setView(next);
                        localStorage.setItem(VIEW_KEY, next);
                      }}
                      onDisplayChange={(next) => {
                        setDisplay(next);
                        localStorage.setItem(DISPLAY_KEY, next);
                      }}
                    />
                  </div>
                </div>
                <div className="px-1.5 py-0.5">
                  {visibleAccountProviders.map((provider) => (
                    <ProviderQuickSwitchPopover
                      key={provider.id}
                      token={token}
                      provider={provider}
                      nowMs={nowMs}
                      display={display}
                      view={view}
                      onAddAccount={setAddingProvider}
                      onManageAccounts={handleManageAccounts}
                    />
                  ))}
                  {visibleUsageProviders.map((item) => (
                    <UsageProviderQuickPopover
                      key={item.providerId}
                      token={token}
                      item={item}
                      nowMs={nowMs}
                      display={display}
                      view={view}
                      onManageAccounts={handleManageAccounts}
                    />
                  ))}
                </div>
                <DropdownMenuSeparator className="m-0" />
                <DropdownMenuItem
                  className="m-1.5 justify-between px-2.5 py-2"
                  onClick={() =>
                    navigateWithGuard("/settings?tab=provider-accounts")
                  }
                >
                  管理账户...
                  <ChevronRight className="size-3.5 text-muted-foreground" />
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : overview ? (
            <button
              type="button"
              onClick={() =>
                navigateWithGuard("/settings?tab=provider-accounts")
              }
              className="inline-flex h-6 items-center gap-1 rounded px-1.5 text-[11px] text-muted-foreground/80 transition-colors hover:bg-muted/70 hover:text-foreground"
            >
              配置提供商账户 →
            </button>
          ) : null}
        </div>
        {hasVisibleProviders && (
          <button
            type="button"
            aria-label="刷新全部剩余额度"
            title="刷新全部剩余额度"
            disabled={refreshing}
            onClick={() => void handleRefreshAll()}
            className="grid size-5 shrink-0 place-items-center rounded text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground disabled:opacity-40"
          >
            <RefreshCw
              className={`size-3 ${refreshing ? "animate-spin" : ""}`}
            />
          </button>
        )}
      </footer>
      {addingProvider && (
        <AgentLoginDialog
          token={token}
          provider={addingProvider}
          onComplete={handleAddComplete}
          onClose={() => setAddingProvider(null)}
        />
      )}
    </>
  );
}

export function WorkspaceQuotaStatusBar() {
  const { session } = useAuth();
  const token = session?.access_token;
  if (!token) return null;
  return <WorkspaceQuotaStatusBarInner token={token} />;
}
