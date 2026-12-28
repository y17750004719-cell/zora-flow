import { chmod, mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { CodexRunnerConfig } from "@zora/shared";

import { validateAgentRunnerWorkspace as validateCodexWorkspaceDir } from "../../../config/runtime-agent-runner-config.js";
import { structuredLogger } from "../../../utils/structured-logger.js";
import {
  listUserCodexMcpServerNames,
  listUserCodexProviderEnvKeys,
} from "./config-toml.js";

export {
  listUserCodexMcpServerNames,
  listUserCodexProviderEnvKeys,
  validateCodexWorkspaceDir,
};

export type CodexPermissionModeInput = "inherit" | "safe" | "workspace";

export type CodexSpawnPermissionConfig = Omit<
  CodexRunnerConfig,
  "permissionMode"
> & {
  permissionMode?: CodexPermissionModeInput | undefined;
};

export type BuildCodexSpawnSpecOptions = {
  allowNativeImageGeneration?: boolean | undefined;
  effectivePermissionMode?: "safe" | "workspace" | undefined;
  globalPermissionMode?: "safe" | "workspace" | undefined;
};

/**
 * Resolve a runner permission override (`inherit | safe | workspace`) to an
 * effective sandbox mode. Defaults to read-only `"safe"` whenever unset or
 * `"inherit"` without a `"workspace"` global override.
 */
export function resolveCodexEffectivePermissionMode(
  permissionMode: CodexPermissionModeInput | undefined,
  globalPermissionMode: "safe" | "workspace" = "safe",
): "safe" | "workspace" {
  if (permissionMode === "workspace") return "workspace";
  if (permissionMode === "safe") return "safe";
  return globalPermissionMode === "workspace" ? "workspace" : "safe";
}

const VALID_ENV_VAR_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

const BLOCKED_PROVIDER_ENV_PREFIXES = [
  "ZORA_",
  "LOOMIC_",
  "DATABASE_",
  "DB_",
  "POSTGRES_",
  "SQLITE_",
  "SUPABASE_",
  "SESSION_",
  "JWT_",
  "COOKIE_",
  "NEXTAUTH_",
  "WORKER_",
  "LD_",
  "DYLD_",
  "NODE_",
  "NPM_",
  "PNPM_",
  "ELECTRON_",
  "SSH_",
  "AWS_",
  "GOOGLE_APPLICATION_",
] as const;

const BLOCKED_PROVIDER_ENV_EXACT = new Set([
  "CODEX_HOME",
  "CLAUDE_CONFIG_DIR",
  "HOME",
  "PATH",
  "SHELL",
  "PWD",
  "TMPDIR",
  "TEMP",
  "TMP",
  "USER",
  "LOGNAME",
  "PORT",
  "HOST",
  "SECRET",
  "ADMIN_TOKEN",
  "ADMIN_CLEANUP_TOKEN",
]);

function isAllowedCodexProviderEnvKey(key: string): boolean {
  if (!VALID_ENV_VAR_NAME.test(key)) return false;
  const upper = key.toUpperCase();
  if (BLOCKED_PROVIDER_ENV_EXACT.has(upper)) return false;
  return !BLOCKED_PROVIDER_ENV_PREFIXES.some((prefix) =>
    upper.startsWith(prefix),
  );
}

export function buildSanitizedCodexEnv(
  mcpToken?: string,
  managedHome?: string,
  extraProviderEnvKeys?: readonly string[],
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of [
    "PATH",
    "HOME",
    "USERPROFILE",
    "LOCALAPPDATA",
    "APPDATA",
    "PATHEXT",
    "ComSpec",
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
  ] as const) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  if (extraProviderEnvKeys?.length) {
    for (const key of extraProviderEnvKeys) {
      if (!isAllowedCodexProviderEnvKey(key)) {
        structuredLogger.warn("codex_provider_env_key_blocked", { key });
        continue;
      }
      if (process.env[key] !== undefined && env[key] === undefined) {
        env[key] = process.env[key];
      }
    }
  }
  if (!env.HOME && env.USERPROFILE) env.HOME = env.USERPROFILE;
  if (mcpToken) env.ZORA_MCP_TOKEN = mcpToken;
  if (managedHome) {
    env.CODEX_HOME = managedHome;
    env.HOME = managedHome;
  }
  return env;
}

