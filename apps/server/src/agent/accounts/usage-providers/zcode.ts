// Adapted from stablyai/orca (src/main/rate-limits/providers/zcode/zcode-usage-fetcher.ts @ d79403de), MIT License, Copyright (c) 2026 Lovecast Inc.
// Adapted from stablyai/orca (src/main/rate-limits/providers/zcode/zcode-usage-mapping.ts @ d79403de), MIT License, Copyright (c) 2026 Lovecast Inc.
import { resolveConnectionFetch } from "../../../net/outbound-proxy.js";
import { readBoundedText } from "./http-helpers.js";

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function mapWindow(value: unknown) {
  if (!record(value)) return null;
  const {
    type,
    unit,
    number,
    usage,
    currentValue,
    remaining,
    percentage,
    nextResetTime,
  } = value;
  const multipliers: Record<number, number> = {
    1: 1440,
    3: 60,
    5: 1,
    6: 10080,
  };
  const minutes =
    type === "TIME_LIMIT" && unit === 5 && number === 1
      ? 43200
      : typeof unit === "number" &&
          typeof number === "number" &&
          Number.isInteger(number) &&
          number > 0
        ? (multipliers[unit] ?? 0) * number
        : 0;
  let percent = typeof percentage === "number" ? percentage : Number.NaN;
  if (typeof usage === "number" && usage > 0) {
    const used =
      typeof currentValue === "number"
        ? currentValue
        : typeof remaining === "number"
          ? usage - remaining
          : Number.NaN;
    if (Number.isFinite(used)) percent = (used / usage) * 100;
  }
  if (!minutes || !Number.isFinite(percent)) return null;
  const reset =
    typeof nextResetTime === "number" &&
    Number.isFinite(nextResetTime) &&
    nextResetTime > 0 &&
    !(minutes === 300 && nextResetTime > Date.now() + 301 * 60_000)
      ? nextResetTime
      : null;
  return {
    usedPercent: Math.max(0, Math.min(100, percent)),
    windowDurationMins: minutes,
    resetsAt: reset,
  };
}
export function parseZcodeUsage(value: unknown) {
  if (
    !record(value) ||
    !record(value.data) ||
    !Array.isArray(value.data.limits)
  )
    return null;
  const limits = value.data.limits.filter(record);
  const plan = limits
    .filter(
      (limit) => limit.type === "TOKENS_LIMIT" || limit.type === "CREDIT_LIMIT",
    )
    .map(mapWindow)
    .filter((entry) => entry !== null);
  const session =
    plan.find((entry) => entry.windowDurationMins === 300) ?? null;
  const weekly =
    plan.find((entry) => entry.windowDurationMins === 10080) ?? null;
  const monthly = mapWindow(
    limits.find((entry) => entry.type === "TIME_LIMIT"),
  );
  return session || weekly || monthly ? { session, weekly, monthly } : null;
}
export async function fetchZcodeUsage(
  apiKey: string,
  site: "bigmodel" | "zai",
  fetcher: typeof fetch = resolveConnectionFetch(undefined),
) {
  const host =
    site === "bigmodel" ? "https://open.bigmodel.cn" : "https://api.z.ai";
  try {
    const response = await fetcher(`${host}/api/monitor/usage/quota/limit`, {
      headers: {
        Authorization: apiKey,
        "Accept-Language": "en-US,en",
        "Content-Type": "application/json",
      },
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return { status: "error" as const };
    }
    const windows = parseZcodeUsage(
      JSON.parse(await readBoundedText(response, 128_000)),
    );
    return windows
      ? { status: "available" as const, windows }
      : { status: "error" as const };
  } catch {
    return { status: "error" as const };
  }
}
