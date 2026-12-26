import "@testing-library/jest-dom/vitest";
import { BeforeLeaveContext } from "@/components/app-shell";
import { WorkspaceQuotaStatusBar } from "@/components/status-bar/workspace-quota-status-bar";
import { ToastProvider } from "@/components/toast";
import { useProviderAccounts } from "@/hooks/use-provider-accounts";
import {
  addAccount,
  fetchProviderAccounts,
  startAddAccountSession,
  updateAccount,
} from "@/lib/provider-accounts-api";
import { resetProviderAccountsStore } from "@/lib/provider-accounts-store";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ProviderAccountsOverviewResponse } from "@zora/shared";
import { useRef } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const routerPush = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: routerPush }),
}));

vi.mock("@/lib/auth-context", () => ({
  useAuth: () => ({
    session: { access_token: "status-token" },
    user: { id: "local" },
    loading: false,
  }),
}));

vi.mock("@/lib/provider-accounts-api", () => ({
  fetchProviderAccounts: vi.fn(),
  updateAccount: vi.fn(async () => ({ ok: true })),
  accountOperation: vi.fn(async () => ({})),
  refreshUsageProvider: vi.fn(async () => ({})),
  addAccount: vi.fn(),
  startAddAccountSession: vi.fn(async () => ({
    id: "bar-staged-1",
    agentId: "codex",
    status: "pending",
    authUrl: "https://chatgpt.com/auth/from-bar",
  })),
  fetchAccountLogin: vi.fn(),
  cancelAccountLogin: vi.fn(async () => ({ ok: true })),
}));

const BASE_NOW_MS = Date.parse("2026-12-24T00:00:00.000Z");

