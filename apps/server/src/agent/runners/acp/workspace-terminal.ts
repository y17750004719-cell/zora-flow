import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import type {
  CreateTerminalRequest,
  TerminalExitStatus,
} from "@agentclientprotocol/sdk";
import type { ActiveProcessRegistry } from "../../process-registry.js";
import { pathWithinWorkspace } from "./permissions.js";

/** ACP workspace terminals execute host commands; the workspace check is not an OS sandbox. */
export function createWorkspaceTerminals(
  workspace: string,
  env: NodeJS.ProcessEnv,
  processes: ActiveProcessRegistry,
  runId: string,
) {
  let closed = false;
  const terminals = new Map<
    string,
    {
      sessionId: string;
      output: string;
      truncated: boolean;
      exit?: TerminalExitStatus;
      done: Promise<TerminalExitStatus>;
      processKey: string;
    }
  >();
  function get(sessionId: string, terminalId: string) {
    const terminal = terminals.get(terminalId);
    if (!terminal || terminal.sessionId !== sessionId)
      throw new Error("Unknown terminal");
    return terminal;
  }
  return {
    async create(request: CreateTerminalRequest) {
      if (closed) throw new Error("Terminal manager closed");
      const cwd = request.cwd ?? workspace;
      if (!(await pathWithinWorkspace(workspace, cwd)))
        throw new Error("Workspace path denied");
      const limit = Math.max(
        0,
        Math.min(request.outputByteLimit ?? 1024 * 1024, 1024 * 1024),
      );
      const child = spawn(request.command, request.args ?? [], {
        cwd,
        env: {
          ...env,
          ...Object.fromEntries(
            (request.env ?? []).map(({ name, value }) => [name, value]),
          ),
        },
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
      const terminalId = randomUUID();
      const processKey = `${runId}:terminal:${terminalId}`;
      const state: {
        sessionId: string;
        output: string;
        truncated: boolean;
        exit?: TerminalExitStatus;
        done: Promise<TerminalExitStatus>;
        processKey: string;
      } = {
        sessionId: request.sessionId,
        output: "",
        truncated: false,
        processKey,
        done: Promise.resolve({}),
      };
      const append = (chunk: string) => {
        state.output += chunk;
        const bytes = Buffer.from(state.output);
        if (bytes.length > limit) {
          state.truncated = true;
          let start = bytes.length - limit;
          while (start < bytes.length && ((bytes[start] ?? 0) & 0xc0) === 0x80)
            start++;
          state.output = bytes.subarray(start).toString("utf8");
        }
      };
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", append);
      child.stderr.on("data", append);
      state.done = new Promise((resolve, reject) => {
        child.once("error", reject);
        child.once("close", (code, signal) => {
          state.exit = { exitCode: code, signal };
          resolve(state.exit);
        });
      });
      void state.done.catch(() => {});
      await new Promise<void>((resolve, reject) => {
        child.once("error", reject);
        child.once("spawn", () => {
          try {
            if (!child.pid) throw new Error("Terminal has no PID");
            processes.register(processKey, child.pid);
            resolve();
          } catch (error) {
            child.kill();
            reject(error);
          }
        });
      });
      if (closed) {
        await processes.terminateRun(processKey);
        throw new Error("Terminal manager closed");
      }
      terminals.set(terminalId, state);
      return { terminalId };
    },
    output(sessionId: string, terminalId: string) {
      const t = get(sessionId, terminalId);
      return {
        output: t.output,
        truncated: t.truncated,
        ...(t.exit ? { exitStatus: t.exit } : {}),
      };
    },
    wait(sessionId: string, terminalId: string) {
      return get(sessionId, terminalId).done;
    },
    async kill(sessionId: string, terminalId: string) {
      await processes.terminateRun(get(sessionId, terminalId).processKey);
      return {};
    },
    async release(sessionId: string, terminalId: string) {
      const t = get(sessionId, terminalId);
      await processes.terminateRun(t.processKey);
      terminals.delete(terminalId);
      return {};
    },
    async close() {
      closed = true;
      await Promise.all(
        [...terminals.values()].map((t) =>
          processes.terminateRun(t.processKey),
        ),
      );
      terminals.clear();
    },
  };
}
