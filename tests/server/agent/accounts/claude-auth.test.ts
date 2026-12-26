import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createManagedAccountDirectory } from "../../../../apps/server/src/agent/accounts/account-dirs.js";
import {
  claudeAuthEnv,
  logoutManagedClaude,
  readClaudeAuthStatus,
  resolveClaudeRuntimeEnv,
} from "../../../../apps/server/src/agent/accounts/claude-auth.js";

it("scopes managed auth commands and strips inherited overrides for system reads", async () => {
  const root = await mkdtemp(join(tmpdir(), "zora-claude-"));
  try {
    const managed = await createManagedAccountDirectory(
      root,
      "claude",
      "acc_1",
    );
    const system = claudeAuthEnv({
      HOME: "/fixture",
      CODEX_HOME: "bad",
      CLAUDE_CONFIG_DIR: "bad",
    });
    expect(system).toEqual({ HOME: "/fixture" });
    const run = vi.fn(async (_args: string[], _env: NodeJS.ProcessEnv) =>
      JSON.stringify({ loggedIn: true, email: "test@example.test" }),
    );
    expect(await readClaudeAuthStatus(managed, run)).toMatchObject({
      loggedIn: true,
    });
    await logoutManagedClaude(root, "acc_1", run);
    expect(run.mock.calls[1]?.[0]).toEqual(["auth", "logout"]);
    expect(run.mock.calls[1]?.[1]).toMatchObject({
      HOME: managed,
      CLAUDE_CONFIG_DIR: managed,
    });
    await expect(logoutManagedClaude(root, "system", run)).rejects.toThrow();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("stores a managed Claude API key privately without starting a host process", async () => {
  const { lstat, readFile } = await import("node:fs/promises");
  const { openClaudeLogin } = await import(
    "../../../../apps/server/src/agent/accounts/claude-login.js"
  );
  const { createLoginManager } = await import(
    "../../../../apps/server/src/agent/accounts/login-manager.js"
  );
  const { ActiveProcessRegistry } = await import(
    "../../../../apps/server/src/agent/process-registry.js"
  );
  const root = await mkdtemp(join(tmpdir(), "zora-claude-key-"));
  const processes = new ActiveProcessRegistry();
  try {
    const home = await createManagedAccountDirectory(root, "claude", "acc_1");
    const manager = createLoginManager(async () =>
      openClaudeLogin(home, processes),
    );
    const session = await manager.start(
      "claude",
      "acc_1",
      "apiKey",
      "secret-fixture",
    );
    expect(session.status).toBe("completed");
    expect(JSON.stringify(session)).not.toContain("secret-fixture");
    expect((await lstat(join(home, "api-key"))).mode & 0o777).toBe(0o600);
    expect(await readFile(join(home, "api-key"), "utf8")).toBe(
      "secret-fixture",
    );
    expect(
      await resolveClaudeRuntimeEnv(
        { HOME: "/host", ANTHROPIC_API_KEY: "host-key" },
        home,
      ),
    ).toMatchObject({
      HOME: home,
      CLAUDE_CONFIG_DIR: home,
      ANTHROPIC_API_KEY: "secret-fixture",
    });
    expect(await readClaudeAuthStatus(home)).toMatchObject({
      loggedIn: true,
      authMode: "apiKey",
    });
    await manager.close();
  } finally {
    await processes.terminateAll();
    await rm(root, { recursive: true, force: true });
  }
});
