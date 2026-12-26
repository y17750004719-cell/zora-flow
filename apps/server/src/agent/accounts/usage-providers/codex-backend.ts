// Adapted from stablyai/orca (src/main/rate-limits/providers/codex/codex-backend-usage-client.ts @ d79403de), MIT License, Copyright (c) 2026 Lovecast Inc.
import { resolveConnectionFetch } from "../../../net/outbound-proxy.js";
import { readBoundedText } from "./http-helpers.js";

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function mapWindow(value: unknown) {
  if (
    !record(value) ||
    typeof value.used_percent !== "number" ||
    !Number.isFinite(value.used_percent)
  )
    return null;
  const duration =
    typeof value.limit_window_seconds === "number" &&
    Number.isFinite(value.limit_window_seconds) &&
    value.limit_window_seconds > 0
      ? Math.ceil(value.limit_window_seconds / 60)
      : null;
  const resetsAt =
    typeof value.reset_at === "number" &&
    Number.isFinite(value.reset_at) &&
    value.reset_at > 0
      ? value.reset_at * 1000
      : null;
  return {
    usedPercent: Math.max(0, Math.min(100, value.used_percent)),
    windowDurationMins: duration,
    resetsAt,
  };
}
export async function fetchCodexBackendUsage(
  token: string | null,
  accountId?: string,
  fetcher: typeof fetch = resolveConnectionFetch(undefined),
) {
  if (!token) return { status: "unavailable" as const };
  try {
    const response = await fetcher(
      "https://chatgpt.com/backend-api/wham/usage",
      {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
          ...(accountId ? { "ChatGPT-Account-Id": accountId } : {}),
        },
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!response.ok) {
      await response.body?.cancel();
      return { status: "error" as const };
    }
    const body: unknown = JSON.parse(await readBoundedText(response, 128_000));
    if (!record(body) || typeof body.plan_type !== "string")
      return { status: "unavailable" as const };
    const limit = record(body.rate_limit) ? body.rate_limit : {};
    const rawPrimary = mapWindow(limit.primary_window);
    const rawSecondary = mapWindow(limit.secondary_window);
    const kind = (duration: number | null) =>
      duration !== null && Math.abs(duration - 300) <= 1
        ? "session"
        : duration !== null && Math.abs(duration - 10080) <= 1
          ? "weekly"
          : null;
    const windows = [rawPrimary, rawSecondary].filter(
      (value) => value !== null,
    );
    let primary =
      windows.find((value) => kind(value.windowDurationMins) === "session") ??
      (rawPrimary && kind(rawPrimary.windowDurationMins) === null
        ? rawPrimary
        : null);
    const secondary =
      windows.find((value) => kind(value.windowDurationMins) === "weekly") ??
      (rawSecondary && kind(rawSecondary.windowDurationMins) === null
        ? rawSecondary
        : null);
    const spend =
      record(body.spend_control) && record(body.spend_control.individual_limit)
        ? body.spend_control.individual_limit
        : null;
    if (
      !primary &&
      !secondary &&
      spend &&
      typeof spend.remaining_percent === "number" &&
      Number.isFinite(spend.remaining_percent)
    ) {
      primary = {
        usedPercent: Math.max(0, Math.min(100, 100 - spend.remaining_percent)),
        windowDurationMins: 43200,
        resetsAt:
          typeof spend.reset_at === "number" &&
          Number.isFinite(spend.reset_at) &&
          spend.reset_at > 0
            ? spend.reset_at * 1000
            : null,
      };
    }
    const rawCredits = record(body.credits) ? body.credits : null;
    const balance =
      rawCredits &&
      (typeof rawCredits.balance === "number" ||
        (typeof rawCredits.balance === "string" && rawCredits.balance.trim()))
        ? Number(rawCredits.balance)
        : Number.NaN;
    const credits =
      rawCredits &&
      (rawCredits.has_credits === true || rawCredits.unlimited === true) &&
      (Number.isFinite(balance) || rawCredits.unlimited === true)
        ? {
            balance: Number.isFinite(balance) ? Math.max(0, balance) : 0,
            unlimited: rawCredits.unlimited === true,
          }
        : undefined;
    if (!primary && !secondary && !credits)
      return { status: "unavailable" as const };
    return {
      status: "available" as const,
      planType: body.plan_type,
      primary,
      secondary,
      ...(credits ? { credits } : {}),
    };
  } catch {
    return { status: "error" as const };
  }
}
