// Adapted from stablyai/orca (src/main/rate-limits/providers/cursor/cursor-fetcher.ts @ d79403de), MIT License, Copyright (c) 2026 Lovecast Inc.
// Adapted from stablyai/orca (src/main/rate-limits/providers/cursor/cursor-usage-mapping.ts @ d79403de), MIT License, Copyright (c) 2026 Lovecast Inc.
import { resolveConnectionFetch } from "../../../net/outbound-proxy.js";
import { readBoundedText } from "./http-helpers.js";
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function number(value: unknown): number | null {
  if (typeof value !== "number" && (typeof value !== "string" || !value.trim()))
    return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}
function timestamp(value: unknown) {
  const n = number(value);
  if (n !== null) return n > 1e12 ? n : n * 1000;
  const parsed = typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : null;
}
function mapPool(value: unknown, start: unknown, end: unknown) {
  if (!record(value) || value.enabled === false) return null;
  const used = number(value.used);
  const limit = number(value.limit);
  const percent =
    number(value.totalPercentUsed) ??
    (used !== null && limit !== null && limit > 0
      ? (used / limit) * 100
      : null);
  if (percent === null) return null;
  const from = timestamp(start);
  const resetsAt = timestamp(end);
  return {
    usedPercent: Math.max(0, Math.min(100, percent)),
    windowDurationMins:
      from !== null && resetsAt !== null && resetsAt > from
        ? Math.max(1, Math.round((resetsAt - from) / 60_000))
        : 43200,
    resetsAt,
  };
}
export async function fetchCursorUsage(
  session: { subject: string; token: string } | null,
  fetcher: typeof fetch = resolveConnectionFetch(undefined),
) {
  if (!session?.subject || !session.token || /[\r\n;]/.test(session.token))
    return { status: "unavailable" as const };
  try {
    const headers = {
      Cookie: `WorkosCursorSessionToken=${encodeURIComponent(session.subject)}%3A%3A${session.token}`,
      Accept: "application/json",
      Origin: "https://cursor.com",
      Referer: "https://cursor.com/dashboard",
    };
    for (const [path, method] of [
      ["/api/dashboard/get-current-period-usage", "POST"],
      ["/api/usage-summary", "GET"],
      ["/api/usage", "GET"],
    ] as const) {
      const response = await fetcher(`https://cursor.com${path}`, {
        headers: {
          ...headers,
          ...(method === "POST" ? { "Content-Type": "application/json" } : {}),
        },
        method,
        ...(method === "POST" ? { body: "{}" } : {}),
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) {
        await response.body?.cancel();
        if (response.status === 401 || response.status === 403)
          return { status: "unavailable" as const };
        continue;
      }
      const body: unknown = JSON.parse(
        await readBoundedText(response, 128_000),
      );
      if (!record(body)) continue;
      const usage = record(body.individualUsage) ? body.individualUsage : {};
      const preferred =
        record(usage.plan) && usage.plan.enabled !== false
          ? usage.plan
          : usage.overall;
      const monthly = mapPool(
        body.planUsage ?? preferred,
        body.billingCycleStart,
        body.billingCycleEnd,
      );
      if (monthly) return { status: "available" as const, monthly };
      const legacy = record(body["gpt-4"]) ? body["gpt-4"] : null;
      if (legacy) {
        const limit = number(legacy.maxRequestUsage);
        const used = number(legacy.numRequests);
        if (limit !== null && limit > 0 && used !== null)
          return {
            status: "available" as const,
            monthly: {
              usedPercent: Math.max(0, Math.min(100, (used / limit) * 100)),
              windowDurationMins: 43200,
              resetsAt: null,
            },
          };
      }
    }
    return { status: "unavailable" as const };
  } catch {
    return { status: "unavailable" as const };
  }
}
