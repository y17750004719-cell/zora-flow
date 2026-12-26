import { useAgentRunners } from "@/hooks/use-agent-runners";
import { useProviderAccounts } from "@/hooks/use-provider-accounts";
import { fetchAgentRunners, probeAgentRunner } from "@/lib/agent-runners-api";
import {
  notifyModelDirectoryChanged,
  subscribeModelDirectoryChanges,
} from "@/lib/model-directory-sync";
import { fetchProviderAccounts } from "@/lib/provider-accounts-api";
import {
  loadProviderAccounts,
  refreshProviderAccounts,
  resetProviderAccountsStore,
  setProviderAccountsOverview,
} from "@/lib/provider-accounts-store";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ProviderAccountsOverviewResponse } from "@zora/shared";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@/lib/provider-accounts-api", () => ({
  fetchProviderAccounts: vi.fn(),
}));
vi.mock("@/lib/agent-center-api", () => ({
  fetchAgentCenter: vi.fn(async () => ({ agents: [], catalog: [] })),
  fetchAcpModels: vi.fn(async () => ({ models: [] })),
}));
vi.mock("@/lib/agent-runners-api", () => ({
  fetchAgentRunners: vi.fn(async () => ({
    defaultEngine: "codex",
    defaultReasoningEffort: "default",
    runners: [
      {
        id: "codex",
        displayName: "Codex",
        description: "",
        enabled: true,
        config: {
          enabled: true,
          permissionMode: "safe",
          defaultReasoningEffort: "default",
        },
        probe: {
          installed: true,
          authenticated: true,
          models: [],
          probedAt: "2026-12-24T00:00:00.000Z",
        },
      },
    ],
  })),
  probeAgentRunner: vi.fn(),
}));

function makeOverview(
  activeAccountId: string,
): ProviderAccountsOverviewResponse {
  return {
    autoSwitchAccounts: true,
    providers: [
      {
        id: "codex",
        activeAccountId,
        accounts: [
          {
            id: "system",
            kind: "system",
            paused: false,
            createdAt: "1970-01-01T00:00:00.000Z",
          },
          {
            id: "acc_work",
            kind: "managed",
            label: "work@example.test",
            paused: false,
            createdAt: "2026-12-24T00:00:00.000Z",
          },
        ],
        accountStatuses: {
          system: {
            email: "personal@example.test",
            loggedIn: true,
            usageStatus: "available",
            liveCheckedAt: "2026-12-24T00:00:00.000Z",
          },
          acc_work: {
            email: "work@example.test",
            loggedIn: true,
            usageStatus: "available",
            liveCheckedAt: "2026-12-24T00:00:00.000Z",
          },
        },
      },
    ],
    usageProviders: [],
  };
}

beforeEach(() => {
  resetProviderAccountsStore();
  vi.clearAllMocks();
  vi.mocked(probeAgentRunner).mockResolvedValue({
    installed: true,
    authenticated: true,
    models: [],
    probedAt: "2026-12-24T00:00:00.000Z",
  });
});

afterEach(() => {
  cleanup();
  resetProviderAccountsStore();
  vi.useRealTimers();
});

it("deduplicates concurrent mounts across Settings, StatusBar, and Chat and isolates tokens", async () => {
  let resolvePrimary!: (value: ProviderAccountsOverviewResponse) => void;
  vi.mocked(fetchProviderAccounts).mockImplementation((token) => {
    if (token === "token-a") {
      return new Promise<ProviderAccountsOverviewResponse>((resolve) => {
        resolvePrimary = resolve;
      });
    }
    return Promise.resolve(makeOverview("acc_work"));
  });

  const settings = renderHook(() => useProviderAccounts("token-a"));
  const statusBar = renderHook(() => useProviderAccounts("token-a"));
  const chat = renderHook(() =>
    useAgentRunners("token-a", { id: "s1", agentEngine: "codex" }),
  );

  // Three concurrent consumers with the same token fire only ONE overview fetch.
  expect(fetchProviderAccounts).toHaveBeenCalledTimes(1);
  expect(fetchProviderAccounts).toHaveBeenCalledWith("token-a", false, false);

  act(() => {
    resolvePrimary(makeOverview("system"));
  });

  await waitFor(() => {
    expect(
      settings.result.current.overview?.providers[0]?.activeAccountId,
    ).toBe("system");
    expect(
      statusBar.result.current.overview?.providers[0]?.activeAccountId,
    ).toBe("system");
    expect(chat.result.current.selectedAccount).toBe("system");
  });

  // Subsequent mount within 10s TTL reuses cached snapshot without fetching again.
  const extra = renderHook(() => useProviderAccounts("token-a"));
  expect(extra.result.current.overview?.providers[0]?.activeAccountId).toBe(
    "system",
  );
  expect(fetchProviderAccounts).toHaveBeenCalledTimes(1);

  // Different token is completely isolated.
  const otherUser = renderHook(() => useProviderAccounts("token-b"));
  await waitFor(() =>
    expect(
      otherUser.result.current.overview?.providers[0]?.activeAccountId,
    ).toBe("acc_work"),
  );
  expect(fetchProviderAccounts).toHaveBeenCalledTimes(2);
  expect(settings.result.current.overview?.providers[0]?.activeAccountId).toBe(
    "system",
  );
});