export async function cleanupCodexTempDir(
  path: string,
  remove: typeof rm = rm,
  warn: (code: string) => void = (code) =>
    structuredLogger.warn("codex_temp_cleanup_failed", { code }),
) {
  try {
    await remove(path, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 120,
    });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EBUSY" || code === "EPERM" || code === "ENOENT") {
      warn(code);
      return;
    }
    throw error;
  }
}

export async function buildCodexSpawnSpec(
  config: CodexSpawnPermissionConfig,
  dataRoot: string,
  canvas?: { url: string; token: string },
  managedHome?: string,
  options?: BuildCodexSpawnSpecOptions,
) {
  const effectiveMode =
    options?.effectivePermissionMode ??
    resolveCodexEffectivePermissionMode(
      config.permissionMode,
      options?.globalPermissionMode ?? "safe",
    );
  const safe = effectiveMode !== "workspace";
  const codexHome = managedHome ?? join(homedir(), ".codex");
  const extraProviderEnvKeys = await listUserCodexProviderEnvKeys(codexHome);
  const env = buildSanitizedCodexEnv(
    canvas?.token,
    managedHome,
    extraProviderEnvKeys,
  );
  const args = ["app-server", "--listen", "stdio://", "--disable", "apps"];
  if (options?.allowNativeImageGeneration === false)
    args.push("--disable", "image_generation");
  if (safe) args.push("--disable", "shell_tool", "--disable", "unified_exec");
  const sandbox = safe ? "read-only" : "workspace-write";
  args.push(
    "-c",
    `sandbox_mode="${sandbox}"`,
    "-c",
    'approval_policy="never"',
    "-c",
    'web_search="live"',
  );
  args.push("-c", "mcp_servers={}");
  const serverNames = new Set(await listUserCodexMcpServerNames(codexHome));
  const disabledServers = [...serverNames].map(
    (name) => `${JSON.stringify(name)}={enabled=false}`,
  );
  // Codex 0.180 merges tables. Inline keys avoid its dotted override parser.
  if (disabledServers.length)
    args.push("-c", `mcp_servers={${disabledServers.join(",")}}`);
  let canvasServerName = "zora_canvas";
  if (canvas) {
    // A new key keeps user transport fields out of the Canvas configuration.
    for (let suffix = 2; serverNames.has(canvasServerName); suffix++)
      canvasServerName = `zora_canvas_${suffix}`;
    const key = `mcp_servers.${canvasServerName}`;
    args.push(
      "-c",
      `${key}.enabled=true`,
      "-c",
      `${key}.tool_timeout_sec=660`,
      "-c",
      `${key}.url=${JSON.stringify(canvas.url)}`,
      "-c",
      `${key}.bearer_token_env_var="ZORA_MCP_TOKEN"`,
    );
  }
  let cwd: string;
  let cleanup = async () => {};
  if (safe) {
    const parent = join(await realpath(dataRoot), "tmp", "codex-safe-cwd");
    await mkdir(parent, { recursive: true, mode: 0o700 });
    if ((await realpath(parent)) !== parent)
      throw new Error("Codex 临时目录不能使用符号链接。");
    cwd = await mkdtemp(join(parent, "run-"));
    cleanup = () => cleanupCodexTempDir(cwd);
    try {
      await chmod(cwd, 0o500);
    } catch (error) {
      await cleanup();
      throw error;
    }
  } else {
    cwd = await validateCodexWorkspaceDir(config.workspaceDir ?? "", dataRoot);
  }
  const sandboxPolicy = safe
    ? ({ type: "readOnly", networkAccess: false } as const)
    : ({
        type: "workspaceWrite",
        writableRoots: [cwd],
        networkAccess: false,
        excludeTmpdirEnvVar: true,
        excludeSlashTmp: true,
      } as const);
  return { args, env, cwd, sandbox, sandboxPolicy, cleanup, canvasServerName };
}