function makeRichOverview(
  activeCodexId = "system",
): ProviderAccountsOverviewResponse {
  const in4h56mSec = Math.floor(
    (BASE_NOW_MS + (4 * 60 + 56) * 60_000 + 15_000) / 1000,
  );
  const in4dSec = Math.floor(
    (BASE_NOW_MS + 4 * 24 * 60 * 60_000 + 30 * 60_000) / 1000,
  );
  return {
    autoSwitchAccounts: true,
    providers: [
      {
        id: "codex",
        activeAccountId: activeCodexId,
        accounts: [
          {
            id: "system",
            kind: "system",
            paused: false,
            createdAt: "1970-01-01T00:00:00.000Z",
          },
          {
            id: "acc_backup",
            kind: "managed",
            label: "backup@example.test",
            paused: true,
            createdAt: "2026-12-24T00:00:00.000Z",
          },
        ],
        accountStatuses: {
          system: {
            email: "main@example.test",
            planType: "plus",
            loggedIn: true,
            usageStatus: "available",
            liveCheckedAt: "2026-12-24T00:00:00.000Z",
            rateLimits: {
              ordinaryUsageAllowed: null,
              planType: "plus",
              primary: {
                usedPercent: 0,
                windowDurationMins: 300,
                resetsAt: in4h56mSec,
              },
              secondary: {
                usedPercent: 52,
                windowDurationMins: 10080,
                resetsAt: in4dSec,
              },
              spendControlReached: null,
              rateLimitReachedType: null,
              updatedAt: "2026-12-24T00:00:00.000Z",
            },
          },
          acc_backup: {
            email: "backup@example.test",
            planType: "pro",
            loggedIn: true,
            usageStatus: "available",
            liveCheckedAt: "2026-12-24T00:00:00.000Z",
            rateLimits: {
              ordinaryUsageAllowed: null,
              planType: "pro",
              primary: {
                usedPercent: 20,
                windowDurationMins: 300,
                resetsAt: in4h56mSec,
              },
              secondary: null,
              spendControlReached: null,
              rateLimitReachedType: null,
              updatedAt: "2026-12-24T00:00:00.000Z",
            },
          },
        },
      },
      {
        id: "antigravity",
        activeAccountId: "system",
        accounts: [
          {
            id: "system",
            kind: "system",
            paused: false,
            createdAt: "1970-01-01T00:00:00.000Z",
          },
        ],
        accountStatuses: {
          system: {
            loggedIn: true,
            usageStatus: "available",
            liveCheckedAt: "2026-12-24T00:00:00.000Z",
            rateLimits: {
              ordinaryUsageAllowed: null,
              planType: null,
              primary: {
                usedPercent: 1,
                windowDurationMins: 300,
                resetsAt: null,
              },
              secondary: {
                usedPercent: 39,
                windowDurationMins: 10080,
                resetsAt: null,
              },
              buckets: [
                {
                  id: "gemini-5h",
                  group: "Gemini",
                  usedPercent: 1,
                  windowDurationMins: 300,
                  resetsAt: null,
                },
                {
                  id: "gemini-weekly",
                  group: "Gemini",
                  usedPercent: 39,
                  windowDurationMins: 10080,
                  resetsAt: null,
                },
                {
                  id: "3p-5h",
                  group: "Claude and GPT models",
                  usedPercent: 0,
                  windowDurationMins: 300,
                  resetsAt: null,
                },
                {
                  id: "3p-weekly",
                  group: "Claude and GPT models",
                  usedPercent: 0,
                  windowDurationMins: 10080,
                  resetsAt: null,
                },
              ],
              spendControlReached: null,
              rateLimitReachedType: null,
              updatedAt: "2026-12-24T00:00:00.000Z",
            },
          },
        },
      },
      {
        id: "claude",
        activeAccountId: "system",
        accounts: [
          {
            id: "system",
            kind: "system",
            paused: false,
            createdAt: "1970-01-01T00:00:00.000Z",
          },
        ],
        accountStatuses: {
          system: {
            loggedIn: true,
            usageStatus: "unavailable",
            liveCheckedAt: "2026-12-24T00:00:00.000Z",
          },
        },
      },
    ],
    usageProviders: [
      {
        providerId: "deepseek",
        displayName: "DeepSeek API",
        category: "usage-only",
        status: "available",
        balances: [{ currency: "CNY", totalBalance: 12.5 }],
        checkedAt: "2026-12-24T00:00:00.000Z",
      },
      {
        providerId: "zcode",
        displayName: "GLM",
        category: "usage-only",
        status: "not-configured",
        checkedAt: "2026-12-24T00:00:00.000Z",
      },
    ],
  };
}

function StatusBarHarness({
  beforeLeave,
}: {
  beforeLeave?: (() => Promise<void>) | undefined;
}) {
  const ref = useRef<(() => Promise<void>) | null>(beforeLeave ?? null);
  return (
    <ToastProvider>
      <BeforeLeaveContext.Provider value={ref}>
        <WorkspaceQuotaStatusBar />
      </BeforeLeaveContext.Provider>
    </ToastProvider>
  );
}

beforeEach(() => {
  resetProviderAccountsStore();
  vi.clearAllMocks();
  localStorage.clear();
  vi.stubGlobal("open", vi.fn());
});