it("immediately synchronizes all three surfaces when one surface switches account or refreshes", async () => {
  vi.mocked(fetchProviderAccounts)
    .mockResolvedValueOnce(makeOverview("system"))
    .mockResolvedValueOnce(makeOverview("acc_work"));

  const settings = renderHook(() => useProviderAccounts("token-sync"));
  const statusBar = renderHook(() => useProviderAccounts("token-sync"));
  const chat = renderHook(() =>
    useAgentRunners("token-sync", { id: "s1", agentEngine: "codex" }),
  );

  await waitFor(() =>
    expect(chat.result.current.selectedAccount).toBe("system"),
  );

  // Optimistic switch from statusBar updates settings & chat in the same tick.
  act(() => {
    setProviderAccountsOverview("token-sync", makeOverview("acc_work"));
  });
  expect(settings.result.current.overview?.providers[0]?.activeAccountId).toBe(
    "acc_work",
  );
  expect(statusBar.result.current.overview?.providers[0]?.activeAccountId).toBe(
    "acc_work",
  );
  expect(chat.result.current.selectedAccount).toBe("acc_work");

  // External model-directory broadcast triggers a lightweight cached overview sync (never slow statusRefresh=1).
  act(() => {
    notifyModelDirectoryChanged();
  });
  await waitFor(() => expect(fetchProviderAccounts).toHaveBeenCalledTimes(2));
  expect(fetchProviderAccounts).toHaveBeenLastCalledWith(
    "token-sync",
    false,
    false,
  );
});

it("uses a single global focus/visibilitychange listener with 3s debounce", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.parse("2026-12-24T00:00:00.000Z"));
  vi.mocked(fetchProviderAccounts).mockResolvedValue(makeOverview("system"));

  const a = renderHook(() => useProviderAccounts("token-focus"));
  const b = renderHook(() => useProviderAccounts("token-focus"));
  await act(async () => {
    await Promise.resolve();
  });
  expect(fetchProviderAccounts).toHaveBeenCalledTimes(1);

  // First focus fires a single statusRefresh=1 even with two subscribers.
  vi.advanceTimersByTime(3_500);
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
    await Promise.resolve();
  });
  expect(fetchProviderAccounts).toHaveBeenCalledTimes(2);
  expect(fetchProviderAccounts).toHaveBeenLastCalledWith(
    "token-focus",
    false,
    true,
  );

  // Within 3s debounce window, repeated focus/visibilitychange is ignored.
  vi.advanceTimersByTime(1_000);
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
    await Promise.resolve();
  });
  expect(fetchProviderAccounts).toHaveBeenCalledTimes(2);

  // After unmounting all subscribers, focus listener is detached.
  a.unmount();
  b.unmount();
  vi.advanceTimersByTime(5_000);
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
    await Promise.resolve();
  });
  expect(fetchProviderAccounts).toHaveBeenCalledTimes(2);
});

it("revalidates after a mutation even when an older overview is in flight", async () => {
  let resolveOld!: (value: ProviderAccountsOverviewResponse) => void;
  vi.mocked(fetchProviderAccounts)
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveOld = resolve;
        }),
    )
    .mockResolvedValueOnce(makeOverview("acc_work"));

  void loadProviderAccounts("token-mutation");
  setProviderAccountsOverview("token-mutation", makeOverview("acc_work"));
  const revalidation = refreshProviderAccounts("token-mutation");
  resolveOld(makeOverview("system"));

  expect((await revalidation)?.providers[0]?.activeAccountId).toBe("acc_work");
  expect(fetchProviderAccounts).toHaveBeenCalledTimes(2);
  expect(fetchProviderAccounts).toHaveBeenLastCalledWith(
    "token-mutation",
    false,
    false,
  );
});

