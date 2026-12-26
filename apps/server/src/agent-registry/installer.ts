import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
} from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { promisify } from "node:util";
import {
  type AgentCatalogItem,
  type AgentConfig,
  agentEngineIdSchema,
} from "@zora/shared";
import type { RuntimeAgentRunnerConfigStore } from "../config/runtime-agent-runner-config.js";
import { extractDistribution } from "./install-archive.js";
import {
  downloadDistribution,
  fetchSidecarChecksum,
} from "./install-download.js";

const runFile = promisify(execFile);
type Exec = (
  file: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv },
) => Promise<unknown>;
type Open = (url: string) => Promise<Response>;
const defaultExec: Exec = async (file, args, options) =>
  runFile(file, args, {
    ...options,
    timeout: 300_000,
    maxBuffer: 1024 * 1024,
    windowsHide: true,
  });
const inside = (base: string, path: string) => {
  const rel = relative(base, path);
  return (
    Boolean(rel) &&
    !isAbsolute(rel) &&
    rel !== ".." &&
    !rel.startsWith(`..${sep}`)
  );
};
function safeId(id: string) {
  if (
    !agentEngineIdSchema.safeParse(id).success ||
    id === "builtin" ||
    id === "codex"
  )
    throw new Error("Invalid managed agent");
  return id;
}
export function platformKey(): string {
  const platform =
    process.platform === "darwin"
      ? "darwin"
      : process.platform === "linux"
        ? "linux"
        : process.platform === "win32"
          ? "windows"
          : "unsupported";
  const arch =
    process.arch === "arm64"
      ? "aarch64"
      : process.arch === "x64"
        ? "x86_64"
        : "unsupported";
  const header = (
    process.report?.getReport() as
      | { header?: Record<string, unknown> }
      | undefined
  )?.header;
  const musl =
    platform === "linux" && header && !("glibcVersionRuntime" in header)
      ? "-musl"
      : "";
  return `${platform}-${arch}${musl}`;
}
function packageName(value: string, type: "npx" | "uvx") {
  const expression =
    type === "npx"
      ? /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*(?:@[a-z0-9][a-z0-9.+_-]*)?$/i
      : /^[a-z0-9][a-z0-9._-]*(?:==[a-z0-9][a-z0-9.+_-]*)?$/i;
  if (!expression.test(value) || value.length > 214)
    throw new Error("Invalid registry package");
  if (type === "uvx") return value.split("==")[0] ?? "";
  return value.startsWith("@")
    ? value.replace(/@[^/@]+$/, "")
    : (value.split("@")[0] ?? "");
}
async function safeDirectory(path: string) {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink())
    throw new Error("Invalid managed runtime directory");
}
async function checkedExecutable(root: string, path: string) {
  const actual = await realpath(path);
  if (!inside(await realpath(root), actual) || !(await stat(actual)).isFile())
    throw new Error("Managed executable escapes runtime");
  return path;
}
async function installPackage(
  stage: string,
  type: "npx" | "uvx",
  pkg: string,
  exec: Exec,
) {
  const name = packageName(pkg, type);
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH ?? "",
    HOME: stage,
    TMPDIR: stage,
    XDG_CONFIG_HOME: join(stage, "xdg-config"),
    XDG_CACHE_HOME: join(stage, "xdg-cache"),
    XDG_DATA_HOME: join(stage, "xdg-data"),
    npm_config_cache: join(stage, "npm-cache"),
    npm_config_userconfig: join(stage, "npmrc"),
    npm_config_globalconfig: join(stage, "npmrc-global"),
    UV_CACHE_DIR: join(stage, "uv-cache"),
    UV_TOOL_DIR: join(stage, "uv-tools"),
    UV_TOOL_BIN_DIR: join(stage, "bin"),
    UV_PYTHON_PREFERENCE: "only-system",
    ...(process.env.SYSTEMROOT ? { SYSTEMROOT: process.env.SYSTEMROOT } : {}),
  };
  if (type === "npx") {
    await exec(
      "npm",
      [
        "install",
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        "--prefix",
        stage,
        "--",
        pkg,
      ],
      { cwd: stage, env },
    );
    const manifest = JSON.parse(
      await readFile(join(stage, "node_modules", name, "package.json"), "utf8"),
    ) as { bin?: string | Record<string, string> };
    const bins =
      typeof manifest.bin === "string"
        ? [name.split("/").at(-1) ?? name]
        : Object.keys(manifest.bin ?? {});
    const preferred = name.split("/").at(-1) ?? name;
    const command =
      bins.length === 1
        ? bins[0]
        : bins.includes(preferred)
          ? preferred
          : undefined;
    if (!command || !/^[a-zA-Z0-9._-]+$/.test(command))
      throw new Error("Package executable is ambiguous");
    return checkedExecutable(
      stage,
      join(
        stage,
        "node_modules",
        ".bin",
        process.platform === "win32" ? `${command}.cmd` : command,
      ),
    );
  }
  await exec(
    "uv",
    [
      "tool",
      "install",
      "--no-config",
      "--no-build",
      "--no-python-downloads",
      "--",
      pkg,
    ],
    { cwd: stage, env },
  );
  const commands = await readdir(join(stage, "bin"));
  const preferred = commands.find(
    (entry) => entry === name || entry === `${name}.exe`,
  );
  const command = commands.length === 1 ? commands[0] : preferred;
  if (!command || !/^[a-zA-Z0-9._-]+$/.test(command))
    throw new Error("Package executable is ambiguous");
  return checkedExecutable(stage, join(stage, "bin", command));
}

