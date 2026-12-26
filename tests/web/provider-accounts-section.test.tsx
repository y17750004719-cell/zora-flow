import { ProviderAccountsSection } from "@/components/settings/provider-accounts/provider-accounts-section";
import {
  addAccount,
  cancelAccountLogin,
  deleteAccount,
  fetchAccountLogin,
  startAddAccountSession,
  updateAccount,
} from "@/lib/provider-accounts-api";
import {
  getProviderAccountsSnapshot,
  resetProviderAccountsStore,
  setProviderAccountsOverview,
} from "@/lib/provider-accounts-store";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ProviderAccountsOverviewResponse } from "@zora/shared";
import { afterEach, expect, it, vi } from "vitest";
const fixture = vi.hoisted(
  (): {
    overview: ProviderAccountsOverviewResponse;
    refresh: ReturnType<typeof vi.fn>;
    set: ReturnType<typeof vi.fn>;
  } => ({
    overview: {
      autoSwitchAccounts: true,
      providers: [
        {
          id: "codex",
          activeAccountId: "system",
          accounts: [
            {
              id: "system",
              kind: "system",
              paused: false,
              createdAt: "1970-01-01T00:00:00.000Z",
            },
            {
              id: "acc_b",
              kind: "managed",
              label: "备用",
              paused: true,
              createdAt: "1970-01-01T00:00:00.000Z",
            },
          ],
          accountStatuses: {
            system: {
              email: "fixture@example.test",
              loggedIn: true,
              usageStatus: "available",
              liveCheckedAt: "2026-01-01T00:00:00.000Z",
              rateLimits: {
                ordinaryUsageAllowed: null,
                planType: null,
                primary: {
                  usedPercent: 0,
                  windowDurationMins: 300,
                  resetsAt: null,
                },
                secondary: {
                  usedPercent: 52,
                  windowDurationMins: 10080,
                  resetsAt: null,
                },
                spendControlReached: null,
                rateLimitReachedType: null,
                updatedAt: "2026-01-01T00:00:00.000Z",
              },
            },
            acc_b: {
              email: "backup@example.test",
              loggedIn: true,
              usageStatus: "available",
              liveCheckedAt: "2026-01-01T00:00:00.000Z",
              rateLimits: {
                ordinaryUsageAllowed: null,
                planType: null,
                primary: {
                  usedPercent: 25,
                  windowDurationMins: 300,
                  resetsAt: null,
                },
                secondary: null,
                spendControlReached: null,
                rateLimitReachedType: null,
                updatedAt: "2026-01-01T00:00:00.000Z",
              },
            },
          },
        },
      ],
      usageProviders: [],
    },
    refresh: vi.fn(),
    set: vi.fn(),
  }),
);
vi.mock("@/hooks/use-provider-accounts", async () => {
  const React = await import("react");
  return {
    useProviderAccounts: (token: string) => {
      const [overview, setLocal] = React.useState(fixture.overview);
      const setOverview = React.useCallback(
        (
          next:
            | ProviderAccountsOverviewResponse
            | undefined
            | ((
                prev: ProviderAccountsOverviewResponse | undefined,
              ) => ProviderAccountsOverviewResponse | undefined),
        ) => {
          fixture.set(next);
          setLocal((prev) => {
            const resolved = typeof next === "function" ? next(prev) : next;
            if (resolved) setProviderAccountsOverview(token, resolved);
            return resolved ?? prev;
          });
        },
        [token],
      );
      return {
        overview,
        setOverview,
        refresh: fixture.refresh,
        error: "",
      };
    },
  };
});
vi.mock("@/lib/provider-accounts-api", () => ({
  updateAccount: vi.fn(async () => ({})),
  reorderAccounts: vi.fn(),
  addAccount: vi.fn(),
  accountOperation: vi.fn(),
  deleteAccount: vi.fn(async () => ({ ok: true })),
  setAutoSwitchAccounts: vi.fn(),
  cancelAccountLogin: vi.fn(async () => ({ ok: true })),
  fetchAccountLogin: vi.fn(),
  startAccountLogin: vi.fn(),
  startAddAccountSession: vi.fn(),
}));
afterEach(() => {
  cleanup();
  resetProviderAccountsStore();
  vi.useRealTimers();
  vi.clearAllMocks();
});
it("shows remaining usage and allows manually switching to a paused account", async () => {
  render(<ProviderAccountsSection token="fixture" />);
  const full = screen.getByText("剩余 100%");
  const weekly = screen.getByText("剩余 48%");
  const secondary = screen.getByText("剩余 75%");
  for (const label of [full, weekly, secondary]) {
    expect(label.className).toContain("whitespace-nowrap");
    expect(label.className).toContain("w-20");
    expect(label.className).toContain("shrink-0");
    expect(label.className).not.toContain("w-14");
  }
  expect(screen.getByText("已暂停")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "切换" }));
  await waitFor(() =>
    expect(updateAccount).toHaveBeenCalledWith("fixture", "codex", "acc_b", {
      active: true,
    }),
  );
});
it("hides deletion of the system account", () => {
  render(<ProviderAccountsSection token="fixture" />);
  fireEvent.click(screen.getByRole("button", { name: "system 更多操作" }));
  expect(screen.queryByRole("button", { name: "删除" })).toBeNull();
});
it("refreshes the overview once per click", async () => {
  fixture.refresh.mockResolvedValue(undefined);
  render(<ProviderAccountsSection token="fixture" />);
  fireEvent.click(screen.getByRole("button", { name: "刷新全部用量" }));
  await waitFor(() => expect(fixture.refresh).toHaveBeenCalledTimes(1));
});

