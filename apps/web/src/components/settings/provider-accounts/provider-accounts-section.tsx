// Adapted from stablyai/orca (src/renderer/src/components/settings/accounts/account-directory.tsx @ d79403de), MIT License, Copyright (c) 2026 Lovecast Inc.
"use client";
import { Switch } from "@/components/ui/switch";
import { useProviderAccounts } from "@/hooks/use-provider-accounts";
import {
  accountOperation,
  deleteAccount,
  reorderAccounts,
  setAutoSwitchAccounts,
  updateAccount,
} from "@/lib/provider-accounts-api";
import type {
  AgentAccountMeta,
  AgentLoginSession,
  ProviderAccountsOverviewResponse,
} from "@zora/shared";
import {
  ChevronDown,
  ChevronRight,
  ChevronUp,
  MoreHorizontal,
  Plus,
  RefreshCw,
  UsersRound,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import {
  AccountSignInRow,
  type AddAccountProvider,
} from "./account-sign-in-row";
import { AccountUsageBars } from "./account-usage-bars";
import { AcpLoginDialog } from "./acp-login-dialog";
import { AgentLoginDialog } from "./agent-login-dialog";
import { ProviderIcon } from "./provider-icon";
import { SortableAccountRows } from "./sortable-account-rows";
import { UsageOnlyProviderRow } from "./usage-only-provider-row";

type Provider = ProviderAccountsOverviewResponse["providers"][number];
const labels: Record<string, string> = {
  codex: "Codex",
  claude: "Claude",
  antigravity: "Antigravity",
};
export function ProviderAccountsSection({
  token,
  focusProvider,
}: { token: string; focusProvider?: string | undefined }) {
  const { overview, setOverview, error, refresh } = useProviderAccounts(token);
  const [query, setQuery] = useState("");
  const [opened, setOpened] = useState(focusProvider ?? "codex");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [notice, setNotice] = useState("");
  const [addingProvider, setAddingProvider] =
    useState<AddAccountProvider | null>(null);
  const [login, setLogin] = useState<{ provider: string; account: string }>();
  const [more, setMore] = useState(false);
  const [acpLogin, setAcpLogin] = useState<string>();

  useEffect(() => {
    if (focusProvider) setOpened(focusProvider);
  }, [focusProvider]);

  const onComplete = useCallback(() => {
    void refresh(false, false);
  }, [refresh]);

  const handleStagedAddCompleted = useCallback(
    (session: AgentLoginSession) => {
      setAddingProvider(null);
      setMessage("");
      setNotice(
        session.deduplicated
          ? "已刷新该账号登录凭据"
          : session.committedLabel
            ? `已添加账户：${session.committedLabel}`
            : "已添加账户",
      );
      void refresh(false, false);
    },
    [refresh],
  );

  if (!overview)
    return <p role={error ? "alert" : "status"}>{error || "正在加载账户…"}</p>;

  const refreshAllUsage = async () => {
    setBusy(true);
    setMessage("");
    try {
      await refresh(true);
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : "刷新失败。");
    } finally {
      setBusy(false);
    }
  };

  const operate = async (
    action: () => Promise<unknown>,
    optimistic?: (
      current: ProviderAccountsOverviewResponse,
    ) => ProviderAccountsOverviewResponse,
  ) => {
    const previous = overview;
    setBusy(true);
    setMessage("");
    if (optimistic) {
      setOverview(optimistic(previous));
    }
    try {
      await action();
      await refresh(false, false);
    } catch (cause) {
      if (optimistic) setOverview(previous);
      setMessage(cause instanceof Error ? cause.message : "账户操作失败。");
      await refresh(false, false);
    } finally {
      setBusy(false);
    }
  };
  const changeOrder = (provider: Provider, ids: string[]) => {
    const previous = overview;
    const byId = new Map(
      provider.accounts.map((account) => [account.id, account]),
    );
    const ordered = ids
      .map((id) => byId.get(id))
      .filter((account): account is AgentAccountMeta => Boolean(account));
    setOverview({
      ...overview,
      providers: overview.providers.map((item) =>
        item.id === provider.id ? { ...item, accounts: ordered } : item,
      ),
    });
    setBusy(true);
    void reorderAccounts(token, provider.id, ids)
      .catch((cause) => {
        setOverview(previous);
        setMessage(cause instanceof Error ? cause.message : "排序失败。");
      })
      .finally(() => setBusy(false));
  };
  const needle = query.trim().toLowerCase();
  const providers = overview.providers.filter((provider) =>
    `${provider.id} ${labels[provider.id] ?? ""} ${provider.accounts.map((account) => `${account.label ?? ""} ${provider.accountStatuses?.[account.id]?.email ?? ""}`).join(" ")}`
      .toLowerCase()
      .includes(needle),
  );
  return (
    <div className="space-y-4 text-sm">
      <div className="flex items-center justify-between rounded-xl border bg-card p-5">
        <div>
          <h2 className="font-semibold">自动切换账户</h2>
          <p className="mt-1 text-muted-foreground">
            拖动以设置优先级。仍可手动切换到已暂停的账户。
          </p>
        </div>
        <Switch
          aria-label="自动切换账户"
          checked={overview.autoSwitchAccounts}
          disabled={busy}
          className="rounded-md border p-2 hover:bg-muted"
          onCheckedChange={(enabled) => {
            const old = overview;
            setOverview({ ...overview, autoSwitchAccounts: enabled });
            setBusy(true);
            void setAutoSwitchAccounts(token, enabled)
              .catch((cause) => {
                setOverview(old);
                setMessage(
                  cause instanceof Error ? cause.message : "保存失败。",
                );
              })
              .finally(() => setBusy(false));
          }}
        />
      </div>
      <div className="flex gap-2">
        <input
          aria-label="搜索所有提供商和账户"
          placeholder="搜索所有提供商和账户"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          className="h-10 min-w-0 flex-1 rounded-lg border bg-card px-3"
        />
        <button
          type="button"
          aria-label="刷新全部用量"
          disabled={busy}
          className="grid size-10 place-items-center rounded-lg border bg-card hover:bg-muted disabled:opacity-50"
          onClick={() => void refreshAllUsage()}
        >
          <RefreshCw className="size-4" />
        </button>
      </div>
      {notice && (
        <output className="block rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-foreground">
          {notice}
        </output>
      )}
      <div className="overflow-hidden rounded-xl border bg-card">
        {providers.map((provider) => (
          <div
            key={provider.id}
            data-provider-section={provider.id}
            className="border-b last:border-0"
          >
            <div className="flex min-h-16 items-center gap-3 px-4">
              <button
                type="button"
                className="flex flex-1 items-center gap-2 text-left font-semibold"
                onClick={() =>
                  setOpened(opened === provider.id ? "" : provider.id)
                }
                aria-expanded={opened === provider.id}
              >
                <ProviderIcon id={provider.id} />
                {labels[provider.id] ?? provider.id}
                <span className="flex items-center gap-1 text-xs font-normal text-muted-foreground">
                  <UsersRound className="size-4" /> {provider.accounts.length}
                </span>
              </button>
              <button
                type="button"
                aria-label={`添加 ${labels[provider.id] ?? provider.id} 账户`}
                disabled={busy}
                className="rounded-md border p-1.5 hover:bg-muted"
                onClick={() => {
                  setMessage("");
                  setNotice("");
                  if (provider.id === "codex" || provider.id === "claude") {
                    setOpened(provider.id);
                    setAddingProvider(provider.id);
                  } else {
                    setAcpLogin(
                      provider.id === "antigravity"
                        ? "antigravity-acp"
                        : provider.id,
                    );
                  }
                }}
              >
                <Plus className="size-4" />
              </button>
              <button
                type="button"
                aria-label={`${opened === provider.id ? "收起" : "展开"} ${provider.id}`}
                onClick={() =>
                  setOpened(opened === provider.id ? "" : provider.id)
                }
              >
                {opened === provider.id ? (
                  <ChevronDown className="size-4" />
                ) : (
                  <ChevronRight className="size-4" />
                )}
              </button>
            </div>
            {opened === provider.id && (
              <div className="px-4 pb-3">
                {addingProvider === provider.id && (
                  <AccountSignInRow
                    token={token}
                    provider={addingProvider}
                    onCompleted={handleStagedAddCompleted}
                    onCancel={() => setAddingProvider(null)}
                    onError={(err) => setMessage(err)}
                  />
                )}
                <SortableAccountRows
                  accounts={provider.accounts}
                  saving={busy}
                  onMove={(ids) => changeOrder(provider, ids)}
                  render={(account, handle, up, down) => (
                    <AccountRow
                      account={account}
                      provider={provider}
                      handle={handle}
                      busy={busy}
                      up={up}
                      down={down}
                      onOperate={operate}
                      token={token}
                      onLogin={() =>
                        setLogin({ provider: provider.id, account: account.id })
                      }
                    />
                  )}
                />
              </div>
            )}
          </div>
        ))}
        {overview.usageProviders
          .filter(
            (item) =>
              item.category === "usage-only" &&
              `${item.displayName} ${item.providerId}`
                .toLowerCase()
                .includes(needle),
          )
          .map((item) => (
            <UsageOnlyProviderRow
              key={item.providerId}
              item={item}
              token={token}
              onRefresh={() => void refresh(false, false)}
            />
          ))}
        <button
          type="button"
          className="flex w-full items-center justify-between px-5 py-4 text-left text-muted-foreground hover:bg-muted"
          aria-expanded={more}
          onClick={() => setMore(!more)}
        >
          更多提供商
          {more ? (
            <ChevronUp className="size-4" />
          ) : (
            <ChevronDown className="size-4" />
          )}
        </button>
        {more &&
          overview.usageProviders
            .filter((item) => item.category === "more")
            .map((item) => (
              <UsageOnlyProviderRow
                key={item.providerId}
                item={item}
                token={token}
                onRefresh={() => void refresh(false, false)}
              />
            ))}
      </div>
      {(error || message) && (
        <p role="alert" className="text-destructive">
          {message || error}
        </p>
      )}
      {acpLogin && (
        <AcpLoginDialog
          token={token}
          provider={acpLogin}
          onComplete={onComplete}
          onClose={() => setAcpLogin(undefined)}
        />
      )}
      {login && (
        <AgentLoginDialog
          token={token}
          provider={login.provider}
          account={login.account}
          onComplete={onComplete}
          onClose={() => setLogin(undefined)}
        />
      )}
    </div>
  );
}
function AccountRow({
  account,
  provider,
  handle,
  busy,
  up,
  down,
  onOperate,
  token,
  onLogin,
}: {
  account: AgentAccountMeta;
  provider: Provider;
  handle: React.ReactNode;
  busy: boolean;
  up?: (() => void) | undefined;
  down?: (() => void) | undefined;
  onOperate: (
    action: () => Promise<unknown>,
    optimistic?: (
      current: ProviderAccountsOverviewResponse,
    ) => ProviderAccountsOverviewResponse,
  ) => Promise<void>;
  token: string;
  onLogin: () => void;
}) {
  const [menu, setMenu] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [label, setLabel] = useState(account.label ?? "");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const status = provider.accountStatuses?.[account.id];
  const active = provider.activeAccountId === account.id;
  const displayName =
    account.kind === "system"
      ? "系统默认"
      : (account.label ?? status?.email ?? "托管账户（未登录）");
  return (
    <div className="relative flex items-center gap-3 border-t py-3">
      {handle}
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="truncate font-medium">{displayName}</span>
          {active && (
            <span className="rounded bg-muted px-1.5 text-xs">当前使用</span>
          )}
          {account.paused && (
            <span className="rounded bg-muted px-1.5 text-xs">已暂停</span>
          )}
        </div>
        <p className="truncate text-xs text-muted-foreground">
          {status?.email ??
            (status?.loggedIn ? (status.planType ?? "已登录") : "未登录")}
        </p>
        {renaming && (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              const nextLabel = label.trim();
              if (!nextLabel) return;
              void onOperate(
                () =>
                  updateAccount(token, provider.id, account.id, {
                    label: nextLabel,
                  }),
                (current) => ({
                  ...current,
                  providers: current.providers.map((item) =>
                    item.id !== provider.id
                      ? item
                      : {
                          ...item,
                          accounts: item.accounts.map((entry) =>
                            entry.id === account.id
                              ? { ...entry, label: nextLabel }
                              : entry,
                          ),
                        },
                  ),
                }),
              );
              setRenaming(false);
            }}
          >
            <input
              aria-label="账户名称"
              value={label}
              onChange={(event) => setLabel(event.target.value)}
              className="rounded border bg-background px-2"
            />
            <button type="submit">保存</button>
          </form>
        )}
      </div>
      <AccountUsageBars limits={status?.rateLimits} />
      <div className="flex w-14 shrink-0 justify-end">
        {!active && (
          <button
            type="button"
            disabled={busy}
            className="whitespace-nowrap rounded border px-3 py-1"
            onClick={() =>
              void onOperate(
                () =>
                  updateAccount(token, provider.id, account.id, {
                    active: true,
                  }),
                (current) => ({
                  ...current,
                  providers: current.providers.map((item) =>
                    item.id === provider.id
                      ? { ...item, activeAccountId: account.id }
                      : item,
                  ),
                }),
              )
            }
          >
            切换
          </button>
        )}
      </div>
      <div className="relative shrink-0">
        <button
          type="button"
          aria-label={`${account.label ?? account.id} 更多操作`}
          onClick={() => setMenu(!menu)}
        >
          <MoreHorizontal className="size-5" />
        </button>
        {menu && (
          <div className="absolute right-0 z-20 w-40 rounded-md border bg-popover p-1 shadow-lg">
            {[
              [
                "刷新用量",
                () =>
                  void onOperate(() =>
                    accountOperation(
                      token,
                      provider.id,
                      account.id,
                      "refresh-usage",
                    ),
                  ),
              ],
              [
                account.paused ? "恢复自动切换" : "暂停自动切换",
                () =>
                  void onOperate(
                    () =>
                      updateAccount(token, provider.id, account.id, {
                        paused: !account.paused,
                      }),
                    (current) => ({
                      ...current,
                      providers: current.providers.map((item) =>
                        item.id !== provider.id
                          ? item
                          : {
                              ...item,
                              accounts: item.accounts.map((entry) =>
                                entry.id === account.id
                                  ? { ...entry, paused: !account.paused }
                                  : entry,
                              ),
                            },
                      ),
                    }),
                  ),
              ],
              ["上移", up],
              ["下移", down],
              ["重命名", () => setRenaming(true)],
              ...(account.kind === "managed"
                ? [
                    ["重新登录", onLogin],
                    [
                      "登出",
                      () =>
                        void onOperate(
                          () =>
                            accountOperation(
                              token,
                              provider.id,
                              account.id,
                              "logout",
                            ),
                          (current) => ({
                            ...current,
                            providers: current.providers.map((item) =>
                              item.id !== provider.id
                                ? item
                                : {
                                    ...item,
                                    accountStatuses: {
                                      ...item.accountStatuses,
                                      [account.id]: {
                                        loggedIn: false,
                                        usageStatus: "unavailable",
                                        liveCheckedAt: new Date().toISOString(),
                                      },
                                    },
                                  },
                            ),
                          }),
                        ),
                    ],
                    ["删除", () => setConfirmDelete(true)],
                  ]
                : []),
            ].map(([name, action]) => (
              <button
                key={String(name)}
                type="button"
                disabled={!action || busy}
                className="block w-full rounded px-2 py-1.5 text-left hover:bg-muted disabled:opacity-40"
                onClick={() => {
                  if (typeof action === "function") action();
                  setMenu(false);
                }}
              >
                {String(name)}
              </button>
            ))}
          </div>
        )}
      </div>
      {confirmDelete && (
        <div className="absolute right-0 top-full z-20 rounded-md border bg-popover p-3 shadow-lg">
          <p>删除此托管账户？</p>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setConfirmDelete(false);
              void onOperate(
                () => deleteAccount(token, provider.id, account.id),
                (current) => ({
                  ...current,
                  providers: current.providers.map((item) => {
                    if (item.id !== provider.id) return item;
                    const nextStatuses = { ...item.accountStatuses };
                    delete nextStatuses[account.id];
                    return {
                      ...item,
                      activeAccountId:
                        item.activeAccountId === account.id
                          ? "system"
                          : item.activeAccountId,
                      accounts: item.accounts.filter(
                        (entry) => entry.id !== account.id,
                      ),
                      accountStatuses: nextStatuses,
                    };
                  }),
                }),
              );
            }}
          >
            删除
          </button>
          <button
            type="button"
            className="ml-3"
            onClick={() => setConfirmDelete(false)}
          >
            取消
          </button>
        </div>
      )}
    </div>
  );
}