afterEach(() => {
  cleanup();
  resetProviderAccountsStore();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("renders configured providers matching reference layout, hides unconfigured ones, and ticks countdown locally without network calls", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(BASE_NOW_MS);
  vi.mocked(fetchProviderAccounts).mockResolvedValue(makeRichOverview());

  render(<StatusBarHarness />);
  await act(async () => {
    await Promise.resolve();
  });

  const footer = screen.getByRole("contentinfo", {
    name: "提供商剩余额度状态栏",
  });
  expect(footer).toHaveClass("h-7");
  expect(footer).toHaveTextContent("剩余");

  const trigger = within(footer).getByRole("button", {
    name: "使用量 · 所有智能体",
  });
  expect(within(footer).getAllByRole("button")).toHaveLength(2);
  const codexChip = trigger.querySelector('[data-status-bar-chip="codex"]');
  expect(codexChip).toHaveTextContent("100% 4小时 56分钟");
  expect(codexChip).toHaveTextContent("48% 4天");
  expect(
    trigger.querySelector('[data-status-bar-chip="antigravity"]'),
  ).toHaveTextContent("Gemini 99% 5h · 61% 周 | Claude/GPT 100% 5h · 100% 周");
  expect(
    trigger.querySelector('[data-status-bar-chip="claude"]'),
  ).toHaveTextContent("--");
  expect(trigger).toHaveTextContent("CNY 12.50");
  expect(trigger.querySelector('[data-status-bar-chip="zcode"]')).toBeNull();

  // Advance just past the 15_001ms minute boundary -> countdown flips locally with 0 extra fetches.
  expect(fetchProviderAccounts).toHaveBeenCalledTimes(1);
  act(() => {
    vi.advanceTimersByTime(16_000);
  });
  expect(codexChip).toHaveTextContent("100% 4小时 55分钟");
  expect(fetchProviderAccounts).toHaveBeenCalledTimes(1);
});

it("renders low-contrast setup CTA when no provider is configured", async () => {
  vi.mocked(fetchProviderAccounts).mockResolvedValue({
    autoSwitchAccounts: false,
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
        ],
        accountStatuses: {
          system: {
            loggedIn: false,
            usageStatus: "unavailable",
            liveCheckedAt: "2026-12-24T00:00:00.000Z",
          },
        },
      },
    ],
    usageProviders: [
      {
        providerId: "deepseek",
        displayName: "DeepSeek API",
        category: "usage-only",
        status: "not-configured",
        checkedAt: "2026-12-24T00:00:00.000Z",
      },
    ],
  });

  const beforeLeave = vi.fn(async () => {});
  render(<StatusBarHarness beforeLeave={beforeLeave} />);
  const cta = await screen.findByRole("button", { name: "配置提供商账户 →" });
  expect(screen.queryByText("剩余")).not.toBeInTheDocument();

  fireEvent.click(cta);
  await waitFor(() => expect(beforeLeave).toHaveBeenCalledOnce());
  expect(routerPush).toHaveBeenCalledWith("/settings?tab=provider-accounts");
});

it("opens upward quick-switch popover, switches accounts syncing shared store, and launches staged add without ghost rows", async () => {
  vi.mocked(fetchProviderAccounts)
    .mockResolvedValueOnce(makeRichOverview("system"))
    .mockResolvedValueOnce(makeRichOverview("acc_backup"));

  const sibling = renderHook(() => useProviderAccounts("status-token"));
  render(<StatusBarHarness />);

  const trigger = await screen.findByRole("button", {
    name: "使用量 · 所有智能体",
  });
  const openCodex = async () => {
    if (trigger.getAttribute("aria-expanded") !== "true")
      fireEvent.click(trigger);
    fireEvent.click(await screen.findByRole("menuitem", { name: /Codex/ }));
  };
  await openCodex();

  // Switch to paused backup account -> updates shared store immediately.
  const backupItem = await screen.findByText("backup@example.test");
  expect(screen.getByText("当前使用")).toBeInTheDocument();
  expect(screen.getByText("已暂停")).toBeInTheDocument();

  fireEvent.click(backupItem);
  await waitFor(() =>
    expect(sibling.result.current.overview?.providers[0]?.activeAccountId).toBe(
      "acc_backup",
    ),
  );
  await waitFor(() =>
    expect(updateAccount).toHaveBeenCalledWith(
      "status-token",
      "codex",
      "acc_backup",
      { active: true },
    ),
  );

  // Re-open popover and click "+ 添加账号" -> starts staged add session without addAccount().
  await openCodex();
  expect(screen.queryByText("+ 添加账号")).toBeNull();
  fireEvent.click(await screen.findByRole("menuitem", { name: "添加账号" }));
  await screen.findByText("https://chatgpt.com/auth/from-bar");
  expect(startAddAccountSession).toHaveBeenCalledWith(
    "status-token",
    "codex",
    "chatgpt",
    undefined,
  );
  expect(addAccount).not.toHaveBeenCalled();

  // Close dialog, re-open popover, and click "管理提供商账户".
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  await openCodex();
  fireEvent.click(await screen.findByRole("menuitem", { name: "管理账户" }));
  expect(routerPush).toHaveBeenCalledWith(
    "/settings?tab=provider-accounts&provider=codex",
  );
});

