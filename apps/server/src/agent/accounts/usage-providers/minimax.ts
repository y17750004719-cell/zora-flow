// Adapted from stablyai/orca (src/main/rate-limits/providers/minimax/minimax-fetcher.ts @ d79403de), MIT License, Copyright (c) 2026 Lovecast Inc.
// Adapted from stablyai/orca (src/main/rate-limits/providers/minimax/minimax-fetcher-data.ts @ d79403de), MIT License, Copyright (c) 2026 Lovecast Inc.
import { resolveConnectionFetch } from "../../../net/outbound-proxy.js";
import { readBoundedText } from "./http-helpers.js";
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function num(value: unknown): number | null {
  const raw =
    typeof value === "string" ? value.trim().replace(/%$/, "") : value;
  if (raw === "" || (typeof raw !== "string" && typeof raw !== "number"))
    return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : null;
}
function used(remaining: unknown, value: unknown, total: unknown) {
  const r = num(remaining);
  if (r !== null && r >= 0)
    return Math.max(0, Math.min(100, Math.round(100 - r)));
  const u = num(value);
  const t = num(total) ?? 100;
  return u === null || u < 0 || t < 0
    ? null
    : Math.max(0, Math.min(100, Math.round((u / (t || 100)) * 100)));
}
export function parseMiniMaxUsage(
  value: unknown,
  preferredModels: readonly string[] = ["general"],
) {
  if (
    !record(value) ||
    (record(value.base_resp) &&
      value.base_resp.status_code !== undefined &&
      value.base_resp.status_code !== 0) ||
    !Array.isArray(value.model_remains)
  )
    return null;
  const items = value.model_remains.flatMap((item: unknown) => {
    if (!record(item) || typeof item.model_name !== "string") return [];
    const sessionUsed = used(
      item.current_interval_remaining_percent,
      item.current_interval_used_percent,
      item.current_interval_total_percent,
    );
    const end = num(item.end_time);
    const start = num(item.start_time);
    if (sessionUsed === null || start === null || end === null) return [];
    const weeklyUsed = used(
      item.current_weekly_remaining_percent,
      item.current_weekly_used_percent,
      item.current_weekly_total_percent,
    );
    const weeklyEnd = num(item.weekly_end_time);
    const weeklyRemaining = num(item.weekly_remains_time);
    return [
      {
        name: item.model_name,
        session: {
          usedPercent: sessionUsed,
          windowDurationMins: 300,
          resetsAt: end,
        },
        weekly:
          weeklyUsed === null
            ? null
            : {
                usedPercent: weeklyUsed,
                windowDurationMins: 10080,
                resetsAt:
                  weeklyEnd && weeklyEnd > 0
                    ? weeklyEnd
                    : weeklyRemaining !== null && weeklyRemaining >= 0
                      ? Date.now() + weeklyRemaining
                      : null,
              },
      },
    ];
  });
  for (const model of preferredModels) {
    const match = items.find((item) => item.name === model);
    if (match) return match;
  }
  return items.length === 1 ? items[0] : null;
}
export async function fetchMiniMaxUsage(
  cookie: string | null,
  region: "cn" | "overseas",
  fetcher: typeof fetch = resolveConnectionFetch(undefined),
  preferredModels: readonly string[] = ["general"],
) {
  if (
    !cookie ||
    !/(?:^|;)\s*_token=[^;\s]+/.test(cookie) ||
    /[\r\n]/.test(cookie)
  )
    return { status: "unavailable" as const };
  const endpoints =
    region === "cn"
      ? [
          "https://www.minimax.cn/backend/account/token_plan/remains_percent",
          "https://www.minimaxi.com/v1/api/openplatform/coding_plan/remains",
        ]
      : ["https://platform.minimax.io/v1/api/openplatform/coding_plan/remains"];
  for (const url of endpoints) {
    try {
      const origin = new URL(url).origin;
      const referer =
        origin === "https://www.minimax.cn"
          ? "https://platform.minimax.cn/console/usage"
          : origin === "https://www.minimaxi.com"
            ? "https://platform.minimaxi.com/console/usage"
            : `${origin}/console/usage`;
      const group = /(?:^|;)\s*minimax_group_id_v2=([^;]+)/.exec(cookie)?.[1];
      const response = await fetcher(url, {
        headers: {
          Cookie: cookie,
          Accept: "application/json, text/plain, */*",
          Referer: referer,
          "User-Agent": "Mozilla/5.0",
          ...(group ? { "X-Group-Id": group } : {}),
        },
        redirect: "error",
        signal: AbortSignal.timeout(7500),
      });
      if (!response.ok) {
        await response.body?.cancel();
        continue;
      }
      const result = parseMiniMaxUsage(
        JSON.parse(await readBoundedText(response, 128_000)),
        preferredModels,
      );
      if (result) return { status: "available" as const, ...result };
    } catch {
      /* Try the other configured endpoint. */
    }
  }
  return { status: "unavailable" as const };
}