it("starts inline staged sign-in on + without creating a ghost row and collapses on cancel", async () => {
  vi.stubGlobal("open", vi.fn());
  vi.mocked(startAddAccountSession).mockResolvedValue({
    id: "staged-settings-1",
    agentId: "codex",
    status: "pending",
    authUrl: "https://chatgpt.com/auth/settings-1",
  });
  render(<ProviderAccountsSection token="fixture" />);
  fireEvent.click(screen.getByRole("button", { name: "添加 Codex 账户" }));

  await screen.findByText("https://chatgpt.com/auth/settings-1");
  expect(addAccount).not.toHaveBeenCalled();
  expect(startAddAccountSession).toHaveBeenCalledWith(
    "fixture",
    "codex",
    "chatgpt",
    undefined,
  );

  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  await waitFor(() =>
    expect(cancelAccountLogin).toHaveBeenCalledWith(
      "fixture",
      "staged-settings-1",
    ),
  );
  expect(screen.queryByText("https://chatgpt.com/auth/settings-1")).toBeNull();
  vi.unstubAllGlobals();
});

it("shows deduplication notice when staged login refreshes an existing email and masks legacy unlabeled accounts", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("open", vi.fn());
  const codex = fixture.overview.providers[0];
  if (!codex) throw new Error("Missing codex fixture");
  const originalAccounts = codex.accounts;
  codex.accounts = [
    ...originalAccounts,
    {
      id: "acc_legacy_orphan",
      kind: "managed",
      paused: false,
      createdAt: "1970-01-01T00:00:00.000Z",
    },
  ];
  vi.mocked(startAddAccountSession).mockResolvedValue({
    id: "staged-dedup",
    agentId: "codex",
    status: "pending",
    authUrl: "https://chatgpt.com/auth/dedup",
  });
  vi.mocked(fetchAccountLogin).mockResolvedValue({
    id: "staged-dedup",
    agentId: "codex",
    accountId: "acc_b",
    status: "completed",
    committedAccountId: "acc_b",
    committedLabel: "backup@example.test",
    deduplicated: true,
  });

  try {
    render(<ProviderAccountsSection token="fixture" />);
    expect(screen.getByText("托管账户（未登录）")).toBeTruthy();
    expect(screen.queryByText("acc_legacy_orphan")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "添加 Codex 账户" }));
    await act(async () => {
      await Promise.resolve();
    });
    await act(async () => {
      vi.advanceTimersByTime(1600);
      await Promise.resolve();
    });
    expect(screen.getByText("已刷新该账号登录凭据")).toBeTruthy();
    expect(fixture.refresh).toHaveBeenCalledWith(false, false);
  } finally {
    codex.accounts = originalAccounts;
    vi.unstubAllGlobals();
  }
});

it("immediately removes a deleted managed account without refresh=1 and syncs shared store", async () => {
  fixture.refresh.mockResolvedValue(undefined);
  const codex = fixture.overview.providers[0];
  if (!codex) throw new Error("Missing codex fixture");
  const originalActive = codex.activeAccountId;
  codex.activeAccountId = "acc_b";
  try {
    render(<ProviderAccountsSection token="fixture" />);
    expect(screen.getByText("备用")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "备用 更多操作" }));
    fireEvent.click(screen.getByRole("button", { name: "删除" }));
    // Click confirm button inside delete popover.
    const confirmButtons = screen.getAllByRole("button", { name: "删除" });
    const confirmButton = confirmButtons.at(-1);
    if (!confirmButton) throw new Error("Missing delete confirmation button");
    fireEvent.click(confirmButton);

    // Immediately removed from DOM without waiting for a page refresh or refresh=1!
    expect(screen.queryByText("备用")).toBeNull();
    await waitFor(() =>
      expect(deleteAccount).toHaveBeenCalledWith("fixture", "codex", "acc_b"),
    );
    // Must NEVER trigger slow refresh(true) on account delete; only lightweight refresh(false, false).
    expect(fixture.refresh).not.toHaveBeenCalledWith(true);
    expect(fixture.refresh).toHaveBeenCalledWith(false, false);

    // Shared status-bar store is synchronously updated and activeAccountId falls back to system.
    const shared = getProviderAccountsSnapshot("fixture").overview;
    expect(shared?.providers[0]?.accounts.map((a) => a.id)).toEqual(["system"]);
    expect(shared?.providers[0]?.activeAccountId).toBe("system");
    expect(shared?.providers[0]?.accountStatuses?.acc_b).toBeUndefined();
  } finally {
    codex.activeAccountId = originalActive;
  }
});

it("disables an open delete confirmation while another operation is pending", async () => {
  let resolveRefresh!: () => void;
  fixture.refresh.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        resolveRefresh = resolve;
      }),
  );
  render(<ProviderAccountsSection token="fixture" />);
  fireEvent.click(screen.getByRole("button", { name: "备用 更多操作" }));
  fireEvent.click(screen.getByRole("button", { name: "删除" }));
  const confirm = screen.getAllByRole("button", { name: "删除" }).at(-1);
  if (!confirm) throw new Error("Missing delete confirmation");
  fireEvent.click(screen.getByRole("button", { name: "刷新全部用量" }));
  expect((confirm as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(confirm);
  expect(deleteAccount).not.toHaveBeenCalled();
  await act(async () => resolveRefresh());
  expect((confirm as HTMLButtonElement).disabled).toBe(false);
});
