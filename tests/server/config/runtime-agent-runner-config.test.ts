import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  createRuntimeAgentRunnerConfigStore,
  validateAgentRunnerWorkspace,
} from "../../../apps/server/src/config/runtime-agent-runner-config.js";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "zora-runner-config-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

it("serializes writes, persists privately and falls back when disabling the default", async () => {
  const store = createRuntimeAgentRunnerConfigStore(root);
  await store.initialize();
  await expect(
    store.updateDefaults({ defaultEngine: "codex" }),
  ).rejects.toThrow("agent_runner_disabled");
  await Promise.all([
    store.updateRunnerConfig("codex", { enabled: true }),
    store.updateDefaults({
      defaultEngine: "codex",
      defaultReasoningEffort: "high",
    }),
  ]);
  const file = join(root, "agent-runners.json");
  expect((await stat(file)).mode & 0o777).toBe(0o600);
  expect(
    (await createRuntimeAgentRunnerConfigStore(root).initialize())
      .defaultEngine,
  ).toBe("codex");
  expect(
    (await store.updateRunnerConfig("codex", { enabled: false })).defaultEngine,
  ).toBe("builtin");
});

it("loads corrupt settings as disabled and preserves the original file", async () => {
  const path = join(root, "agent-runners.json");
  await writeFile(path, "{invalid");
  const state = await createRuntimeAgentRunnerConfigStore(root).initialize();
  expect(state.defaultEngine).toBe("builtin");
  expect(state.runners.codex.enabled).toBe(false);
  expect(await readFile(path, "utf8")).toBe("{invalid");
});

it("compares real paths for both data and workspace and rechecks a retargeted link", async () => {
  const data = join(root, "data");
  const workspace = join(root, "workspace");
  const dataLink = join(root, "data-link");
  const workspaceLink = join(root, "workspace-link");
  await Promise.all([mkdir(data), mkdir(workspace)]);
  await symlink(data, dataLink);
  await symlink(workspace, workspaceLink);
  const store = createRuntimeAgentRunnerConfigStore(dataLink);
  await store.updateRunnerConfig("codex", {
    permissionMode: "workspace",
    workspaceDir: workspaceLink,
  });
  await rm(workspaceLink);
  await symlink(data, workspaceLink);
  for (const path of [
    "/",
    "/etc",
    homedir(),
    data,
    dataLink,
    workspaceLink,
    dirname(data),
    join(root, "missing"),
  ]) {
    await expect(
      validateAgentRunnerWorkspace(path, dataLink),
    ).rejects.toThrow();
  }
  await expect(
    store.updateRunnerConfig("codex", { enabled: true }),
  ).rejects.toThrow("protected directory");
});

it("migrates v1 without losing Codex settings and persists only v2 metadata", async () => {
  const path = join(root, "agent-runners.json");
  const codex = {
    enabled: true,
    binaryPath: "/fixture/codex",
    defaultModel: "model",
    defaultReasoningEffort: "high",
    permissionMode: "safe",
  };
  await writeFile(
    path,
    JSON.stringify({
      defaultEngine: "codex",
      defaultReasoningEffort: "medium",
      runners: { codex },
    }),
  );
  const store = createRuntimeAgentRunnerConfigStore(root);
  const migrated = await store.initialize();
  expect(migrated).toMatchObject({
    schemaVersion: 2,
    defaultEngine: "codex",
    defaultReasoningEffort: "medium",
    globalPermissionMode: "safe",
    autoSwitchAccounts: false,
    agents: {
      codex: {
        ...codex,
        activeAccountId: "system",
        accounts: [{ id: "system", kind: "system", paused: false }],
      },
    },
  });
  const disk = JSON.parse(await readFile(path, "utf8"));
  expect(disk).not.toHaveProperty("runners");
  expect(disk.agents.codex).toMatchObject(codex);
  expect((await stat(path)).mode & 0o777).toBe(0o600);
  expect(await createRuntimeAgentRunnerConfigStore(root).initialize()).toEqual(
    migrated,
  );
});