it("opens one roster and persists independent view and percentage selections", async () => {
  vi.mocked(fetchProviderAccounts).mockResolvedValue(makeRichOverview());
  const mounted = render(<StatusBarHarness />);
  const trigger = await screen.findByRole("button", {
    name: "使用量 · 所有智能体",
  });
  fireEvent.click(trigger);
  const roster = await screen.findByRole("menu");
  const providers = [...roster.querySelectorAll("[data-quota-provider]")];
  expect(providers.map((el) => el.getAttribute("data-quota-provider"))).toEqual(
    ["codex", "antigravity", "claude", "deepseek"],
  );
  expect(providers[0]).toHaveTextContent("48%");
  expect(providers[1]).toHaveTextContent("Claude/GPT 周");
  expect(providers[2]).toHaveTextContent("用量不可用");
  expect(providers[3]).toHaveTextContent("CNY 12.50");
  const openOptions = () => {
    const options = screen.getByRole("menuitem", { name: "用量显示选项" });
    fireEvent.mouseDown(options, { button: 0 });
    fireEvent.click(options);
  };
  openOptions();
  const radio = (name: string) => screen.findByRole("menuitemradio", { name });
  expect(await radio("详细")).toHaveAttribute("aria-checked", "true");
  expect(await radio("剩余")).toHaveAttribute("aria-checked", "true");
  fireEvent.click(await radio("精简"));
  expect(await radio("精简")).toHaveAttribute("aria-checked", "true");
  expect(await radio("剩余")).toHaveAttribute("aria-checked", "true");
  expect(trigger).not.toHaveTextContent("Gemini");
  expect(providers[0]).toHaveTextContent("48%");
  expect(providers[0]).not.toHaveTextContent("后重置");
  expect(providers[1]).not.toHaveTextContent("Claude/GPT");
  expect(providers[3]).toHaveTextContent("CNY 12.50");
  expect(localStorage.getItem("zora.quota-view")).toBe("compact");

  fireEvent.click(await radio("已用"));
  expect(await radio("精简")).toHaveAttribute("aria-checked", "true");
  expect(trigger).toHaveTextContent("已用");
  expect(providers[0]).toHaveTextContent("52%");
  expect(localStorage.getItem("zora.quota-percentage-display")).toBe("used");
  expect(routerPush).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("menuitem", { name: /Codex/ }));
  const detail = await screen.findByText("main@example.test · Plus");
  const panel = detail.closest("[data-status-bar-popover]");
  expect(panel?.querySelector('[data-usage-window="周"]')).toHaveTextContent(
    "52%",
  );
  expect(
    panel?.querySelector('[data-usage-window="周"] span[style]'),
  ).toHaveStyle({ width: "52%" });
  expect(
    panel?.querySelector('[data-account-option="system"]'),
  ).toHaveTextContent("0% · 52%");
  mounted.unmount();

  render(<StatusBarHarness />);
  const restored = await screen.findByRole("button", {
    name: "使用量 · 所有智能体",
  });
  expect(restored).toHaveTextContent("已用");
  expect(restored).not.toHaveTextContent("Gemini");
  fireEvent.click(restored);
  await screen.findByRole("menuitem", { name: "Antigravity" });
  openOptions();
  expect(await radio("精简")).toHaveAttribute("aria-checked", "true");
  expect(await radio("已用")).toHaveAttribute("aria-checked", "true");
  fireEvent.click(await radio("详细"));
  expect(await radio("已用")).toHaveAttribute("aria-checked", "true");
  expect(restored).toHaveTextContent("Gemini");
  expect(restored).toHaveTextContent("已用");
});
