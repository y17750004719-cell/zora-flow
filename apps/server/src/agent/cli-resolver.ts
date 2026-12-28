// Windows shim escaping adapted from moxystudio/node-cross-spawn (v7.0.6), MIT.
// Copyright (c) 2018 Made With MOXY Lda.
import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, readdir, stat } from "node:fs/promises";
import { extname, posix, win32 } from "node:path";
import { promisify } from "node:util";

export type CliResolverFs = Pick<
  typeof import("node:fs/promises"),
  "access" | "readdir" | "stat"
>;
export type CliResolverOptions = {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  fs?: CliResolverFs;
  execFile?: typeof execFile;
  home?: string;
  pathApi?: typeof import("node:path");
};

const WINDOWS_EXTENSIONS = [".exe", ".cmd", ".bat", ".com"] as const;
const WINDOWS_SHIM_EXTENSIONS = new Set([".cmd", ".bat"]);

function isWindowsPath(path: string, platform: NodeJS.Platform) {
  return platform === "win32" && /^[a-z]:[\\/]/i.test(path);
}

async function fileCandidate(
  path: string,
  platform: NodeJS.Platform,
  fs: CliResolverFs,
) {
  try {
    const info = await fs.stat(path);
    if (!info.isFile()) return undefined;
    if (platform !== "win32") await fs.access(path, constants.X_OK);
    return path;
  } catch {
    return undefined;
  }
}

function windowsPriority(path: string) {
  const ext = extname(path).toLowerCase();
  const index = WINDOWS_EXTENSIONS.indexOf(
    ext as (typeof WINDOWS_EXTENSIONS)[number],
  );
  return index < 0 ? WINDOWS_EXTENSIONS.length : index;
}

