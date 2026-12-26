import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  cleanupStaleStagingDirectories,
  createManagedAccountDirectory,
  createStagingAccountDirectory,
  promoteStagingAccountDirectory,
  removeManagedAccountDirectory,
  removeStagingAccountDirectory,
  resolveAccountEnv,
} from "../../../../apps/server/src/agent/accounts/account-dirs.js";
import {
  describeCodexHomeChange,
  snapshotCodexHome,
} from "./codex-home-tripwire.helper.js";

it("isolates managed homes, strips inherited system overrides and rejects symlinks", async () => {
  const root = await mkdtemp(join(tmpdir(), "zora-account-"));
  try {
    const home = join(root, "host");
    await mkdir(home);
    const systemCodexHome = join(home, ".codex");
    await mkdir(systemCodexHome);
    const marker = join(systemCodexHome, "auth.json");
    await writeFile(marker, "original");
    const before = await snapshotCodexHome(systemCodexHome);
    const data = join(root, "data");
    await mkdir(data);
    const account = await createManagedAccountDirectory(data, "codex", "acc_1");
    expect((await lstat(account)).mode & 0o777).toBe(0o700);
    const env = { HOME: home, CODEX_HOME: "old", CLAUDE_CONFIG_DIR: "old" };
    expect(resolveAccountEnv(env, "codex")).toEqual({ HOME: home });
    expect(resolveAccountEnv(env, "codex", account)).toEqual({
      HOME: home,
      CODEX_HOME: account,
    });
    expect(await readFile(marker, "utf8")).toBe("original");
    await removeManagedAccountDirectory(data, "codex", "acc_1");
    expect(await readFile(marker, "utf8")).toBe("original");
    expect(
      describeCodexHomeChange(before, await snapshotCodexHome(systemCodexHome)),
    ).toBeNull();
    await symlink(home, join(data, "agent-accounts", "claude"));
    await expect(
      createManagedAccountDirectory(data, "claude", "acc_2"),
    ).rejects.toThrow();
    await expect(
      removeManagedAccountDirectory(data, "claude", "acc_2"),
    ).rejects.toThrow();

    // Staging directory creation (0o700), atomic promote (new & replace), and stale cleanup.
    const stagedNew = await createStagingAccountDirectory(data, "codex");
    expect((await lstat(stagedNew)).mode & 0o777).toBe(0o700);
    await writeFile(join(stagedNew, "auth.json"), "staged-v1");
    const promoted = await promoteStagingAccountDirectory(
      data,
      "codex",
      stagedNew,
      "acc_promoted",
    );
    expect(await readFile(join(promoted, "auth.json"), "utf8")).toBe(
      "staged-v1",
    );
    await expect(lstat(stagedNew)).rejects.toThrow();

    const stagedReplace = await createStagingAccountDirectory(data, "codex");
    await writeFile(join(stagedReplace, "auth.json"), "staged-v2");
    await promoteStagingAccountDirectory(
      data,
      "codex",
      stagedReplace,
      "acc_promoted",
    );
    expect(await readFile(join(promoted, "auth.json"), "utf8")).toBe(
      "staged-v2",
    );
    await expect(removeStagingAccountDirectory(promoted)).rejects.toThrow();

    const orphanStaging = await createStagingAccountDirectory(data, "codex");
    await cleanupStaleStagingDirectories(data);
    await expect(lstat(orphanStaging)).rejects.toThrow();
    expect(await readFile(join(promoted, "auth.json"), "utf8")).toBe(
      "staged-v2",
    );
    expect(
      describeCodexHomeChange(before, await snapshotCodexHome(systemCodexHome)),
    ).toBeNull();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("keeps the simulated system home byte-identical through managed login, switch, run and removal", async () => {
  const { vi } = await import("vitest");
  const { ActiveProcessRegistry } = await import(
    "../../../../apps/server/src/agent/process-registry.js"
  );
  const { openCodexLogin } = await import(
    "../../../../apps/server/src/agent/accounts/codex-login.js"
  );
  const { createLoginManager } = await import(
    "../../../../apps/server/src/agent/accounts/login-manager.js"
  );
  const { createAccountStatusReader } = await import(
    "../../../../apps/server/src/agent/accounts/account-status.js"
  );
  const { createRuntimeAgentRunnerConfigStore } = await import(
    "../../../../apps/server/src/config/runtime-agent-runner-config.js"
  );
  const { createAgentRunService } = await import(
    "../../../../apps/server/src/agent/runtime.js"
  );
  const { createCodexRunner } = await import(
    "../../../../apps/server/src/agent/runners/codex/index.js"
  );
  const { loadServerEnv } = await import(
    "../../../../apps/server/src/config/env.js"
  );
  const { writeMockCodex } = await import("../runners/mock-codex.js");
  const root = await mkdtemp(join(tmpdir(), "zora-tripwire-"));
  const host = join(root, "host");
  const system = join(host, ".codex");
  const data = join(root, "data");
  await mkdir(host);
  await mkdir(system);
  await mkdir(data);
  await writeFile(join(system, "auth.json"), "host fixture");
  await writeFile(join(system, "config.toml"), "# host fixture");
  const before = await snapshotCodexHome(system);
  vi.stubEnv("HOME", host);
  vi.stubEnv("CODEX_HOME", system);
  const processes = new ActiveProcessRegistry();
  let manager: ReturnType<typeof createLoginManager> | undefined;
  let service: ReturnType<typeof createAgentRunService> | undefined;
  try {
    const binary = await writeMockCodex(
      root,
      `
      if (request.method === "initialize") reply({});
      if (request.method === "account/login/start") {
        if (!process.env.CODEX_HOME || process.env.CODEX_HOME !== process.env.HOME) process.exit(40);
        require("node:fs").writeFileSync(require("node:path").join(process.env.CODEX_HOME, "auth.json"), "managed fixture");
        reply({ type: "apiKey" });
      }
      if (request.method === "thread/start") reply({ thread: { id: "fixture-thread" } });
      if (request.method === "turn/start") { reply({ turn: { id: "fixture-turn" } }); notify("turn/completed", { turn: { status: "completed" } }); }
    `,
    );
    const store = createRuntimeAgentRunnerConfigStore(data);
    await store.updateRunnerConfig("codex", {
      enabled: true,
      binaryPath: binary,
    });
    const account = await store.addManagedAccount("codex");
    const managed = await createManagedAccountDirectory(
      data,
      "codex",
      account.id,
    );
    manager = createLoginManager(async () =>
      openCodexLogin(data, store.getState().runners.codex, managed, processes),
    );
    expect(
      (await manager.start("codex", account.id, "apiKey", "fixture-key"))
        .status,
    ).toBe("completed");
    await store.setActiveAccount("codex", account.id);
    const statuses = createAccountStatusReader({
      dataRoot: data,
      fingerprint: async () => "fixture",
      codexAuth: async () => ({ loggedIn: true, token: "fixture" }),
      codexUsage: async () => ({ status: "unavailable" }),
    });
    service = createAgentRunService({
      env: loadServerEnv({ dataRoot: data }, {}),
      runnerConfigStore: store,
      externalRunners: [createCodexRunner(data)],
      accountStatuses: statuses,
    });
    const run = service.createRun({
      agentEngine: "codex",
      sessionId: "session",
      conversationId: "conversation",
      prompt: "fixture",
    });
    const events = [];
    for await (const event of service.streamRun(run.runId))
      events.push(event.type);
    expect(events).toContain("run.completed");
    await removeManagedAccountDirectory(data, "codex", account.id);
    await store.removeManagedAccount("codex", account.id);
    expect(
      describeCodexHomeChange(before, await snapshotCodexHome(system)),
    ).toBeNull();
  } finally {
    service?.dispose();
    await service?.closeRunners();
    await manager?.close();
    await processes.terminateAll();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});