it("maintains account priority and protects system accounts and credentials", async () => {
  const store = createRuntimeAgentRunnerConfigStore(root);
  await store.initialize();
  await store.updateAgentConfig("claude-acp", { enabled: true });
  const one = await store.addManagedAccount("claude-acp", { label: "One" });
  const two = await store.addManagedAccount("claude-acp");
  await store.updateAccount("claude-acp", one.id, { paused: true });
  await store.setActiveAccount("claude-acp", one.id);
  await store.reorderAccounts("claude-acp", [two.id, "system", one.id]);
  expect(
    store
      .getState()
      .agents["claude-acp"]?.accounts.map((account) => account.id),
  ).toEqual([two.id, "system", one.id]);
  expect(store.getState().agents["claude-acp"]?.activeAccountId).toBe(one.id);
  await expect(
    store.reorderAccounts("claude-acp", [one.id, one.id, "system"]),
  ).rejects.toThrow();
  await expect(
    store.removeManagedAccount("claude-acp", "system"),
  ).rejects.toThrow();
  await expect(
    store.updateAccount("claude-acp", one.id, { token: "secret" } as never),
  ).rejects.toThrow();
  await expect(
    store.updateAgentConfig("claude-acp", { apiKey: "secret" } as never),
  ).rejects.toThrow();
  await expect(store.addManagedAccount("../escape")).rejects.toThrow();
  await store.removeManagedAccount("claude-acp", one.id);
  expect(store.getState().agents["claude-acp"]?.activeAccountId).toBe("system");
  expect(
    await readFile(join(root, "agent-runners.json"), "utf8"),
  ).not.toContain("secret");
});

it("never overwrites invalid or future config and revalidates inherited workspace permissions", async () => {
  const path = join(root, "agent-runners.json");
  const original = JSON.stringify({ schemaVersion: 99, important: "preserve" });
  await writeFile(path, original);
  const invalid = createRuntimeAgentRunnerConfigStore(root);
  await invalid.initialize();
  await expect(invalid.setAutoSwitchAccounts(true)).rejects.toThrow(
    "refusing to overwrite",
  );
  expect(await readFile(path, "utf8")).toBe(original);
  await rm(path);
  const workspace = join(root, "workspace");
  const data = join(root, "data");
  await mkdir(workspace);
  await mkdir(data);
  const store = createRuntimeAgentRunnerConfigStore(data);
  await store.updateAgentConfig("claude-acp", {
    enabled: true,
    workspaceDir: workspace,
  });
  await store.updateDefaults({ globalPermissionMode: "workspace" });
  expect(await store.resolveEffectivePermission("claude-acp")).toBe(
    "workspace",
  );
  await rm(workspace, { recursive: true });
  await symlink(data, workspace);
  await expect(store.resolveEffectivePermission("claude-acp")).rejects.toThrow(
    "protected directory",
  );
});

it("uses local detection without persisting auto-enablement and honors explicit disable after reopening", async () => {
  const file = join(root, "agent-runners.json");
  const store = createRuntimeAgentRunnerConfigStore(root);
  const initial = await store.initialize();
  const legacy = JSON.stringify({ schemaVersion: 2, agents: initial.agents });
  await writeFile(file, legacy);
  await store.initialize();
  const installed = [
    { id: "codex", sources: [{}] },
    { id: "antigravity-acp", sources: [{}] },
  ];
  expect(store.setDetectedAgents(installed).agents).toMatchObject({
    codex: { enabled: true },
    "antigravity-acp": { enabled: true },
  });
  expect(await readFile(file, "utf8")).toBe(legacy);
  await store.updateRunnerConfig("codex", { enabled: false });
  await store.updateAgentConfig("antigravity-acp", { enabled: false });
  const reopened = createRuntimeAgentRunnerConfigStore(root);
  await reopened.initialize();
  expect(reopened.setDetectedAgents(installed).agents).toMatchObject({
    codex: { enabled: false, explicitlyDisabled: true },
    "antigravity-acp": { enabled: false, explicitlyDisabled: true },
  });
  expect(
    (await reopened.updateAgentConfig("antigravity-acp", { enabled: true }))
      .agents["antigravity-acp"],
  ).toMatchObject({ enabled: true });
  expect(
    JSON.parse(await readFile(file, "utf8")).agents["antigravity-acp"],
  ).not.toHaveProperty("explicitlyDisabled");
});