export function createAgentInstaller(
  dataRoot: string,
  options: {
    getCatalog: () => Promise<readonly AgentCatalogItem[]>;
    store: RuntimeAgentRunnerConfigStore;
    open?: Open;
    exec?: Exec;
    platform?: string;
    now?: () => Date;
  },
) {
  const queues = new Map<string, Promise<unknown>>();
  const progress = new Map<
    string,
    {
      status: "pending" | "installing" | "completed" | "failed";
      message?: string;
    }
  >();
  async function roots(id: string) {
    safeId(id);
    const data = await realpath(dataRoot);
    const runtime = join(data, "agent-runtimes");
    await safeDirectory(runtime);
    if ((await realpath(runtime)) !== runtime)
      throw new Error("Runtime root is a symlink");
    return { runtime, agent: join(runtime, id) };
  }
  function serial<T>(id: string, action: () => Promise<T>): Promise<T> {
    const prior = queues.get(id) ?? Promise.resolve();
    const result = prior.catch(() => undefined).then(action);
    queues.set(id, result);
    void result
      .finally(() => {
        if (queues.get(id) === result) queues.delete(id);
      })
      .catch(() => undefined);
    return result;
  }
  const install = (id: string) =>
    serial(id, async () => {
      safeId(id);
      progress.set(id, { status: "installing" });
      let stage: string | undefined;
      try {
        const entry = (await options.getCatalog()).find(
          (item) => item.id === id,
        );
        if (!entry) throw new Error("Agent not in Registry");
        const { agent } = await roots(id);
        await safeDirectory(agent);
        if ((await realpath(agent)) !== agent)
          throw new Error("Runtime directory is a symlink");
        const versions = join(agent, "versions");
        await safeDirectory(versions);
        if ((await realpath(versions)) !== versions)
          throw new Error("Versions directory is a symlink");
        stage = join(versions, `v-${randomUUID()}`);
        await mkdir(stage, { mode: 0o700 });
        const dist = entry.distribution;
        const platform = options.platform ?? platformKey();
        const binary = dist.binary?.[platform];
        let executablePath: string;
        let args: string[] | undefined;
        let distributionType: "binary" | "npx" | "uvx";
        let verified = false;
        if (binary) {
          distributionType = "binary";
          const archive = join(stage, ".download");
          const checksum =
            binary.sha256 ??
            (await fetchSidecarChecksum(binary.archive, options.open));
          verified = (
            await downloadDistribution(
              binary.archive,
              archive,
              checksum,
              options.open ? { open: options.open } : {},
            )
          ).verified;
          executablePath = await extractDistribution(
            archive,
            binary.archive,
            join(stage, "files"),
            binary.cmd,
          );
          await rm(archive, { force: true });
          args = binary.args;
        } else {
          const choice = dist.npx
            ? { type: "npx" as const, value: dist.npx }
            : dist.uvx
              ? { type: "uvx" as const, value: dist.uvx }
              : undefined;
          if (!choice) throw new Error("No compatible distribution");
          distributionType = choice.type;
          executablePath = await installPackage(
            stage,
            choice.type,
            choice.value.package,
            options.exec ?? defaultExec,
          );
          args = choice.value.args;
        }
        await checkedExecutable(stage, executablePath);
        const install: NonNullable<AgentConfig["managedInstall"]> = {
          version: entry.version,
          distributionType,
          executablePath,
          ...(args ? { args } : {}),
          installedAt: (options.now?.() ?? new Date()).toISOString(),
        };
        await options.store.setManagedInstall(id, install);
        progress.set(id, { status: "completed" });
        return { ...install, checksumVerified: verified };
      } catch (error) {
        if (stage) await rm(stage, { recursive: true, force: true });
        progress.set(id, { status: "failed", message: "安装失败" });
        throw error;
      }
    });
  return {
    install,
    update: install,
    getInstallStatus: (id: string) => progress.get(safeId(id)) ?? null,
    uninstall: (id: string) =>
      serial(id, async () => {
        const { runtime, agent } = await roots(id);
        const info = await lstat(agent).catch((error: NodeJS.ErrnoException) =>
          error.code === "ENOENT" ? undefined : Promise.reject(error),
        );
        if (!info) {
          await options.store.setManagedInstall(id, null);
          return;
        }
        if (
          !info.isDirectory() ||
          info.isSymbolicLink() ||
          (await realpath(agent)) !== agent
        )
          throw new Error("Invalid managed runtime directory");
        const tombstone = join(runtime, `.remove-${id}-${randomUUID()}`);
        await rename(agent, tombstone);
        try {
          await options.store.setManagedInstall(id, null);
        } catch (error) {
          await rename(tombstone, agent);
          throw error;
        }
        await rm(tombstone, { recursive: true, force: true });
      }),
  };
}
