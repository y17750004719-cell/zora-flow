// Adapted from stablyai/orca src/main/rate-limits/providers/copilot/copilot-cli-config.ts
// MIT License, Copyright (c) 2026 Lovecast Inc. (commit d79403de).
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { type ParseError, parse } from "jsonc-parser";

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
async function readJson(path: string): Promise<unknown> {
  try {
    const file = await open(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > 512_000) return null;
      const errors: ParseError[] = [];
      const value: unknown = parse(await file.readFile("utf8"), errors, {
        allowTrailingComma: true,
      });
      return errors.length ? null : value;
    } finally {
      await file.close();
    }
  } catch {
    return null;
  }
}
export async function readCopilotCache(options: {
  configPaths: string[];
  cachePaths: string[];
  now?: number;
}) {
  let login: string | undefined;
  let host = "github.com";
  for (const path of options.configPaths) {
    const config = await readJson(path);
    if (!record(config)) continue;
    const users = config.loggedInUsers ?? config.logged_in_users;
    const user =
      config.lastLoggedInUser ?? (Array.isArray(users) ? users[0] : undefined);
    if (!record(user) || typeof user.login !== "string" || !user.login.trim())
      continue;
    login = user.login.trim().toLowerCase();
    if (typeof user.host === "string") {
      try {
        host = new URL(
          user.host.includes("://") ? user.host : `https://${user.host}`,
        ).hostname.toLowerCase();
      } catch {
        return null;
      }
    }
    break;
  }
  // Do not infer an account from an ambiguous cache.
  if (!login) return null;
  const now = options.now ?? Date.now();
  let latest: { at: number; response: Record<string, unknown> } | null = null;
  for (const path of options.cachePaths) {
    const cache = await readJson(path);
    if (!record(cache) || !record(cache.copilotUserCache)) continue;
    for (const entry of Object.values(cache.copilotUserCache)) {
      if (
        !record(entry) ||
        !record(entry.response) ||
        typeof entry.retrievedAt !== "string"
      )
        continue;
      const response = entry.response;
      if (
        typeof response.login !== "string" ||
        response.login.trim().toLowerCase() !== login
      )
        continue;
      const endpoint = record(response.endpoints)
        ? response.endpoints.api
        : undefined;
      if (typeof endpoint === "string") {
        let apiHost: string;
        try {
          apiHost = new URL(endpoint).hostname.toLowerCase();
        } catch {
          continue;
        }
        if (
          host === "github.com"
            ? !["github.com", "githubcopilot.com"].some(
                (h) => apiHost === h || apiHost.endsWith(`.${h}`),
              )
            : !(apiHost === host || apiHost.endsWith(`.${host}`))
        )
          continue;
      }
      const at = Date.parse(entry.retrievedAt);
      const reset =
        typeof response.quota_reset_date_utc === "string"
          ? response.quota_reset_date_utc
          : response.quota_reset_date;
      const resetAt =
        typeof reset === "string" ? Date.parse(reset) : Number.NaN;
      if (
        !Number.isFinite(at) ||
        at > now ||
        now - at > 7 * 86400_000 ||
        (Number.isFinite(resetAt) && resetAt <= now)
      )
        continue;
      if (!latest || at > latest.at) latest = { at, response };
    }
  }
  return {
    login,
    host,
    response: latest?.response ?? null,
    retrievedAt: latest?.at ?? null,
  };
}
export function defaultCopilotPaths(
  env = process.env,
  home = homedir(),
  platform = process.platform,
) {
  const root = env.COPILOT_HOME?.trim();
  const configured = root && isAbsolute(root) ? root : undefined;
  const configPaths = configured
    ? [join(configured, "config.json")]
    : [join(home, ".copilot", "config.json")];
  if (
    !configured &&
    platform === "linux" &&
    env.XDG_CONFIG_HOME &&
    isAbsolute(env.XDG_CONFIG_HOME)
  )
    configPaths.push(join(env.XDG_CONFIG_HOME, "copilot", "config.json"));
  const cachePaths = configured
    ? [join(configured, "copilot-user-cache.json")]
    : [];
  const cacheRoot =
    platform === "darwin"
      ? join(home, "Library", "Caches")
      : platform === "win32"
        ? env.LOCALAPPDATA || join(home, "AppData", "Local")
        : env.XDG_CACHE_HOME && isAbsolute(env.XDG_CACHE_HOME)
          ? env.XDG_CACHE_HOME
          : join(home, ".cache");
  cachePaths.push(join(cacheRoot, "copilot", "copilot-user-cache.json"));
  return { configPaths, cachePaths };
}
