import { CodexRateLimitPanel } from "@/components/settings/codex-rate-limit-panel";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

afterEach(cleanup);

it("shows both quota windows, reset times and spend status", () => {
  const onRefresh = vi.fn();
  render(
    <CodexRateLimitPanel
      limits={{
        planType: "plus",
        ordinaryUsageAllowed: false,
        spendControlReached: true,
        rateLimitReachedType: null,
        updatedAt: "2026-12-22T12:00:00Z",
        primary: {
          usedPercent: 95,
          windowDurationMins: 300,
          resetsAt: 1797960000,
        },
        secondary: {
          usedPercent: 75,
          windowDurationMins: 10080,
          resetsAt: null,
        },
      }}
      refreshing={false}
      onRefresh={onRefresh}
    />,
  );
  expect(
    screen.getByRole("progressbar", { name: "5 小时额度窗口" }),
  ).toHaveProperty("value", 95);
  expect(
    screen.getByRole("progressbar", { name: "7 天额度窗口" }),
  ).toHaveProperty("value", 75);
  expect(screen.getByText(/重置$/)).toBeTruthy();
  expect(screen.getByText("已达到支出上限")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "刷新额度" }));
  expect(onRefresh).toHaveBeenCalledOnce();
});

it("shows a recoverable empty state", () => {
  render(
    <CodexRateLimitPanel
      limits={null}
      refreshing={false}
      onRefresh={vi.fn()}
    />,
  );
  expect(screen.queryByRole("progressbar")).toBeNull();
  expect(screen.getByText(/无订阅窗口统计/)).toBeTruthy();
});
