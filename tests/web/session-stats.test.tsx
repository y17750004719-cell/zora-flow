import "@testing-library/jest-dom/vitest";
import { ContextRing } from "@/components/chat/context-ring";
import { useSessionStats } from "@/hooks/use-session-stats";
import { fetchSessionStats } from "@/lib/server-api";
import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SessionStats } from "@zora/shared";
import { StrictMode } from "react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("@/lib/server-api", () => ({ fetchSessionStats: vi.fn() }));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

const stats: SessionStats = {
  usage: {
    sessionId: "s1",
    usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 },
    runCount: 1,
    reportedRunCount: 1,
    usageComplete: true,
    cacheUsageComplete: false,
    updatedAt: "2026-11-04T00:00:00Z",
  },
  performance: {
    sessionId: "s1",
    avgLatency: 1000,
    tokensPerSecond: 20,
    sampleCount: 1,
    toolLatencies: {},
    toolTotalMs: 0,
    toolWallTimeMs: 0,
    lastUpdated: "2026-11-04T00:00:00Z",
  },
};

it("shows all four statistics sections together on a narrow screen", async () => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  vi.stubGlobal("innerWidth", 320);
  const user = userEvent.setup();
  render(
    <ContextRing
      stats={stats}
      status={{
        route: "provider:model",
        tokens: 999,
        source: "provider-based",
        capacitySource: "unknown",
        inputBudget: 10000,
        outputReserve: 1000,
        updatedAt: "2026-11-04T00:00:00Z",
        breakdown: {
          system: 10,
          tools: 20,
          messages: 30,
          temporary: 0,
          summary: 40,
          total: 100,
          source: "estimated",
        },
      }}
    />,
  );
  await user.click(screen.getByRole("button", { name: /上下文用量/ }));
  expect(screen.getByRole("dialog")).toHaveClass("bottom-0");
  expect(screen.queryByRole("tablist")).toBeNull();
  for (const name of ["上下文占用", "上下文构成", "累计用量", "性能指标"])
    expect(screen.getByRole("region", { name })).toBeVisible();
  expect(screen.getByText("约 999 tokens")).toBeVisible();
  expect(screen.getByText("100 tokens")).toBeVisible();
  expect(screen.getByText(/总量可能与校准后的/)).toBeVisible();
  await user.click(screen.getByText("摘要", { exact: true }));
  expect(screen.getByText(/替代较早历史/)).toBeVisible();
  expect(screen.getByText("120 tokens")).toBeVisible();
  expect(screen.getAllByText("未报告").length).toBe(3);
  expect(screen.getByText("20.0 tokens/s")).toBeVisible();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

it("restores stats, replaces them with server events and ignores stale HTTP and replay responses", async () => {
  let resolve!: (value: SessionStats) => void;
  vi.mocked(fetchSessionStats).mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const { result } = renderHook(() => useSessionStats("s1", "token"));
  const newer = {
    ...stats,
    usage: { ...stats.usage, runCount: 2, updatedAt: "2026-11-04T01:00:00Z" },
  };
  act(() =>
    result.current.applyEvent(
      {
        type: "run.completed",
        runId: "run",
        timestamp: newer.usage.updatedAt,
        sessionStats: newer,
      },
      "s1",
    ),
  );
  await act(async () => resolve(stats));
  expect(result.current.stats?.usage.runCount).toBe(2);
  act(() =>
    result.current.applyEvent(
      {
        type: "run.completed",
        runId: "old",
        timestamp: stats.usage.updatedAt,
        sessionStats: stats,
      },
      "s1",
    ),
  );
  expect(result.current.stats?.usage.runCount).toBe(2);
});

it("refetches on reconnect and isolates stats after switching sessions", async () => {
  vi.mocked(fetchSessionStats).mockResolvedValue(stats);
  const { result, rerender } = renderHook(
    ({ id, connected }) => useSessionStats(id, "token", connected),
    { initialProps: { id: "s1", connected: true } },
  );
  await waitFor(() => expect(result.current.stats).toEqual(stats));
  rerender({ id: "s1", connected: false });
  expect(result.current.stats).toEqual(stats);
  rerender({ id: "s1", connected: true });
  await waitFor(() => expect(fetchSessionStats).toHaveBeenCalledTimes(2));
  const s2 = {
    ...stats,
    usage: { ...stats.usage, sessionId: "s2" },
    performance: { ...stats.performance, sessionId: "s2" },
  };
  vi.mocked(fetchSessionStats).mockResolvedValue(s2);
  rerender({ id: "s2", connected: true });
  expect(result.current.stats).toBeUndefined();
  await waitFor(() => expect(result.current.stats).toEqual(s2));
  act(() =>
    result.current.applyEvent(
      {
        type: "run.completed",
        runId: "late",
        timestamp: stats.usage.updatedAt,
        sessionStats: stats,
      },
      "s1",
    ),
  );
  expect(result.current.stats).toEqual(s2);
});

it("loads persisted statistics over HTTP before the WebSocket connects", async () => {
  vi.mocked(fetchSessionStats).mockResolvedValue(stats);
  const { result } = renderHook(() => useSessionStats("s1", "token", false), {
    wrapper: StrictMode,
  });
  await waitFor(() => expect(result.current.stats).toEqual(stats));
});