it("reprobes the enabled Codex account while the selected view is builtin", async () => {
  vi.mocked(fetchProviderAccounts).mockResolvedValue(makeOverview("system"));
  const hook = renderHook(() =>
    useAgentRunners("token-builtin-account", {
      id: "s1",
      agentEngine: "builtin",
    }),
  );
  await waitFor(() =>
    expect(probeAgentRunner).toHaveBeenCalledWith(
      "token-builtin-account",
      true,
    ),
  );
  act(() =>
    setProviderAccountsOverview(
      "token-builtin-account",
      makeOverview("acc_work"),
    ),
  );
  await waitFor(() => expect(probeAgentRunner).toHaveBeenCalledTimes(2));
  expect(hook.result.current.selectedEngine).toBe("builtin");
});

it("drops a stale Codex probe response after a fast account switch", async () => {
  let resolveA!: (value: Awaited<ReturnType<typeof probeAgentRunner>>) => void;
  let resolveB!: (value: Awaited<ReturnType<typeof probeAgentRunner>>) => void;
  vi.mocked(fetchProviderAccounts).mockResolvedValue(makeOverview("system"));
  vi.mocked(probeAgentRunner)
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveA = resolve;
        }),
    )
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveB = resolve;
        }),
    );
  const hook = renderHook(() =>
    useAgentRunners("token-race", { id: "s1", agentEngine: "builtin" }),
  );
  await waitFor(() => expect(probeAgentRunner).toHaveBeenCalledTimes(1));
  act(() =>
    setProviderAccountsOverview("token-race", makeOverview("acc_work")),
  );
  await waitFor(() => expect(probeAgentRunner).toHaveBeenCalledTimes(2));
  const probe = (id: string) => ({
    installed: true,
    authenticated: true,
    probedAt: new Date().toISOString(),
    models: [
      {
        id,
        displayName: id,
        thinking: {
          supported: false,
          mode: "none" as const,
          efforts: [],
          defaultEffort: "default",
        },
      },
    ],
  });
  await act(async () => resolveB(probe("new-account-model")));
  await act(async () => resolveA(probe("stale-account-model")));
  expect(
    hook.result.current.allExternalModels.codex?.map(({ id }) => id),
  ).toEqual(["new-account-model"]);
});

it("falls back past an invalid configured default to a valid probe default", async () => {
  vi.mocked(fetchProviderAccounts).mockResolvedValue(makeOverview("system"));
  vi.mocked(fetchAgentRunners).mockResolvedValue({
    defaultEngine: "codex",
    defaultReasoningEffort: "default",
    runners: [
      {
        id: "codex",
        displayName: "Codex",
        description: "",
        enabled: true,
        config: {
          enabled: true,
          permissionMode: "safe",
          defaultReasoningEffort: "default",
          defaultModel: "removed-model",
        },
        probe: {
          installed: true,
          authenticated: true,
          defaultModel: "valid-probe-model",
          models: [
            {
              id: "valid-probe-model",
              displayName: "Valid",
              thinking: {
                supported: false,
                mode: "none",
                efforts: [],
                defaultEffort: "default",
              },
            },
          ],
          probedAt: "2026-12-24T00:00:00.000Z",
        },
        rateLimits: null,
      },
    ],
  });
  vi.mocked(probeAgentRunner).mockResolvedValue({
    installed: true,
    authenticated: true,
    defaultModel: "valid-probe-model",
    models: [
      {
        id: "valid-probe-model",
        displayName: "Valid",
        thinking: {
          supported: false,
          mode: "none",
          efforts: [],
          defaultEffort: "default",
        },
      },
    ],
    probedAt: "2026-12-24T00:00:00.000Z",
  });
  const hook = renderHook(() =>
    useAgentRunners("token-fallback", {
      id: "s1",
      agentEngine: "codex",
      agentModel: "gone",
    }),
  );
  await waitFor(() =>
    expect(hook.result.current.externalModel).toBe("valid-probe-model"),
  );
});

it("does not issue a second overview fetch from a completed refresh notification", async () => {
  vi.mocked(fetchProviderAccounts).mockResolvedValue(makeOverview("system"));
  const hook = renderHook(() => useProviderAccounts("token-single-refresh"));
  let directoryNotifications = 0;
  const unsubscribe = subscribeModelDirectoryChanges(() => {
    directoryNotifications++;
  });
  await waitFor(() => expect(fetchProviderAccounts).toHaveBeenCalledTimes(1));
  act(() => hook.result.current.setOverview(makeOverview("acc_work")));
  expect(directoryNotifications).toBe(0);
  await act(async () => {
    await refreshProviderAccounts("token-single-refresh");
  });
  expect(fetchProviderAccounts).toHaveBeenCalledTimes(2);
  expect(directoryNotifications).toBe(1);
  unsubscribe();
});
