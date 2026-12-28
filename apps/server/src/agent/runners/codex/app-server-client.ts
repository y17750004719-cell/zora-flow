import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { spawnCliCommand } from "../../cli-resolver.js";
import type { ActiveProcessRegistry } from "../../process-registry.js";
import type { buildCodexSpawnSpec } from "./sandbox.js";

type SpawnSpec = Pick<
  Awaited<ReturnType<typeof buildCodexSpawnSpec>>,
  "args" | "cwd" | "env"
>;
const STDERR_TAIL_BYTES = 1536;

function summarizeStderr(tail: Buffer, truncated: boolean) {
  const stderr = tail.toString("utf8");
  // CLI diagnostics can contain arbitrary credentials, so expose only fixed categories.
  const category = /config|toml/i.test(stderr)
    ? "configuration"
    : /permission denied|operation not permitted/i.test(stderr)
      ? "permission"
      : /panic|backtrace/i.test(stderr)
        ? "crash"
        : stderr.trim()
          ? "other"
          : "empty";
  return { category, capturedBytes: tail.length, truncated };
}

type Pending = { resolve(value: unknown): void; reject(error: Error): void };

export class CodexAppServerClient {
  private readonly child;
  private readonly lines;
  private readonly pending = new Map<number, Pending>();
  private readonly startedAt = Date.now();
  private nextId = 0;
  private failure?: Error;
  private closing?: Promise<void>;

  constructor(
    binary: string,
    spec: SpawnSpec,
    private readonly processes: ActiveProcessRegistry,
    private readonly runId: string,
    private readonly onNotification: (
      method: string,
      params: unknown,
    ) => void = () => {},
    private readonly onFailure: (error: Error) => void = () => {},
    private readonly onServerRequest?: (
      method: string,
      params: unknown,
    ) => Promise<unknown> | undefined,
  ) {
    const launch = spawnCliCommand(
      binary,
      spec.args,
      process.platform,
      spec.env,
    );
    const child = spawn(launch.command, launch.args, {
      cwd: spec.cwd,
      env: spec.env,
      detached: process.platform !== "win32",
      windowsHide: true,
      windowsVerbatimArguments: launch.windowsVerbatimArguments,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child = child;
    child.on("error", (error) => this.fail(error));
    child.stdin.on("error", (error) => this.fail(error));
    let stderrTail = Buffer.alloc(0);
    let truncated = false;
    child.stderr.on("data", (chunk: Buffer) => {
      truncated ||= stderrTail.length + chunk.length > STDERR_TAIL_BYTES;
      const newest = chunk.subarray(-STDERR_TAIL_BYTES);
      const keep = Math.min(
        stderrTail.length,
        STDERR_TAIL_BYTES - newest.length,
      );
      stderrTail = Buffer.concat([
        stderrTail.subarray(stderrTail.length - keep),
        newest,
      ]);
    });
    child.on("close", (code, signal) => {
      const cause =
        code !== null && code !== 0
          ? { code, stderr: summarizeStderr(stderrTail, truncated) }
          : undefined;
      const detail =
        cause && cause.stderr.category !== "empty"
          ? ` stderr: ${cause.stderr.category}.`
          : "";
      this.fail(
        new Error(`Codex app-server exited (${code ?? signal}).${detail}`, {
          cause,
        }),
      );
    });
    this.lines = createInterface({
      input: child.stdout,
      crlfDelay: Number.POSITIVE_INFINITY,
    });
    this.lines.on("line", (line) => this.receive(line));
    if (child.pid) {
      try {
        processes.register(runId, child.pid);
      } catch (error) {
        if (process.platform === "win32") child.kill();
        else process.kill(-child.pid, "SIGKILL");
        throw error;
      }
    }
  }

  private fail(error: Error) {
    if (this.failure) return;
    this.failure = error;
    this.onFailure(error);
    for (const request of this.pending.values()) request.reject(error);
    this.pending.clear();
  }

  private write(message: object) {
    this.child.stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`,
    );
  }

  private receive(line: string) {
    try {
      const message = JSON.parse(line) as {
        id?: string | number;
        method?: string;
        params?: unknown;
        result?: unknown;
        error?: unknown;
      };
      if (message.method) {
        if (message.id !== undefined) {
          const id = message.id;
          const handled = this.onServerRequest?.(
            message.method,
            message.params,
          );
          if (!handled) this.write({ id, result: { decision: "decline" } });
          else
            void handled.then(
              (result) => this.write({ id, result }),
              () =>
                this.write({
                  id,
                  error: { code: -32001, message: "User input unavailable" },
                }),
            );
        } else this.onNotification(message.method, message.params);
        return;
      }
      if (typeof message.id !== "number") return;
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if (message.error)
        pending.reject(
          new Error("Codex app-server rejected the request.", {
            cause: message.error,
          }),
        );
      else pending.resolve(message.result);
    } catch (error) {
      this.fail(
        new Error("Invalid Codex app-server message.", { cause: error }),
      );
    }
  }

  request<T>(method: string, params?: object, timeoutMs = 5000): Promise<T> {
    if (this.failure) return Promise.reject(this.failure);
    const id = ++this.nextId;
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Codex app-server request timed out: ${method}.`));
      }, timeoutMs);
      timer.unref();
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      this.write({ id, method, params });
    }) as Promise<T>;
  }

  async initialize<T>() {
    const result = await this.request<T>("initialize", {
      clientInfo: { name: "zora_flow", version: "1.0.0" },
    });
    this.write({ method: "initialized" });
    return result;
  }

  accountRead<T>() {
    return this.request<T>("account/read", { refreshToken: false });
  }
  modelList<T>(cursor?: string) {
    return this.request<T>("model/list", { cursor, limit: 100 });
  }
  rateLimitsRead<T>() {
    return this.request<T>("account/rateLimits/read");
  }
  threadStart<T>(params: object) {
    return this.request<T>("thread/start", params);
  }
  threadResume<T>(params: object) {
    return this.request<T>("thread/resume", params);
  }
  turnStart<T>(params: object) {
    return this.request<T>("turn/start", params);
  }
  turnInterrupt<T>(params: object) {
    return this.request<T>("turn/interrupt", params);
  }
  get latencyMs() {
    return Date.now() - this.startedAt;
  }

  close() {
    this.fail(new Error("Codex app-server closed."));
    this.lines.close();
    this.child.stdin.end();
    this.closing ??= this.processes.terminateRun(this.runId);
    return this.closing;
  }
}
