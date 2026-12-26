// Adapted from stablyai/orca src/main/rate-limits/providers/claude/claude-settings-proxy.ts
// MIT License, Copyright (c) 2026 Lovecast Inc. (commit d79403de).
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { type ProviderProxyConfig, validateProxyUrl } from "@zora/shared";

const proxyKeys = [
  "https_proxy",
  "HTTPS_PROXY",
  "http_proxy",
  "HTTP_PROXY",
] as const;
function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
/** Reject ambiguous bypass rules rather than leak a token. */
export function parseClaudeAccountProxy(
  settings: unknown,
): ProviderProxyConfig | undefined {
  if (!isRecord(settings)) throw new Error("Invalid Claude settings");
  if (settings.env === undefined) return undefined;
  if (!isRecord(settings.env))
    throw new Error("Invalid Claude settings environment");
  const env = settings.env;
  const names = [...proxyKeys, "no_proxy", "NO_PROXY"];
  if (!names.some((name) => Object.hasOwn(env, name))) return undefined;
  if (
    names.some(
      (name) => env[name] !== undefined && typeof env[name] !== "string",
    )
  )
    throw new Error("Invalid Claude proxy settings");
  const proxy = proxyKeys
    .map((name) => env[name])
    .find((value) => typeof value === "string" && value.trim());
  if (typeof proxy !== "string")
    throw new Error("Ambiguous Claude proxy override");
  const url = validateProxyUrl(proxy);
  const bypass = [env.no_proxy, env.NO_PROXY]
    .filter((v): v is string => typeof v === "string")
    .join(",");
  for (const rule of bypass.split(/[\s,]+/).filter(Boolean)) {
    const normalized = rule.toLowerCase();
    if (
      normalized === "*" ||
      normalized === "api.anthropic.com" ||
      normalized === "anthropic.com" ||
      normalized === ".anthropic.com" ||
      normalized === "*.anthropic.com" ||
      normalized === "api.anthropic.com:443"
    )
      return { mode: "direct" };
    // A CIDR, wildcard or port form is not reliably interpreted here: fail closed.
    if (/[*/:]/.test(normalized))
      throw new Error("Unsupported Claude proxy bypass rule");
  }
  return { mode: "custom", url };
}
async function readSettings(path: string): Promise<Record<string, unknown>> {
  let handle: Awaited<ReturnType<typeof open>>;
  try {
    handle = await open(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new Error("Unable to read Claude settings");
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > 128_000)
      throw new Error("Invalid Claude settings");
    const settings: unknown = JSON.parse(
      (await handle.readFile("utf8")).replace(/^\uFEFF/, ""),
    );
    if (
      !isRecord(settings) ||
      (settings.env !== undefined && !isRecord(settings.env))
    )
      throw new Error("Invalid Claude settings");
    return (settings.env ?? {}) as Record<string, unknown>;
  } finally {
    await handle.close();
  }
}
export async function readClaudeAccountProxy(
  configDir: string,
  managedSettingsPath = process.platform === "darwin"
    ? "/Library/Application Support/ClaudeCode/managed-settings.json"
    : process.platform === "win32"
      ? join(
          process.env.PROGRAMFILES || "C:\\Program Files",
          "ClaudeCode",
          "managed-settings.json",
        )
      : "/etc/claude-code/managed-settings.json",
  platform: NodeJS.Platform = process.platform,
): Promise<ProviderProxyConfig | undefined> {
  const [local, managed] = await Promise.all([
    readSettings(join(configDir, "settings.json")),
    readSettings(managedSettingsPath),
  ]);
  const merged: Record<string, unknown> = {};
  for (const layer of [local, managed]) {
    for (const [key, value] of Object.entries(layer)) {
      const lower = key.toLowerCase();
      const normalized =
        platform === "win32" &&
        ["https_proxy", "http_proxy", "no_proxy"].includes(lower)
          ? lower
          : key;
      merged[normalized] = value;
    }
  }
  return parseClaudeAccountProxy({ env: merged });
}
