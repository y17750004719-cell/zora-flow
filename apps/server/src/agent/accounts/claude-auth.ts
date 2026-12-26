// Adapted from stablyai/orca (src/main/claude-accounts/sign-in/claude-account-folder.ts @ d79403de), MIT License, Copyright (c) 2026 Lovecast Inc.
// Adapted from stablyai/orca (src/main/claude-accounts/sign-in/claude-command-process.ts @ d79403de), MIT License, Copyright (c) 2026 Lovecast Inc.
import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { open, rm } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  getManagedAccountDirectory,
  resolveAccountEnv,
} from "./account-dirs.js";
const exec = promisify(execFile);
export async function readManagedClaudeApiKey(
  managedHome: string,
): Promise<string | null> {
  try {
    const handle = await open(
      join(managedHome, "api-key"),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size === 0 || info.size > 8192) return null;
      return await handle.readFile("utf8");
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}
export function claudeAuthEnv(
  env: NodeJS.ProcessEnv,
  managedHome?: string,
): NodeJS.ProcessEnv {
  const allowed: NodeJS.ProcessEnv = {};
  for (const key of [
    "PATH",
    "HOME",
    "USER",
    "LOGNAME",
    "LANG",
    "LC_ALL",
    "LC_CTYPE",
    "SYSTEMROOT",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
    "NO_PROXY",
    "http_proxy",
    "https_proxy",
    "all_proxy",
    "no_proxy",
  ])
    if (env[key] !== undefined) allowed[key] = env[key];
  const result = resolveAccountEnv(allowed, "claude", managedHome);
  if (managedHome) result.HOME = managedHome;
  return result;
}
type Run = (args: string[], env: NodeJS.ProcessEnv) => Promise<string>;
export async function resolveClaudeRuntimeEnv(
  env: NodeJS.ProcessEnv,
  managedHome?: string,
) {
  const result = resolveAccountEnv(env, "claude", managedHome);
  if (managedHome) {
    result.HOME = managedHome;
    result.ANTHROPIC_API_KEY = undefined;
    const key = await readManagedClaudeApiKey(managedHome);
    if (key) result.ANTHROPIC_API_KEY = key;
  }
  return result;
}
const defaultRun: Run = async (args, env) =>
  (
    await exec("claude", args, {
      env,
      timeout: 10_000,
      maxBuffer: 128 * 1024,
      windowsHide: true,
    })
  ).stdout;
export async function readClaudeAuthStatus(
  managedHome?: string,
  run: Run = defaultRun,
) {
  try {
    if (managedHome && (await readManagedClaudeApiKey(managedHome)))
      return { loggedIn: true, authMode: "apiKey" };
    const value: unknown = JSON.parse(
      await run(
        ["auth", "status", "--json"],
        claudeAuthEnv(process.env, managedHome),
      ),
    );
    if (!value || typeof value !== "object") return { loggedIn: false };
    const status = value as {
      loggedIn?: unknown;
      email?: unknown;
      authMethod?: unknown;
      subscriptionType?: unknown;
    };
    return {
      loggedIn: status.loggedIn === true,
      ...(typeof status.email === "string" ? { email: status.email } : {}),
      ...(typeof status.authMethod === "string"
        ? { authMode: status.authMethod }
        : {}),
      ...(typeof status.subscriptionType === "string"
        ? { planType: status.subscriptionType }
        : {}),
    };
  } catch {
    return { loggedIn: false };
  }
}
export async function logoutManagedClaude(
  dataRoot: string,
  accountId: string,
  run: Run = defaultRun,
) {
  const managedHome = await getManagedAccountDirectory(
    dataRoot,
    "claude",
    accountId,
  );
  await run(["auth", "logout"], claudeAuthEnv(process.env, managedHome));
  await rm(join(managedHome, "api-key"), { force: true });
}
