// Adapted from stablyai/orca (src/main/rate-limits/providers/grok/grok-fetcher.ts @ d79403de), MIT License, Copyright (c) 2026 Lovecast Inc.
// Adapted from stablyai/orca (src/main/rate-limits/providers/grok/grok-usage-result.ts @ d79403de), MIT License, Copyright (c) 2026 Lovecast Inc.
import { resolveConnectionFetch } from "../../../net/outbound-proxy.js";
import { readBoundedText } from "./http-helpers.js";
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function money(value: unknown) {
  if (!record(value)) return null;
  const number =
    typeof value.val === "number"
      ? value.val
      : typeof value.val === "string"
        ? Number(value.val)
        : Number.NaN;
  return Number.isFinite(number) ? number : null;
}
function parse(value: unknown) {
  if (!record(value)) return null;
  const config = record(value.config) ? value.config : value;
  const period = record(config.currentPeriod) ? config.currentPeriod : {};
  const rawReset =
    typeof period.end === "string"
      ? period.end
      : typeof config.billingPeriodEnd === "string"
        ? config.billingPeriodEnd
        : "";
  const reset = Date.parse(rawReset);
  const resetsAt = Number.isFinite(reset) ? reset : null;
  const percent = config.creditUsagePercent;
  const weekly =
    typeof percent === "number" && Number.isFinite(percent)
      ? {
          usedPercent: Math.max(0, Math.min(100, percent)),
          windowDurationMins: 10080,
          resetsAt,
        }
      : null;
  const limit = money(config.monthlyLimit);
  const used = money(config.used);
  const monthly =
    limit !== null && limit > 0 && used !== null
      ? {
          usedPercent: Math.max(0, Math.min(100, (used / limit) * 100)),
          windowDurationMins: 43200,
          resetsAt,
        }
      : null;
  return weekly || monthly ? { weekly, monthly } : null;
}
function merge(
  previous: ReturnType<typeof parse>,
  current: NonNullable<ReturnType<typeof parse>>,
) {
  return {
    weekly: previous?.weekly ?? current.weekly,
    monthly: previous?.monthly ?? current.monthly,
  };
}
export async function fetchGrokUsage(
  token: string | null,
  userId?: string,
  fetcher: typeof fetch = resolveConnectionFetch(undefined),
) {
  if (!token) return { status: "unavailable" as const };
  try {
    const headers = {
      Authorization: `Bearer ${token}`,
      "X-XAI-Token-Auth": "xai-grok-cli",
      Accept: "application/json",
      ...(userId ? { "x-userid": userId } : {}),
    };
    let windows: ReturnType<typeof parse> = null;
    let hadSuccessfulResponse = false;
    for (const path of ["/billing?format=credits", "/billing"]) {
      try {
        const response = await fetcher(
          `https://cli-chat-proxy.grok.com/v1${path}`,
          { headers, redirect: "error", signal: AbortSignal.timeout(10_000) },
        );
        if (!response.ok) {
          await response.body?.cancel();
          continue;
        }
        const current = parse(
          JSON.parse(await readBoundedText(response, 128_000)),
        );
        hadSuccessfulResponse = true;
        if (current) windows = merge(windows, current);
      } catch {
        // A failed optional endpoint must not discard a valid first response.
      }
    }
    return windows
      ? { status: "available" as const, windows }
      : {
          status: hadSuccessfulResponse
            ? ("unavailable" as const)
            : ("error" as const),
        };
  } catch {
    return { status: "error" as const };
  }
}
