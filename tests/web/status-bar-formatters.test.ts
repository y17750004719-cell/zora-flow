import {
  agyQuotaGroup,
  summarizeAntigravityPools,
} from "@/components/status-bar/antigravity-pools";
import {
  formatResetCountdown,
  formatResetCountdownFromSeconds,
  formatResetDuration,
  getResetCountdownNextTickDelay,
  getResetCountdownNextTickDelayFromSeconds,
} from "@/components/status-bar/reset-countdown";
import { useResetCountdownClock } from "@/components/status-bar/use-reset-countdown-clock";
import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.useRealTimers();
});

it("formats Chinese reset countdown durations cleanly across boundaries", () => {
  const MIN = 60_000;
  const HOUR = 60 * MIN;
  const DAY = 24 * HOUR;

  expect(formatResetDuration(4 * HOUR + 56 * MIN + 45_000)).toBe(
    "4小时 56分钟",
  );
  expect(formatResetDuration(4 * DAY)).toBe("4天");
  expect(formatResetDuration(4 * DAY + 3 * HOUR + 20 * MIN)).toBe("4天 3小时");
  expect(formatResetDuration(47 * MIN + 59_000)).toBe("47分钟");
  expect(formatResetDuration(59_000)).toBe("即将重置");
  expect(formatResetDuration(0)).toBe("即将重置");
  expect(formatResetDuration(-1_000)).toBe("即将重置");

  expect(formatResetCountdown(2 * HOUR + 10 * MIN)).toBe("2小时 10分钟后重置");
  expect(formatResetCountdown(10_000)).toBe("即将重置");

  const nowMs = Date.parse("2026-12-24T00:00:00.000Z");
  const resetsIn4d5hSec = Math.floor((nowMs + 4 * DAY + 5 * HOUR) / 1000);
  expect(formatResetCountdownFromSeconds(resetsIn4d5hSec, nowMs)).toBe(
    "4天 5小时",
  );
  expect(
    formatResetCountdownFromSeconds(resetsIn4d5hSec, nowMs, {
      compactDays: true,
    }),
  ).toBe("4天");
  expect(formatResetCountdownFromSeconds(null, nowMs)).toBeNull();
});

it("schedules countdown ticks only on minute/hour boundaries without per-second polling", () => {
  const MIN = 60_000;
  const HOUR = 60 * MIN;
  const DAY = 24 * HOUR;
  const now = 1_700_000_000_000;

  // Under 24h: ticks just past the next minute boundary.
  expect(getResetCountdownNextTickDelay(now, [now + 4 * HOUR + 25_000])).toBe(
    25_001,
  );
  // >= 24h: ticks just past the next hour boundary.
  expect(
    getResetCountdownNextTickDelay(now, [now + 2 * DAY + 17 * MIN + 5_000]),
  ).toBe(17 * MIN + 5_001);
  // Picks earliest across multiple windows and ignores past timestamps.
  expect(
    getResetCountdownNextTickDelay(now, [
      now - 5_000,
      now + 3 * DAY + 10 * MIN,
      now + 2 * HOUR + 12_000,
    ]),
  ).toBe(12_001);
  expect(getResetCountdownNextTickDelay(now, [now - 1_000, now])).toBeNull();

  // Unix-second helper.
  expect(
    getResetCountdownNextTickDelayFromSeconds(now, [
      null,
      undefined,
      Math.floor((now + 40_000) / 1000),
    ]),
  ).toBe(40_001);
});

