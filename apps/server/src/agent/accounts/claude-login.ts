// Adapted from stablyai/orca (src/main/claude-accounts/sign-in/claude-login-session.ts @ d79403de), MIT License, Copyright (c) 2026 Lovecast Inc.
// Adapted from stablyai/orca (src/main/claude-accounts/sign-in/claude-command-process.ts @ d79403de), MIT License, Copyright (c) 2026 Lovecast Inc.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { atomicWrite } from "../../config/runtime-provider-config.js";
import type { ActiveProcessRegistry } from "../process-registry.js";
import { claudeAuthEnv } from "./claude-auth.js";
import type { LoginMethod } from "./login-manager.js";

export function openClaudeLogin(
  managedHome: string,
  processes: ActiveProcessRegistry,
) {
  const runId = `login-${randomUUID()}`;
  let child: ReturnType<typeof spawn> | undefined;
  let done: ((ok: boolean) => void) | undefined;
  return {
    async start(
      input: { method: LoginMethod; apiKey?: string },
      notify: (ok: boolean) => void,
    ) {
      if (input.method === "apiKey") {
        if (!input.apiKey) throw new Error("API key required");
        await atomicWrite(join(managedHome, "api-key"), input.apiKey, 0o600);
        return {};
      }
      if (input.method !== "claude")
        throw new Error("Unsupported Claude login method");
      done = notify;
      const process = spawn("claude", ["auth", "login", "--claudeai"], {
        cwd: managedHome,
        env: claudeAuthEnv(globalThis.process.env, managedHome),
        detached: true,
        stdio: ["pipe", "pipe", "pipe"],
      });
      child = process;
      if (!process.pid || !process.stdout || !process.stderr) {
        process.kill();
        throw new Error("Claude login could not start");
      }
      let release: () => void;
      try {
        release = processes.register(runId, process.pid);
      } catch (error) {
        globalThis.process.kill(-process.pid, "SIGKILL");
        throw error;
      }
      return new Promise<{ authUrl?: string }>((resolve, reject) => {
        let output = "";
        let settled = false;
        const finish = (value?: string) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(value ? { authUrl: value } : {});
        };
        const timer = setTimeout(() => finish(), 5000);
        timer.unref();
        const append = (chunk: Buffer) => {
          output = (output + chunk.toString("utf8")).slice(-8192);
          const url = output.match(/https:\/\/[^\s"'<>]+/)?.[0];
          if (url) {
            try {
              const parsed = new URL(url);
              if (
                parsed.hostname === "claude.ai" ||
                parsed.hostname.endsWith(".claude.ai")
              )
                finish(parsed.href);
            } catch {}
          }
        };
        process.stdout?.on("data", append);
        process.stderr?.on("data", append);
        process.once("error", () => {
          release();
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            reject(new Error("Claude login failed"));
          }
          done?.(false);
        });
        process.once("exit", (code) => {
          release();
          finish();
          if (code === 0)
            void rm(join(managedHome, "api-key"), { force: true }).then(
              () => done?.(true),
              () => done?.(false),
            );
          else done?.(false);
        });
      });
    },
    async cancel() {
      await processes.terminateRun(runId);
    },
    async close() {
      done = undefined;
      if (child) await processes.terminateRun(runId);
    },
  };
}
