// Adapted from stablyai/orca (src/main/rate-limits/providers/claude/claude-oauth-usage-request.ts @ d79403de), MIT License, Copyright (c) 2026 Lovecast Inc.
// Adapted from stablyai/orca (src/main/rate-limits/providers/claude/claude-usage-window.ts @ d79403de), MIT License, Copyright (c) 2026 Lovecast Inc.
import { resolveConnectionFetch } from "../../../net/outbound-proxy.js";
import { readBoundedText } from "./http-helpers.js";

// Adapted from stablyai/orca (src/main/rate-limits/providers/claude/claude-usage-credits.ts @ d79403de), MIT License, Copyright (c) 2026 Lovecast Inc.
function spendWindow(value: unknown) {
  if (!value || typeof value !== "object") return null;
  const data = value as {
    spend?: {
      percent?: unknown;
      used?: { amount_minor?: number };
      limit?: { amount_minor?: number };
      cap?: { money?: { amount_minor?: number } };
    };
    extra_usage?: {
      monthly_limit?: number;
      used_credits?: number;
      utilization?: number;
    };
  };
  const spend = data.spend;
  const limit = spend?.limit?.amount_minor ?? spend?.cap?.money?.amount_minor;
  const legacy = data.extra_usage;
  const percent =
    typeof spend?.percent === "number" && Number.isFinite(spend.percent)
      ? spend.percent
      : typeof limit === "number" &&
          limit > 0 &&
          typeof spend?.used?.amount_minor === "number"
        ? (spend.used.amount_minor / limit) * 100
        : typeof legacy?.monthly_limit === "number" &&
            legacy.monthly_limit > 0 &&
            typeof legacy.used_credits === "number"
          ? (legacy.used_credits / legacy.monthly_limit) * 100
          : typeof legacy?.monthly_limit === "number" &&
              legacy.monthly_limit > 0
            ? legacy.utilization
            : undefined;
  return typeof percent === "number" &&
    Number.isFinite(percent) &&
    ((typeof limit === "number" && limit > 0) ||
      (typeof legacy?.monthly_limit === "number" && legacy.monthly_limit > 0))
    ? {
        usedPercent: Math.max(0, Math.min(100, percent)),
        windowDurationMins: 43200,
        resetsAt: null,
      }
    : null;
}

function mapWindow(input: unknown, windowDurationMins: number) {
  if (!input || typeof input !== "object") return null;
  const raw = input as {
    utilization?: unknown;
    used_percentage?: unknown;
    resets_at?: unknown;
  };
  const used =
    typeof raw.utilization === "number" ? raw.utilization : raw.used_percentage;
  if (typeof used !== "number" || !Number.isFinite(used)) return null;
  let reset: number | null = null;
  if (typeof raw.resets_at === "number" || typeof raw.resets_at === "string") {
    const numeric = Number(raw.resets_at);
    const value =
      typeof raw.resets_at === "string" && !raw.resets_at.trim()
        ? Number.NaN
        : numeric;
    const parsed = Number.isFinite(value)
      ? value > 1e10
        ? value
        : value * 1000
      : Date.parse(String(raw.resets_at));
    if (Number.isFinite(parsed)) reset = parsed;
  }
  return {
    usedPercent: Math.max(0, Math.min(100, used)),
    windowDurationMins,
    resetsAt: reset,
  };
}
export async function fetchClaudeOAuthUsage(
  token: string | null,
  fetcher: typeof fetch = resolveConnectionFetch(undefined),
) {
  if (!token) return { status: "unavailable" as const };
  try {
    const response = await fetcher(
      "https://api.anthropic.com/api/oauth/usage",
      {
        headers: {
          Authorization: `Bearer ${token}`,
          "anthropic-beta": "oauth-2025-04-20",
          Accept: "application/json",
        },
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!response.ok) {
      await response.body?.cancel();
      return {
        status:
          response.status === 401 || response.status === 403
            ? ("unavailable" as const)
            : ("error" as const),
      };
    }
    const body: unknown = JSON.parse(await readBoundedText(response, 128_000));
    if (!body || typeof body !== "object") return { status: "error" as const };
    const data = body as { five_hour?: unknown; seven_day?: unknown };
    const session = mapWindow(data.five_hour, 300);
    const weekly = mapWindow(data.seven_day, 10080);
    const monthly = session || weekly ? null : spendWindow(body);
    return session || weekly || monthly
      ? { status: "available" as const, session: session ?? monthly, weekly }
      : { status: "unavailable" as const };
  } catch {
    return { status: "error" as const };
  }
}
