import { spawn } from "node:child_process";
import { Readable, Writable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { ClientApp, ndJsonStream } from "@agentclientprotocol/sdk";
import type { ActiveProcessRegistry } from "../../process-registry.js";
import { allowAcpPermission, answerPermission } from "./permissions.js";
import { readWorkspaceText, writeWorkspaceText } from "./workspace-files.js";
import { createWorkspaceTerminals } from "./workspace-terminal.js";

/** One ACP connection owns one detached process group and never logs child output. */
export function connectAcp(options: {
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  runId: string;
  processes: ActiveProcessRegistry;
  onUpdate: (update: unknown) => void;
  workspaceDir?: string;
  allowNativeImageGeneration?: boolean;
}) {
  const child = spawn(options.command, options.args, {
    cwd: options.cwd,
    env: options.env,
    detached: true,
    stdio: ["pipe", "pipe", "pipe"],
  });
  // Drain stderr to avoid blocking a verbose agent; it can contain secrets.
  child.stderr.resume();
  const app = new ClientApp();
  app.onRequest("session/request_permission", async ({ params }) =>
    answerPermission(
      params,
      !(
        options.allowNativeImageGeneration === false &&
        /image[-_ ]generator/i.test(JSON.stringify(params.toolCall))
      ) && (await allowAcpPermission(params, options.workspaceDir)),
    ),
  );
  app.onNotification("session/update", ({ params }) =>
    options.onUpdate(params.update),
  );
  const terminals = options.workspaceDir
    ? createWorkspaceTerminals(
        options.workspaceDir,
        options.env,
        options.processes,
        options.runId,
      )
    : undefined;
  if (options.workspaceDir && terminals) {
    const workspace = options.workspaceDir;
    app.onRequest("terminal/create", ({ params }) => terminals.create(params));
    app.onRequest("terminal/output", ({ params }) =>
      terminals.output(params.sessionId, params.terminalId),
    );
    app.onRequest("terminal/wait_for_exit", ({ params }) =>
      terminals.wait(params.sessionId, params.terminalId),
    );
    app.onRequest("terminal/kill", ({ params }) =>
      terminals.kill(params.sessionId, params.terminalId),
    );
    app.onRequest("terminal/release", ({ params }) =>
      terminals.release(params.sessionId, params.terminalId),
    );
    app.onRequest("fs/read_text_file", async ({ params }) => ({
      content: await readWorkspaceText(
        workspace,
        params.path,
        params.line,
        params.limit,
      ),
    }));
    app.onRequest("fs/write_text_file", async ({ params }) => {
      await writeWorkspaceText(workspace, params.path, params.content);
      return {};
    });
  }
  const stream = ndJsonStream(
    Writable.toWeb(child.stdin) as WritableStream<Uint8Array>,
    Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>,
  );
  const connection = app.connect(stream);
  let unregister: (() => void) | undefined;
  const unregisterProcess = () => {
    unregister?.();
    unregister = undefined;
  };
  const ready = new Promise<void>((resolve, reject) => {
    child.once("error", (error) => {
      unregisterProcess();
      reject(error);
    });
    child.once("spawn", () => {
      try {
        if (!child.pid) throw new Error("ACP process has no PID");
        unregister = options.processes.register(options.runId, child.pid);
        resolve();
      } catch (error) {
        child.kill();
        unregisterProcess();
        reject(error);
      }
    });
  });
  const exited = new Promise<void>((resolve) => {
    child.once("exit", () => {
      unregisterProcess();
      connection.close();
      resolve();
    });
    child.once("error", () => {
      unregisterProcess();
      resolve();
    });
  });
  return {
    ready,
    agent: connection.agent,
    async cancel(sessionId: string) {
      await ready.catch(() => {});
      await Promise.race([
        connection.agent
          .notify("session/cancel", { sessionId })
          .catch(() => {}),
        delay(300, undefined, { ref: false }),
      ]);
      await Promise.race([exited, delay(300)]);
      await options.processes.terminateRun(options.runId);
    },
    async close() {
      connection.close();
      await terminals?.close();
      await ready.catch(() => {});
      if (child.exitCode !== null || child.signalCode !== null) {
        await exited;
        return;
      }
      try {
        await options.processes.terminateRun(options.runId);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EPERM") throw error;
        await Promise.race([exited, delay(1000)]);
        if (child.exitCode === null && child.signalCode === null) throw error;
      }
    },
  };
}
