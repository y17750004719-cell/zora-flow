// Adapted from stablyai/orca src/main/rate-limits/providers/opencode-go/opencode-go-usage-fetcher.ts
// and opencode-go-status-parsing.ts, MIT License, Copyright (c) 2026 Lovecast Inc. (d79403de).
import { randomUUID } from "node:crypto";
import { resolveConnectionFetch } from "../../../net/outbound-proxy.js";
import { readBoundedText } from "./http-helpers.js";
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function meter(value: unknown, duration: number) {
  if (!record(value)) return null;
  const number = (v: unknown) =>
    typeof v === "number" || (typeof v === "string" && /^\d+$/.test(v))
      ? Number(v)
      : Number.NaN;
  const used = number(value.usedMicroCents);
  const limit = number(value.limitMicroCents);
  if (!Number.isFinite(used) || !Number.isFinite(limit) || limit <= 0)
    return null;
  const reset =
    typeof value.resetsAt === "string"
      ? Date.parse(value.resetsAt)
      : Number.NaN;
  return {
    usedPercent: Math.min(100, Math.max(0, (used / limit) * 100)),
    windowDurationMins: duration,
    resetsAt: Number.isFinite(reset) ? reset : null,
  };
}
export function parseOpenCodeConsoleStatus(value: unknown) {
  if (!record(value) || !record(value.access) || !record(value.access.meters))
    return null;
  const data = value.access.meters;
  const session = meter(data.fiveHour, 300);
  const weekly = meter(data.week, 10080);
  return session && weekly
    ? { session, weekly, monthly: meter(data.month, 43200) }
    : null;
}
export function parseOpenCodeBillingBalance(value: unknown): number | null {
  if (
    !record(value) ||
    value.billingMode !== "prepaid" ||
    value.mode !== "pay-as-you-go" ||
    typeof value.balanceMicroCents !== "string" ||
    !/^-?\d+$/.test(value.balanceMicroCents)
  )
    return null;
  const amount = Number(value.balanceMicroCents);
  return Number.isSafeInteger(amount) ? amount / 100_000_000 : null;
}
const workspaceServerId =
  "def39973159c7f0483d8793a822b8dbb10d067e12c65455fcb4608459ba0234f";
export async function fetchOpenCodeConsoleUsage(
  cookie: string,
  workspaceId: string,
  fetcher: typeof fetch = resolveConnectionFetch(undefined),
) {
  if (
    (workspaceId && !/^(org|wrk|wk)_[A-Za-z0-9]+$/.test(workspaceId)) ||
    /[\r\n]/.test(cookie)
  )
    return { status: "unavailable" as const };
  const allowed = new Set(["auth", "__Host-auth", "__Host-console_session"]);
  const pairs = cookie
    .split(";")
    .map((s) => s.trim())
    .filter((s) => {
      const index = s.indexOf("=");
      return (
        index > 0 &&
        allowed.has(s.slice(0, index)) &&
        /^[^\s;]+$/.test(s.slice(index + 1))
      );
    });
  if (!pairs.some((pair) => pair.startsWith("__Host-console_session=")))
    return { status: "unavailable" as const };
  const common = { Cookie: pairs.join("; "), Origin: "https://opencode.ai" };
  const signal = AbortSignal.timeout(15_000);
  let ids = workspaceId ? [workspaceId] : [];
  if (!workspaceId) {
    if (
      !pairs.some(
        (pair) => pair.startsWith("auth=") || pair.startsWith("__Host-auth="),
      )
    )
      return { status: "unavailable" as const };
    try {
      const response = await fetcher(
        `https://opencode.ai/_server?id=${workspaceServerId}`,
        {
          headers: {
            ...common,
            "X-Server-Id": workspaceServerId,
            "X-Server-Instance": `server-fn:${randomUUID()}`,
            Accept: "text/javascript, application/json;q=0.9, */*;q=0.8",
            Referer: "https://opencode.ai",
          },
          redirect: "error",
          signal,
        },
      );
      if (!response.ok) {
        await response.body?.cancel();
        return { status: "error" as const };
      }
      const text = await readBoundedText(response, 1_000_000);
      ids = [
        ...new Set(
          [
            ...text.matchAll(
              /\bid["']?\s*:\s*["']((?:org|wrk|wk)_[a-zA-Z0-9]+)["']/g,
            ),
          ]
            .map((match) => match[1])
            .filter((id): id is string => !!id),
        ),
      ].slice(0, 20);
    } catch {
      return { status: "error" as const };
    }
  }
  if (!ids.length) return { status: "unavailable" as const };
  let error = false;
  for (const id of ids) {
    const headers = {
      ...common,
      Accept: "application/json",
      Referer: `https://opencode.ai/console/${id}/go`,
      "x-org-id": id,
    };
    try {
      const response = await fetcher(
        "https://opencode.ai/console/api/go/status",
        { headers, redirect: "error", signal },
      );
      if (!response.ok) {
        await response.body?.cancel();
        error = true;
        continue;
      }
      const payload: unknown = JSON.parse(
        await readBoundedText(response, 1_000_000),
      );
      const windows = parseOpenCodeConsoleStatus(payload);
      const noAccess =
        payload === null ||
        (record(payload) && payload.access === null && !("error" in payload));
      if (!windows && !noAccess) continue;
      let balance: number | null = null;
      try {
        const billing = await fetcher(
          "https://opencode.ai/console/api/billing/status",
          {
            headers,
            redirect: "error",
            signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
          },
        );
        if (billing.ok)
          balance = parseOpenCodeBillingBalance(
            JSON.parse(await readBoundedText(billing, 1_000_000)),
          );
        else await billing.body?.cancel();
      } catch {
        /* Billing is optional; retain valid usage windows. */
      }
      if (!windows && balance === null) continue;
      return {
        status: "available" as const,
        ...(windows ? { windows } : {}),
        ...(balance !== null ? { balance } : {}),
      };
    } catch {
      error = true;
    }
  }
  return { status: error ? ("error" as const) : ("unavailable" as const) };
}
