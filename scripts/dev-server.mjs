import { spawn } from "node:child_process";
import {
  mkdirSync,
  readFileSync,
  unlinkSync,
  watch,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const cwd = fileURLToPath(new URL("../apps/server/", import.meta.url));
const watchPaths = ["./src", "../../packages/shared/dist", "../../addons"];

export function buildChildArgs(name, env = process.env) {
  const noWatch =
    (env.ZORA_NO_WATCH ?? env.LOOMIC_NO_WATCH) === "1" ||
    (env.ZORA_WATCH ?? env.LOOMIC_WATCH) === "0";
  return [
    ...(!noWatch
      ? [
          "--watch",
          ...watchPaths.map((watchPath) => `--watch-path=${watchPath}`),
        ]
      : []),
    "--env-file=../../.env.local",
    "--import",
    "tsx",
    `src/${name}.ts`,
  ];
}

export function main() {
  const workersOnly = process.argv[2] !== undefined;
  const workerCount = workersOnly ? Number(process.argv[2]) : 1;
  if (workersOnly && ![2, 3].includes(workerCount))
    throw new Error("Usage: dev-server.mjs [2|3] (worker count, without API)");
  const dataDir = fileURLToPath(new URL("../data/", import.meta.url));
  const pidFile = `${dataDir}/.dev-server.pid`;
  if (!workersOnly) {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    writeFileSync(pidFile, String(process.pid), { mode: 0o600 });
  }
  process.on("exit", () => {
    if (workersOnly) return;
    try {
      if (readFileSync(pidFile, "utf8") === String(process.pid))
        unlinkSync(pidFile);
    } catch (error) {
      if (error.code !== "ENOENT") console.error(error.message);
    }
  });
  const entries = [
    ...(!workersOnly ? [{ name: "server" }] : []),
    ...Array.from({ length: workerCount }, (_, i) => ({
      name: "worker",
      workerId: workersOnly ? `w${i + 1}` : undefined,
    })),
  ];
  const children = entries.map(({ name, workerId }) =>
    spawn(process.execPath, buildChildArgs(name), {
      cwd,
      stdio: "inherit",
      env: { ...process.env, ...(workerId ? { WORKER_ID: workerId } : {}) },
    }),
  );
  const watchers = [];
  if (buildChildArgs("server").includes("--watch")) {
    let logTimer;
    for (const relativePath of watchPaths) {
      try {
        const watcher = watch(
          path.resolve(cwd, relativePath),
          { recursive: true },
          (_event, filename) => {
            if (logTimer) clearTimeout(logTimer);
            logTimer = setTimeout(() => {
              const changedPath = filename
                ? path.join(relativePath, filename.toString())
                : relativePath;
              console.info(
                `[dev-server] watch change detected: ${changedPath}`,
              );
            }, 100);
          },
        );
        watcher.on("error", () => {});
        watchers.push(watcher);
      } catch {
        // Watch support differs by platform; Node's own watcher remains active.
      }
    }
    process.once("exit", () => {
      if (logTimer) clearTimeout(logTimer);
      for (const watcher of watchers) watcher.close();
    });
  }
  let stopping = false;
  function stop(code = 0) {
    if (stopping) return;
    stopping = true;
    process.exitCode = code;
    for (const watcher of watchers) watcher.close();
    for (const child of children) child.kill("SIGTERM");
  }
  process.on("SIGINT", () => stop(130));
  process.on("SIGTERM", () => stop(143));
  for (const child of children) {
    child.on("error", (error) => {
      console.error(error.message);
      stop(1);
    });
    child.on("exit", (code) => stop(code ?? 1));
  }
}

if (
  process.argv[1] &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url
)
  main();
