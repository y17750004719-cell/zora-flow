// Adapted from stablyai/orca (src/main/rate-limits/providers/copilot/copilot-fetcher.ts @ d79403de), MIT License, Copyright (c) 2026 Lovecast Inc.
// Adapted from stablyai/orca (src/main/rate-limits/providers/copilot/copilot-usage-mapping.ts @ d79403de), MIT License, Copyright (c) 2026 Lovecast Inc.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { defaultCopilotPaths, readCopilotCache } from "./copilot-cache.js";
const exec = promisify(execFile);
type Run = (host?: string) => Promise<string>;
const defaultRun: Run = async (host = "github.com") =>
  (
    await exec("gh", ["api", "--hostname", host, "/copilot_internal/user"], {
      env: (() => {
        const {
          CODEX_HOME: _codex,
          CLAUDE_CONFIG_DIR: _claude,
          ...env
        } = process.env;
        return env;
      })(),
      timeout: 15_000,
      maxBuffer: 512 * 1024,
      windowsHide: true,
    })
  ).stdout;
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
export function parseCopilotUsage(value: unknown) {
  if (!record(value) || !record(value.quota_snapshots)) return null;
  const parsed =
    typeof value.quota_reset_date_utc === "string"
      ? Date.parse(value.quota_reset_date_utc)
      : typeof value.quota_reset_date === "string"
        ? Date.parse(value.quota_reset_date)
        : Number.NaN;
  const resetsAt = Number.isFinite(parsed) ? parsed : null;
  const buckets = ["premium_interactions", "chat", "completions"].flatMap(
    (name) => {
      const quota = (value.quota_snapshots as Record<string, unknown>)[name];
      if (!record(quota)) return [];
      let used: number;
      if (
        name === "premium_interactions" &&
        quota.unlimited === true &&
        quota.has_quota === false
      )
        used = 100;
      else if (quota.unlimited === true) used = 0;
      else if (quota.entitlement === 0) return [];
      else if (typeof quota.percent_remaining === "number")
        used = 100 - quota.percent_remaining;
      else if (
        typeof quota.entitlement === "number" &&
        quota.entitlement > 0 &&
        typeof quota.remaining === "number"
      )
        used =
          ((quota.entitlement - quota.remaining) / quota.entitlement) * 100;
      else return [];
      if (!Number.isFinite(used)) return [];
      return [
        {
          name,
          usedPercent: Math.round(Math.max(0, Math.min(100, used)) * 10) / 10,
          windowDurationMins: 43200,
          resetsAt,
        },
      ];
    },
  );
  return buckets.length ? { buckets } : null;
}
export async function fetchCopilotUsage(
  run: Run = defaultRun,
  readCache = () => readCopilotCache(defaultCopilotPaths()),
) {
  const cache = await readCache().catch(() => null);
  if (!cache) return { status: "unavailable" as const };
  try {
    const response: unknown = JSON.parse(await run(cache?.host));
    const sameAccount =
      record(response) &&
      typeof response.login === "string" &&
      response.login.trim().toLowerCase() === cache.login;
    const value = parseCopilotUsage(sameAccount ? response : cache?.response);
    return value
      ? {
          status: "available" as const,
          ...value,
          cachedAt: sameAccount ? null : cache.retrievedAt,
        }
      : { status: "unavailable" as const };
  } catch {
    const value = parseCopilotUsage(cache?.response);
    return value
      ? { status: "available" as const, ...value, cachedAt: cache.retrievedAt }
      : { status: "unavailable" as const };
  }
}