it("advances useResetCountdownClock on minute boundaries and pauses while document is hidden", () => {
  vi.useFakeTimers();
  const base = Date.parse("2026-12-24T00:00:00.000Z");
  vi.setSystemTime(base);
  const resetAtSec = Math.floor((base + 5 * 60_000 + 15_000) / 1000);

  const { result } = renderHook(() => useResetCountdownClock([resetAtSec]));
  expect(result.current).toBe(base);

  // Before the 15s boundary, clock does not tick every second.
  act(() => {
    vi.advanceTimersByTime(10_000);
  });
  expect(result.current).toBe(base);

  // Right past 15_001ms boundary, clock updates once at exact boundary (+1ms).
  act(() => {
    vi.advanceTimersByTime(5_005);
  });
  expect(result.current).toBe(base + 15_001);

  // When hidden, timer pauses and refreshes on visibility restore.
  const hiddenDescriptor = Object.getOwnPropertyDescriptor(document, "hidden");
  Object.defineProperty(document, "hidden", {
    configurable: true,
    value: true,
  });
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
    vi.advanceTimersByTime(120_000);
  });
  expect(result.current).toBe(base + 15_001);

  Object.defineProperty(document, "hidden", {
    configurable: true,
    value: false,
  });
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(result.current).toBe(base + 135_005);

  if (hiddenDescriptor) {
    Object.defineProperty(document, "hidden", hiddenDescriptor);
  } else {
    Reflect.deleteProperty(document, "hidden");
  }
});

it("aggregates Antigravity Gemini and Claude/GPT multi-pool buckets and classifies models", () => {
  expect(agyQuotaGroup("google/gemini-2.5-pro")).toBe("gemini");
  expect(agyQuotaGroup("anthropic/claude-sonnet-4")).toBe("3p");
  expect(agyQuotaGroup("openai/gpt-5")).toBe("3p");
  expect(agyQuotaGroup("unknown-model")).toBe("all");

  // Multi-pool with Claude/GPT listed before Gemini -> Gemini still ordered first.
  const multi = summarizeAntigravityPools({
    ordinaryUsageAllowed: null,
    planType: null,
    primary: { usedPercent: 1, windowDurationMins: 300, resetsAt: null },
    secondary: { usedPercent: 39, windowDurationMins: 10080, resetsAt: null },
    buckets: [
      {
        id: "3p-weekly",
        group: "Claude and GPT models",
        usedPercent: 0,
        windowDurationMins: 10080,
        resetsAt: 1_800_000_000,
      },
      {
        id: "3p-5h",
        group: "Claude and GPT models",
        usedPercent: 0,
        windowDurationMins: 300,
        resetsAt: 1_800_000_000,
      },
      {
        id: "gemini-5h",
        group: "Gemini",
        usedPercent: 1,
        windowDurationMins: 300,
        resetsAt: 1_800_000_000,
      },
      {
        id: "gemini-weekly",
        group: "Gemini",
        usedPercent: 39,
        windowDurationMins: 10080,
        resetsAt: 1_800_000_000,
      },
    ],
    spendControlReached: null,
    rateLimitReachedType: null,
    updatedAt: "2026-12-24T00:00:00.000Z",
  });

  expect(multi.pools).toHaveLength(2);
  expect(multi.pools[0]?.label).toBe("Gemini");
  expect(multi.pools[1]?.label).toBe("Claude/GPT");
  expect(multi.tightestUsedPercent).toBe(39);
  expect(multi.tightestRemainingPercent).toBe(61);
  expect(multi.summaryText).toBe(
    "Gemini 99% 5h · 61% 周 | Claude/GPT 100% 5h · 100% 周",
  );

  // Single pool omits pipe separator.
  const single = summarizeAntigravityPools({
    ordinaryUsageAllowed: null,
    planType: null,
    primary: null,
    secondary: null,
    buckets: [
      {
        id: "gemini-5h",
        group: "Gemini",
        usedPercent: 10,
        windowDurationMins: 300,
        resetsAt: null,
      },
    ],
    spendControlReached: null,
    rateLimitReachedType: null,
    updatedAt: "2026-12-24T00:00:00.000Z",
  });
  expect(single.summaryText).toBe("Gemini 90% 5h");

  // Fallback without buckets uses primary/secondary.
  const fallback = summarizeAntigravityPools({
    ordinaryUsageAllowed: null,
    planType: null,
    primary: { usedPercent: 15, windowDurationMins: 300, resetsAt: null },
    secondary: { usedPercent: 40, windowDurationMins: 10080, resetsAt: null },
    spendControlReached: null,
    rateLimitReachedType: null,
    updatedAt: "2026-12-24T00:00:00.000Z",
  });
  expect(fallback.summaryText).toBe("85% 5h · 60% 周");
  expect(fallback.tightestRemainingPercent).toBe(60);

  expect(summarizeAntigravityPools(null).summaryText).toBe("");
});
