import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";
import { promisify } from "node:util";
import {
  type AgentCatalogItem,
  type AgentConfig,
  agentEngineIdSchema,
} from "@zora/shared";
import {
  type CliResolverOptions,
  resolveCliBinary,
  spawnCliCommand,
} from "../agent/cli-resolver.js";

export type AgentDetectionSource = "native" | "system" | "managed";
export type AgentDetection = {
  source: AgentDetectionSource;
  executablePath?: string;
  version?: string;
  updateAvailable: boolean;
};
export type DetectedAgent = { id: string; sources: AgentDetection[] };
type VersionProbe = (
  path: string,
  args: string[],
) => Promise<string | undefined>;
type NativeProbe = () => Promise<{
  binaryPath?: string;
  version?: string;
  installed: boolean;
}>;

const commands: Record<string, string> = {
  codex: "codex",
  "claude-acp": "claude-agent-acp",
  gemini: "gemini",
  opencode: "opencode",
  "antigravity-acp": "agy",
  "github-copilot-cli": "copilot",
};
const execFileAsync = promisify(execFile);
const defaultVersionProbe: VersionProbe = async (path, args) => {
  const env = {
    PATH: process.env.PATH ?? "",
    LANG: "C",
    ...(process.env.ComSpec ? { ComSpec: process.env.ComSpec } : {}),
    ...(process.env.SYSTEMROOT ? { SYSTEMROOT: process.env.SYSTEMROOT } : {}),
  };
  const launch = spawnCliCommand(
    path,
    [...args, "--version"],
    process.platform,
    env,
  );
  const { stdout } = await execFileAsync(launch.command, launch.args, {
    timeout: 3000,
    maxBuffer: 32 * 1024,
    windowsHide: true,
    windowsVerbatimArguments: launch.windowsVerbatimArguments,
    env,
  });
  return stdout.trim().slice(0, 256) || undefined;
};
function updateAvailable(current: string | undefined, latest: string) {
  const parse = (value: string) =>
    value.match(/(?:^|\s|v)(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/);
  const a = current && parse(current);
  const b = parse(latest);
  if (!a || !b) return false;
  for (let index = 1; index <= 3; index++) {
    const left = Number(a[index]);
    const right = Number(b[index]);
    if (left !== right) return right > left;
  }
  if (!a[4]) return false;
  if (!b[4]) return true;
  const leftParts = a[4].split(".");
  const rightParts = b[4].split(".");
  for (let i = 0; i < Math.max(leftParts.length, rightParts.length); i++) {
    const left = leftParts[i];
    const right = rightParts[i];
    if (left === undefined) return true;
    if (right === undefined) return false;
    if (left === right) continue;
    const leftNumeric = /^\d+$/.test(left);
    const rightNumeric = /^\d+$/.test(right);
    if (leftNumeric && rightNumeric) return Number(right) > Number(left);
    if (leftNumeric !== rightNumeric) return leftNumeric;
    return right > left;
  }
  return false;
}
function inside(parent: string, child: string) {
  const path = relative(parent, child);
  return (
    path !== "" &&
    !isAbsolute(path) &&
    path !== ".." &&
    !path.startsWith(`..${sep}`)
  );
}
async function executable(path: string): Promise<string | undefined> {
  try {
    const target = await realpath(path);
    if (!(await stat(target)).isFile()) return undefined;
    await access(target, constants.X_OK);
    return target;
  } catch {
    return undefined;
  }
}
async function systemBinary(
  command: string,
  configured: string | undefined,
  options: {
    path: string;
    home: string;
    platform: NodeJS.Platform;
    pathApi?: CliResolverOptions["pathApi"];
  },
) {
  return resolveCliBinary(command, configured, {
    ...(options.platform ? { platform: options.platform } : {}),
    home: options.home,
    ...(options.pathApi ? { pathApi: options.pathApi } : {}),
    env: { ...process.env, PATH: options.path },
  });
}
async function managedBinary(
  root: string,
  id: string,
  candidate: string | undefined,
) {
  if (!candidate || !isAbsolute(candidate)) return undefined;
  try {
    const dataRoot = await realpath(root);
    const runtimeRoot = await realpath(join(root, "agent-runtimes"));
    const agentRoot = await realpath(join(runtimeRoot, id));
    const candidatePath = await realpath(candidate);
    if (
      runtimeRoot !== join(dataRoot, "agent-runtimes") ||
      agentRoot !== join(runtimeRoot, id) ||
      !inside(agentRoot, candidatePath)
    )
      return undefined;
    return executable(candidatePath);
  } catch {
    return undefined;
  }
}

export function createAgentDetector(
  dataRoot: string,
  options: {
    probeVersion?: VersionProbe;
    probeNativeCodex?: NativeProbe;
    path?: string;
    home?: string;
    platform?: NodeJS.Platform;
    pathApi?: CliResolverOptions["pathApi"];
    now?: () => number;
  } = {},
) {
  const probe = options.probeVersion ?? defaultVersionProbe;
  const now = options.now ?? Date.now;
  let cached: { key: string; at: number; value: DetectedAgent[] } | undefined;
  let running = 0;
  const waiting: Array<() => void> = [];
  async function runLimited(task: () => Promise<void>) {
    if (running < 6) running++;
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      await task();
    } finally {
      const nextWaiter = waiting.shift();
      if (nextWaiter) nextWaiter();
      else running--;
    }
  }
  return {
    async detect(
      catalog: readonly AgentCatalogItem[],
      configs: Record<string, AgentConfig>,
      refresh = false,
    ): Promise<DetectedAgent[]> {
      const key = JSON.stringify([catalog, configs]);
      if (
        !refresh &&
        cached?.key === key &&
        now() - cached.at < 30_000 &&
        now() >= cached.at
      )
        return structuredClone(cached.value);
      const entries: DetectedAgent[] = catalog.map((agent) => ({
        id: agent.id,
        sources: [],
      }));
      const tasks: (() => Promise<void>)[] = [];
      for (const [index, agent] of catalog.entries()) {
        const output = entries[index];
        if (!output || !agentEngineIdSchema.safeParse(agent.id).success)
          continue;
        const config = configs[agent.id];
        const add = (
          source: AgentDetectionSource,
          path: string | undefined,
          version: string | undefined,
        ) => {
          output.sources.push({
            source,
            ...(path ? { executablePath: path } : {}),
            ...(version ? { version } : {}),
            updateAvailable: updateAvailable(version, agent.version),
          });
        };
        if (agent.id === "codex")
          tasks.push(async () => {
            const native =
              options.probeNativeCodex && !config?.explicitlyDisabled
                ? await options.probeNativeCodex()
                : await (async () => {
                    const binaryPath = await systemBinary(
                      "codex",
                      config?.binaryPath,
                      {
                        path: options.path ?? process.env.PATH ?? "",
                        home: options.home ?? homedir(),
                        platform: options.platform ?? process.platform,
                        pathApi: options.pathApi,
                      },
                    );
                    const version =
                      binaryPath && !config?.explicitlyDisabled
                        ? await probe(binaryPath, []).catch(() => undefined)
                        : undefined;
                    return binaryPath &&
                      (!config?.binaryPath ||
                        config.explicitlyDisabled ||
                        version)
                      ? {
                          installed: true,
                          binaryPath,
                          version,
                        }
                      : { installed: false };
                  })();
            if (native?.installed)
              add("native", native.binaryPath, native.version);
          });
        const command = commands[agent.id] ?? agent.id;
        if (/^[a-z0-9][a-z0-9-]{0,63}$/.test(command))
          tasks.push(async () => {
            const path = await systemBinary(command, config?.binaryPath, {
              path: options.path ?? process.env.PATH ?? "",
              home: options.home ?? homedir(),
              platform: options.platform ?? process.platform,
              pathApi: options.pathApi,
            });
            const version =
              path && !config?.explicitlyDisabled
                ? await probe(path, []).catch(() => undefined)
                : undefined;
            if (
              path &&
              (!config?.binaryPath || config.explicitlyDisabled || version)
            )
              add("system", path, version);
          });
        if (config?.managedInstall)
          tasks.push(async () => {
            const path = await managedBinary(
              dataRoot,
              agent.id,
              config.managedInstall?.executablePath,
            );
            if (path)
              add(
                "managed",
                path,
                config.explicitlyDisabled
                  ? undefined
                  : await probe(path, config.managedInstall?.args ?? []).catch(
                      () => undefined,
                    ),
              );
          });
      }
      let next = 0;
      await Promise.all(
        Array.from({ length: Math.min(6, tasks.length) }, async () => {
          while (next < tasks.length) {
            const task = tasks[next++];
            try {
              if (task) await runLimited(task);
            } catch {
              /* one broken CLI must not block other agents */
            }
          }
        }),
      );
      for (const entry of entries)
        entry.sources.sort(
          (a, b) =>
            ["native", "system", "managed"].indexOf(a.source) -
            ["native", "system", "managed"].indexOf(b.source),
        );
      cached = { key, at: now(), value: structuredClone(entries) };
      return entries;
    },
  };
}
