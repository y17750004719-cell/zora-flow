import {
  runPerformanceSchema,
  sessionStatsSchema,
  tokenUsageSchema,
} from "@zora/shared";
import type { SessionStats } from "@zora/shared";

import { sumReportedUsage } from "../../agent/token-usage.js";

type RunRow = {
  completed_at?: unknown;
  created_at?: unknown;
  performance?: unknown;
  status?: unknown;
  usage?: unknown;
};

export function aggregateSessionStats(
  sessionId: string,
  rows: RunRow[],
  updatedAt = new Date().toISOString(),
): SessionStats {
  const completed = rows.filter((row) => row.status === "completed");
  const usageRecords = completed.flatMap((row) => {
    const parsed = tokenUsageSchema.safeParse(row.usage);
    return parsed.success ? [parsed.data] : [];
  });
  const sorted = [...completed].sort((a, b) => {
    const aTime = Date.parse(String(a.completed_at ?? a.created_at ?? ""));
    const bTime = Date.parse(String(b.completed_at ?? b.created_at ?? ""));
    return bTime - aTime;
  });
  const performances = sorted.flatMap((row) => {
    const parsed = runPerformanceSchema.safeParse(row.performance);
    return parsed.success ? [parsed.data] : [];
  });
  const requests = performances
    .flatMap((item) => [...item.requests].reverse())
    .slice(0, 20);
  const ttft = requests.flatMap((item) =>
    item.timeToFirstTokenMs === undefined ? [] : [item.timeToFirstTokenMs],
  );
  const outputSamples = requests.filter(
    (item) => item.outputTokens !== undefined && (item.outputStreamMs ?? 0) > 0,
  );
  const outputTokens = outputSamples.reduce(
    (sum, item) => sum + (item.outputTokens ?? 0),
    0,
  );
  const outputStreamMs = outputSamples.reduce(
    (sum, item) => sum + (item.outputStreamMs ?? 0),
    0,
  );

  const toolSums = new Map<
    string,
    {
      duration: number;
      max: number;
      count: number;
      parallel: boolean;
      wall: number;
    }
  >();
  for (const performance of performances.slice(0, 20)) {
    for (const [name, latency] of Object.entries(performance.toolLatencies)) {
      const current = toolSums.get(name) ?? {
        duration: 0,
        max: 0,
        count: 0,
        parallel: false,
        wall: 0,
      };
      current.duration += latency.avgMs * latency.callCount;
      current.max = Math.max(current.max, latency.maxMs);
      current.count += latency.callCount;
      current.parallel ||= latency.parallel;
      current.wall += latency.totalWallTimeMs;
      toolSums.set(name, current);
    }
  }
  const toolLatencies = Object.fromEntries(
    [...toolSums].map(([name, value]) => [
      name,
      {
        avgMs: value.count ? value.duration / value.count : 0,
        maxMs: value.max,
        callCount: value.count,
        parallel: value.parallel,
        totalWallTimeMs: value.wall,
      },
    ]),
  );
  const usageComplete =
    completed.length > 0 &&
    usageRecords.length === completed.length &&
    performances.length === completed.length &&
    performances.every(
      (item) =>
        item.requestCount > 0 && item.requestCount === item.usageSampleCount,
    );
  const cacheUsageComplete =
    usageComplete &&
    usageRecords.length > 0 &&
    usageRecords.length === completed.length &&
    usageRecords.every((usage) => usage.cachedInputTokens !== undefined);
  const aggregatedUsage = sumReportedUsage(usageRecords);
  const sessionUsage = {
    sessionId,
    ...(aggregatedUsage ? { usage: aggregatedUsage } : {}),
    runCount: completed.length,
    reportedRunCount: usageRecords.length,
    usageComplete,
    usageByKind: Object.fromEntries(
      (["main", "subagent", "summary", "critic"] as const).flatMap((kind) => {
        const usage = sumReportedUsage(
          performances.flatMap((item) =>
            item.usageByKind?.[kind] ? [item.usageByKind[kind]] : [],
          ),
        );
        return usage ? [[kind, usage]] : [];
      }),
    ),
    cacheUsageComplete,
    updatedAt,
  };
  const performanceMetrics = {
    sessionId,
    ...(ttft.length
      ? {
          avgTimeToFirstToken:
            ttft.reduce((sum, ms) => sum + ms, 0) / ttft.length,
        }
      : {}),
    ...(requests.length
      ? {
          avgLatency:
            requests.reduce((sum, request) => sum + request.latencyMs, 0) /
            requests.length,
        }
      : {}),
    ...(outputStreamMs > 0
      ? { tokensPerSecond: (outputTokens * 1000) / outputStreamMs }
      : {}),
    toolLatencies,
    ...(cacheUsageComplete && aggregatedUsage?.inputTokens
      ? {
          cacheHitRate:
            (aggregatedUsage.cachedInputTokens ?? 0) /
            aggregatedUsage.inputTokens,
        }
      : {}),
    sampleCount: requests.length,
    toolTotalMs: performances
      .slice(0, 20)
      .reduce((sum, item) => sum + item.toolTotalMs, 0),
    toolWallTimeMs: performances
      .slice(0, 20)
      .reduce((sum, item) => sum + item.toolWallTimeMs, 0),
    lastUpdated: updatedAt,
  };
  return sessionStatsSchema.parse({
    usage: sessionUsage,
    performance: performanceMetrics,
  });
}
