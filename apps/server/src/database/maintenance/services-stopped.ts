import { execFile } from "node:child_process";
import { readFile, readlink } from "node:fs/promises";
import { connect } from "node:net";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { PROJECT_ROOT } from "../../config/data-root.js";

function portIsOpen(port: number, host: string): Promise<boolean> {
  return new Promise((done) => {
    const socket = connect({ port, host });
    const finish = (open: boolean) => {
      socket.destroy();
      done(open);
    };
    socket.setTimeout(1000);
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
    socket.once("timeout", () => finish(false));
  });
}

/** Refuse maintenance before touching data while an API, worker or dev runner may be alive. */
export async function assertServicesStopped(dataRoot: string, port: number) {
  if (
    (
      await Promise.all([
        portIsOpen(port, "127.0.0.1"),
        portIsOpen(port, "::1"),
      ])
    ).some(Boolean)
  )
    throw new Error(
      `Stop Zora API/Worker before data maintenance (port ${port})`,
    );

  for (const file of new Set([
    join(dataRoot, ".dev-server.pid"),
    join(PROJECT_ROOT, "data", ".dev-server.pid"),
  ])) {
    let pid: number;
    try {
      pid = Number((await readFile(file, "utf8")).trim());
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    if (!Number.isSafeInteger(pid) || pid <= 0) continue;
    try {
      process.kill(pid, 0);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") continue;
      throw error;
    }
    throw new Error(
      `Stop Zora API/Worker before data maintenance (dev runner PID ${pid})`,
    );
  }

  const execute = promisify(execFile);
  if (process.platform === "win32") {
    const { stdout } = await execute(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress",
      ],
      { windowsHide: true, timeout: 10_000 },
    );
    const parsed = JSON.parse(stdout.trim() || "[]");
    const processes = Array.isArray(parsed) ? parsed : [parsed];
    for (const item of processes) {
      if (!item || item.ProcessId === process.pid) continue;
      const command = String(item.CommandLine ?? "").replaceAll("\\", "/");
      if (!/\bsrc\/(?:server|worker)\.ts\b/.test(command)) continue;
      // Relative entrypoints don't expose their cwd through CIM; refuse rather than risk a live writer.
      if (
        command
          .toLowerCase()
          .includes(PROJECT_ROOT.replaceAll("\\", "/").toLowerCase()) ||
        /[\s"'](?:\.\/)?src\//.test(command)
      )
        throw new Error(
          `Stop Zora API/Worker before data maintenance (PID ${item.ProcessId})`,
        );
    }
    return;
  }
  const { stdout } = await execute("ps", ["-ax", "-o", "pid=,command="], {
    timeout: 10_000,
  });
  for (const line of stdout.split("\n")) {
    if (!/(?:tsx|node).*\bsrc\/(?:server|worker)\.ts\b/.test(line)) continue;
    const pid = Number(line.trim().split(/\s/)[0]);
    if (!pid || pid === process.pid) continue;
    const cwd =
      process.platform === "linux"
        ? await readlink(`/proc/${pid}/cwd`).catch((error) => {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
            throw error;
          })
        : (
            await execute(
              "lsof",
              ["-a", "-p", String(pid), "-d", "cwd", "-Fn"],
              { timeout: 10_000 },
            )
          ).stdout
            .split("\n")
            .find((line) => line.startsWith("n"))
            ?.slice(1);
    if (
      cwd &&
      [resolve(PROJECT_ROOT, "apps/server"), resolve(dataRoot, "..")].includes(
        resolve(cwd),
      )
    )
      throw new Error(
        `Stop Zora API/Worker before data maintenance (PID ${pid})`,
      );
  }
}