async function whereCandidates(
  command: string,
  env: NodeJS.ProcessEnv,
  run: typeof execFile,
) {
  try {
    const { stdout } = await promisify(run)("where.exe", [command], {
      env,
      timeout: 1000,
      windowsHide: true,
    });
    return stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

async function windowsCodexInstallCandidates(
  command: string,
  env: NodeJS.ProcessEnv,
  fs: CliResolverFs,
  pathApi: typeof import("node:path"),
) {
  const local = env.LOCALAPPDATA;
  const user = env.USERPROFILE ?? env.HOME;
  const dirs = [
    env.APPDATA ? pathApi.join(env.APPDATA, "npm") : "",
    local ? pathApi.join(local, "Microsoft", "WinGet", "Links") : "",
    env.PNPM_HOME ?? "",
    env.NPM_CONFIG_PREFIX ? pathApi.join(env.NPM_CONFIG_PREFIX, "") : "",
    local ? pathApi.join(local, "pnpm") : "",
    user ? pathApi.join(user, ".local", "bin") : "",
    user ? pathApi.join(user, ".cargo", "bin") : "",
    user ? pathApi.join(user, "scoop", "shims") : "",
    user ? pathApi.join(user, "Programs") : "",
    local ? pathApi.join(local, "Programs") : "",
    local ? pathApi.join(local, "Microsoft", "WinGet", "Packages") : "",
  ].filter(Boolean);
  const candidates = dirs.flatMap((dir) =>
    WINDOWS_EXTENSIONS.map((ext) => pathApi.join(dir, `${command}${ext}`)),
  );
  if (local) {
    const root = pathApi.join(local, "OpenAI", "Codex", "bin");
    if (command === "codex") {
      const entries = await fs
        .readdir(root, { withFileTypes: true })
        .catch(() => []);
      const paths = entries
        .filter((entry) => entry.isDirectory())
        .map((entry) => pathApi.join(root, entry.name, "codex.exe"));
      const versions = await Promise.all(
        paths.map(async (path) => {
          const [file, directory] = await Promise.all([
            fs.stat(path).catch(() => undefined),
            fs.stat(pathApi.dirname(path)).catch(() => undefined),
          ]);
          return file?.isFile() && directory
            ? { path, mtimeMs: directory.mtimeMs }
            : undefined;
        }),
      );
      candidates.unshift(
        ...versions
          .filter((entry) => entry !== undefined)
          .sort((a, b) => b.mtimeMs - a.mtimeMs)
          .map(({ path }) => path),
        pathApi.join(root, "codex.exe"),
      );
    }
    const winget = pathApi.join(local, "Microsoft", "WinGet", "Packages");
    try {
      for (const entry of await fs.readdir(winget, { withFileTypes: true })) {
        if (entry.isDirectory()) {
          candidates.push(
            pathApi.join(winget, entry.name, "bin", `${command}.exe`),
            pathApi.join(winget, entry.name, `${command}.exe`),
          );
        }
      }
    } catch {}
  }
  return candidates;
}

/** Resolve a CLI consistently for runner probes and the agent detector. */
export async function resolveCliBinary(
  command: string,
  configured: string | undefined,
  options: CliResolverOptions = {},
): Promise<string | undefined> {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const fs = options.fs ?? { access, readdir, stat };
  const run = options.execFile ?? execFile;
  const pathApi = options.pathApi ?? (platform === "win32" ? win32 : posix);
  if (configured) {
    if (!pathApi.isAbsolute(configured) && !isWindowsPath(configured, platform))
      return undefined;
    if (
      platform === "win32" &&
      !WINDOWS_EXTENSIONS.includes(
        pathApi
          .extname(configured)
          .toLowerCase() as (typeof WINDOWS_EXTENSIONS)[number],
      )
    )
      return undefined;
    return fileCandidate(configured, platform, fs);
  }
  const found: string[] = [];
  const pathDirs = (env.PATH ?? env.Path ?? "")
    .split(platform === "win32" ? ";" : ":")
    .map((dir) => dir.replace(/^"(.*)"$/, "$1"))
    .filter(pathApi.isAbsolute);
  if (platform === "win32") {
    const configuredExtensions = (
      env.PATHEXT ??
      env.Pathext ??
      WINDOWS_EXTENSIONS.join(";")
    )
      .toLowerCase()
      .split(";")
      .filter((ext) => WINDOWS_EXTENSIONS.some((known) => known === ext));
    const extensions = configuredExtensions.length
      ? configuredExtensions
      : [...WINDOWS_EXTENSIONS];
    found.push(
      ...(await whereCandidates(command, env, run)).filter((path) => {
        const ext = extname(path).toLowerCase();
        return pathApi.isAbsolute(path) && extensions.includes(ext);
      }),
    );
    found.push(
      ...pathDirs.flatMap((dir) =>
        extensions.map((ext) => pathApi.join(dir, `${command}${ext}`)),
      ),
    );
    found.sort((a, b) => windowsPriority(a) - windowsPriority(b));
    found.push(
      ...(await windowsCodexInstallCandidates(command, env, fs, pathApi)),
    );
  } else {
    try {
      const { stdout } = await promisify(run)("which", [command], {
        env,
        timeout: 1000,
      });
      const first = stdout.trim().split(/\r?\n/)[0];
      if (first) found.push(first);
    } catch {}
    found.push(...pathDirs.map((dir) => pathApi.join(dir, command)));
    const home = options.home ?? env.HOME ?? "";
    found.push(
      pathApi.join(home, ".local", "bin", command),
      `/opt/homebrew/bin/${command}`,
      `/usr/local/bin/${command}`,
    );
  }
  const valid: string[] = [];
  for (const candidate of found) {
    const path = await fileCandidate(
      isWindowsPath(candidate, platform)
        ? candidate
        : pathApi.resolve(candidate),
      platform,
      fs,
    );
    if (path && !valid.includes(path)) valid.push(path);
  }
  return valid[0];
}

export function spawnCliCommand(
  command: string,
  args: readonly string[],
  platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
) {
  if (
    platform !== "win32" ||
    !WINDOWS_SHIM_EXTENSIONS.has(win32.extname(command).toLowerCase())
  )
    return { command, args: [...args], windowsVerbatimArguments: false };

  if ([command, ...args].some((value) => /[\r\n\0]/.test(value)))
    throw new Error("Invalid Windows batch argument.");
  const escapeMeta = (value: string) =>
    value.replace(/[()[\]%!^"`<>&|;, *?]/g, "^$&");
  const escapeArg = (value: string) => {
    const quoted = `"${value.replace(/(?=(\\+?)?)\1"/g, '$1$1\\"').replace(/(?=(\\+?)?)\1$/g, "$1$1")}"`;
    const escaped = escapeMeta(quoted);
    // npm/pnpm shims forward arguments through a second cmd parsing pass.
    return escapeMeta(escaped);
  };
  return {
    command:
      env.ComSpec ??
      env.COMSPEC ??
      win32.join(
        env.SystemRoot ?? env.SYSTEMROOT ?? "C:\\Windows",
        "System32",
        "cmd.exe",
      ),
    args: [
      "/d",
      "/s",
      "/v:off",
      "/c",
      `"${[escapeMeta(win32.normalize(command)), ...args.map(escapeArg)].join(" ")}"`,
    ],
    windowsVerbatimArguments: true,
  };
}
