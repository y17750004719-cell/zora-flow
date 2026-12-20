import type { RunPerformance } from "@zora/shared";
import { expect, it } from "vitest";
import { aggregateSessionStats } from "../../../../apps/server/src/features/agent-runs/session-stats.js";

const performance: RunPerformance = {
  requestCount: 2,
  usageSampleCount: 2,
  requests: [
    {
      kind: "main",
      latencyMs: 300,
      timeToFirstTokenMs: 100,
      outputTokens: 10,
      outputStreamMs: 200,
    },
    { kind: "summary", latencyMs: 100 },
  ],
  toolLatencies: {},
  toolTotalMs: 0,
  toolWallTimeMs: 0,
};
const usage = {
  inputTokens: 100,
  outputTokens: 10,
  totalTokens: 110,
  cachedInputTokens: 40,
};

it("sums only completed runs, keeps cache as a subset, and weights speed using matching samples", () => {
  const result = aggregateSessionStats("session", [
    { status: "completed", usage, performance },
    { status: "completed", usage, performance },
    { status: "failed", usage },
    { status: "canceled", usage },
  ]);
  expect(result.usage).toMatchObject({
    runCount: 2,
    reportedRunCount: 2,
    usageComplete: true,
    usage: {
      inputTokens: 200,
      outputTokens: 20,
      totalTokens: 220,
      cachedInputTokens: 80,
    },
  });
  expect(result.performance).toMatchObject({
    sampleCount: 4,
    avgLatency: 200,
    avgTimeToFirstToken: 100,
    tokensPerSecond: 50,
    cacheHitRate: 0.4,
  });
});

it("marks incomplete usage and unknown cache fields, including legacy runs", () => {
  const result = aggregateSessionStats("session", [
    { status: "completed", usage, performance },
    {
      status: "completed",
      usage: { inputTokens: 200, outputTokens: 20, totalTokens: 220 },
      performance: { ...performance, usageSampleCount: 1 },
    },
    { status: "completed" },
  ]);
  expect(result.usage).toMatchObject({
    runCount: 3,
    reportedRunCount: 2,
    usageComplete: false,
    cacheUsageComplete: false,
  });
  expect(result.usage.usage?.cachedInputTokens).toBeUndefined();
  expect(result.performance.cacheHitRate).toBeUndefined();
  expect(aggregateSessionStats("old", []).usage.usage).toBeUndefined();
});

it("uses the latest 20 model requests while preserving lifetime token totals", () => {
  const rows = Array.from({ length: 100 }, (_, index) => ({
    status: "completed",
    completed_at: new Date(2026, 0, 1, 0, index).toISOString(),
    usage,
    performance: {
      ...performance,
      requests: [{ kind: "main", latencyMs: index }],
    },
  }));
  const result = aggregateSessionStats("session", rows);
  expect(result.usage.usage?.totalTokens).toBe(11000);
  expect(result.performance.sampleCount).toBe(20);
  expect(result.performance.avgLatency).toBe(89.5);
});

it("weights tool timings across runs and keeps the tool window bounded", () => {
  const rows = Array.from({ length: 21 }, (_, index) => ({
    status: "completed",
    completed_at: new Date(2026, 0, 1, 0, index).toISOString(),
    usage,
    performance: {
      ...performance,
      toolTotalMs: 200,
      toolWallTimeMs: 150,
      toolLatencies: {
        search: {
          avgMs: 100,
          maxMs: 150,
          callCount: 2,
          parallel: index === 20,
          totalWallTimeMs: 150,
        },
      },
      usageByKind: { main: usage },
    },
  }));
  const result = aggregateSessionStats("session", rows);
  expect(result.performance).toMatchObject({
    toolTotalMs: 4000,
    toolWallTimeMs: 3000,
    toolLatencies: {
      search: {
        avgMs: 100,
        maxMs: 150,
        callCount: 40,
        parallel: true,
        totalWallTimeMs: 3000,
      },
    },
  });
  expect(result.usage.usageByKind?.main).toEqual(result.usage.usage);
});

it("aggregates critic usage alongside older runs without a critic", () => {
  const critic = { inputTokens: 20, outputTokens: 5, totalTokens: 25 };
  const result = aggregateSessionStats("session", [
    { status: "completed", usage, performance },
    {
      status: "completed",
      usage: critic,
      performance: {
        ...performance,
        usageByKind: { critic },
        requests: [{ kind: "critic", latencyMs: 40 }],
      },
    },
  ]);
  expect(result.usage.usageByKind?.critic).toEqual(critic);
});
