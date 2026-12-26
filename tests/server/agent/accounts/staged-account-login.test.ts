import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { AccountActivity } from "../../../../apps/server/src/agent/accounts/account-activity.js";
import {
  cleanupStaleStagingDirectories,
  createManagedAccountDirectory,
  createStagingAccountDirectory,
  getManagedAccountDirectory,
} from "../../../../apps/server/src/agent/accounts/account-dirs.js";
import { createAccountStatusReader } from "../../../../apps/server/src/agent/accounts/account-status.js";
import { openCodexLogin } from "../../../../apps/server/src/agent/accounts/codex-login.js";
import { createLoginManager } from "../../../../apps/server/src/agent/accounts/login-manager.js";
import { createStagedAccountLoginOpener } from "../../../../apps/server/src/agent/accounts/staged-account-login.js";
import { ActiveProcessRegistry } from "../../../../apps/server/src/agent/process-registry.js";
import { createRuntimeAgentRunnerConfigStore } from "../../../../apps/server/src/config/runtime-agent-runner-config.js";
import { writeMockCodex } from "../runners/mock-codex.js";
import {
  describeCodexHomeChange,
  snapshotCodexHome,
} from "./codex-home-tripwire.helper.js";

async function listProviderDir(dataRoot: string, provider: "codex" | "claude") {
  try {
    return (await readdir(join(dataRoot, "agent-accounts", provider))).sort();
  } catch {
    return [];
  }
}

async function waitUntil(
  predicate: () => boolean,
  timeoutMs = 3_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error("Timed out waiting for condition");
}

it("never writes agent-runners.json on add-session start and leaves zero residue on cancel, failure, or timeout", async () => {
  const root = await mkdtemp(join(tmpdir(), "zora-staged-cancel-"));
  const data = join(root, "data");
  await mkdir(data);
  const store = createRuntimeAgentRunnerConfigStore(data);
  const activity = new AccountActivity();
  const processes = new ActiveProcessRegistry();
  const statuses = createAccountStatusReader({
    dataRoot: data,
    fingerprint: async () => "missing",
    codexAuth: async () => null,
    codexUsage: async () => ({ status: "unavailable" }),
    claudeStatus: async () => ({ loggedIn: false }),
    claudeToken: async () => null,
    claudeUsage: async () => ({ status: "unavailable" }),
  });

  const notifications: Array<(ok: boolean) => void> = [];
  const cancelSpy = vi.fn(async () => {});
  const closeSpy = vi.fn(async () => {});
  const opener = createStagedAccountLoginOpener({
    dataRoot: data,
    store,
    activity,
    statuses,
    processes,
    openTransport: async (_agentId, stagingDir) => {
      await writeFile(join(stagingDir, "pending.txt"), "staging");
      return {
        start: async (_input, notify) => {
          notifications.push(notify);
          return { authUrl: "https://chatgpt.com/auth/mock" };
        },
        cancel: cancelSpy,
        close: closeSpy,
      };
    },
    readIdentity: async () => ({
      loggedIn: true,
      email: "unused@example.test",
    }),
  });
  const login = createLoginManager(opener, 80);

  try {
    // 1) Cancel path: no agent-runners.json created, staging dir removed cleanly.
    const started = await login.startAdd("codex", "chatgpt");
    expect(started.status).toBe("pending");
    expect(started.authUrl).toBe("https://chatgpt.com/auth/mock");
    expect(started.accountId).toBeUndefined();
    expect(store.getState().agents.codex?.accounts).toHaveLength(1);
    await expect(lstat(join(data, "agent-runners.json"))).rejects.toThrow();
    expect(
      (await listProviderDir(data, "codex")).filter((name) =>
        name.startsWith(".staging-"),
      ),
    ).toHaveLength(1);

    expect(await login.cancel(started.id)).toBe(true);
    expect(cancelSpy).toHaveBeenCalledTimes(1);
    expect(login.get(started.id)?.status).toBe("canceled");
    expect(await listProviderDir(data, "codex")).toEqual([]);
    expect(store.getState().agents.codex?.accounts).toHaveLength(1);

    // 2) Failure callback path: zero residue.
    const failedSession = await login.startAdd("claude", "claude");
    expect(failedSession.status).toBe("pending");
    notifications.at(-1)?.(false);
    await waitUntil(() => login.get(failedSession.id)?.status === "failed");
    expect(await listProviderDir(data, "claude")).toEqual([]);
    expect(store.getState().agents.claude).toBeUndefined();

    // 3) TTL timeout path: cancels transport and removes staging dir.
    const timedOut = await login.startAdd("codex", "chatgpt");
    expect(timedOut.status).toBe("pending");
    await waitUntil(() => login.get(timedOut.id)?.status === "failed");
    expect(await listProviderDir(data, "codex")).toEqual([]);
    expect(store.getState().agents.codex?.accounts).toHaveLength(1);
  } finally {
    await login.close();
    await processes.terminateAll();
    await rm(root, { recursive: true, force: true });
  }
});

it("commits new Codex/Claude accounts by real email, deduplicates same email in-place, and supports API key labels", async () => {
  const root = await mkdtemp(join(tmpdir(), "zora-staged-commit-"));
  const data = join(root, "data");
  await mkdir(data);
  const store = createRuntimeAgentRunnerConfigStore(data);
  const activity = new AccountActivity();
  const processes = new ActiveProcessRegistry();
  const statuses = createAccountStatusReader({
    dataRoot: data,
    fingerprint: async () => "fixture",
    codexAuth: async () => ({ loggedIn: true, email: "alice@example.test" }),
    codexUsage: async () => ({ status: "unavailable" }),
    claudeStatus: async () => ({
      loggedIn: true,
      email: "carol@example.test",
    }),
    claudeToken: async () => null,
    claudeUsage: async () => ({ status: "unavailable" }),
  });
  const invalidateSpy = vi.spyOn(statuses, "invalidate");
  const readSpy = vi.spyOn(statuses, "read");

  let nextAuthPayload = "token-v1";
  let nextEmail: string | undefined = "Alice@Example.Test";
  const pendingNotify = new Map<string, (ok: boolean) => void>();

  const opener = createStagedAccountLoginOpener({
    dataRoot: data,
    store,
    activity,
    statuses,
    processes,
    openTransport: async (_agentId, stagingDir) => ({
      start: async (input, notify) => {
        if (input.method === "apiKey") {
          await writeFile(join(stagingDir, "api-key"), input.apiKey ?? "");
          return {};
        }
        await writeFile(join(stagingDir, "cred.txt"), nextAuthPayload);
        pendingNotify.set(stagingDir, notify);
        return { authUrl: "https://example.test/oauth" };
      },
      cancel: async () => {},
      close: async () => {},
    }),
    readIdentity: async (_agentId, stagingDir) => {
      const files = await readdir(stagingDir);
      if (files.includes("api-key")) {
        return { loggedIn: true, authMode: "apiKey" };
      }
      return { loggedIn: true, ...(nextEmail ? { email: nextEmail } : {}) };
    },
    readExistingAccountEmail: async (_agentId, account) => {
      if (account.id === firstCodexId) return "alice@example.test";
      return account.label;
    },
  });
  const login = createLoginManager(opener);
  let firstCodexId = "";

  try {
    // 1) First Codex OAuth add -> commits new managed account with real email.
    const first = await login.startAdd("codex", "chatgpt");
    expect(first.status).toBe("pending");
    const firstStaging = [...pendingNotify.keys()][0];
    if (!firstStaging) throw new Error("Missing first staging dir");
    pendingNotify.get(firstStaging)?.(true);
    pendingNotify.clear();
    await waitUntil(() => login.get(first.id)?.status === "completed");

    const firstDone = login.get(first.id);
    expect(firstDone?.committedAccountId).toMatch(/^acc_/);
    expect(firstDone?.committedLabel).toBe("Alice@Example.Test");
    expect(firstDone?.deduplicated).toBe(false);
    firstCodexId = firstDone?.committedAccountId ?? "";

    expect(invalidateSpy).toHaveBeenCalledWith("codex", firstCodexId);
    expect(readSpy).toHaveBeenCalled();

    const firstDir = await getManagedAccountDirectory(
      data,
      "codex",
      firstCodexId,
    );
    expect(await readFile(join(firstDir, "cred.txt"), "utf8")).toBe("token-v1");

    // Rename account to verify deduplication preserves custom label, id, and order.
    await store.updateAccount("codex", firstCodexId, { label: "主力工作号" });
    await store.reorderAccounts("codex", [firstCodexId, "system"]);

    // 2) Second Codex OAuth with same email (different case/spacing) -> deduplicated in place!
    nextAuthPayload = "token-v2";
    nextEmail = "  alice@example.test  ";
    const second = await login.startAdd("codex", "chatgpt");
    const secondStaging = [...pendingNotify.keys()][0];
    if (!secondStaging) throw new Error("Missing second staging dir");
    pendingNotify.get(secondStaging)?.(true);
    pendingNotify.clear();
    await waitUntil(() => login.get(second.id)?.status === "completed");

    const secondDone = login.get(second.id);
    expect(secondDone?.committedAccountId).toBe(firstCodexId);
    expect(secondDone?.committedLabel).toBe("主力工作号");
    expect(secondDone?.deduplicated).toBe(true);
    expect(store.getState().agents.codex?.accounts.map((a) => a.id)).toEqual([
      firstCodexId,
      "system",
    ]);
    expect(
      store.getState().agents.codex?.accounts.find((a) => a.id === firstCodexId)
        ?.label,
    ).toBe("主力工作号");
    expect(await readFile(join(firstDir, "cred.txt"), "utf8")).toBe("token-v2");
    expect(
      (await listProviderDir(data, "codex")).filter((name) =>
        name.startsWith(".staging-"),
      ),
    ).toEqual([]);

    // 3) Claude API Key add -> completes immediately with friendly label and zero secret leak.
    const claudeKey = await login.startAdd(
      "claude",
      "apiKey",
      "sk-ant-fixture-secret",
    );
    expect(claudeKey.status).toBe("completed");
    expect(claudeKey.committedLabel).toBe("Claude API Key");
    expect(claudeKey.deduplicated).toBe(false);
    expect(JSON.stringify(claudeKey)).not.toContain("sk-ant-fixture-secret");
    expect(
      await readFile(join(data, "agent-runners.json"), "utf8"),
    ).not.toContain("sk-ant-fixture-secret");
  } finally {
    await login.close();
    await processes.terminateAll();
    await rm(root, { recursive: true, force: true });
  }
});

it("protects existing managed credentials on canceled re-login and atomically replaces them on success", async () => {
  const root = await mkdtemp(join(tmpdir(), "zora-staged-reauth-"));
  const data = join(root, "data");
  await mkdir(data);
  const store = createRuntimeAgentRunnerConfigStore(data);
  const activity = new AccountActivity();
  const processes = new ActiveProcessRegistry();
  const statuses = createAccountStatusReader({
    dataRoot: data,
    fingerprint: async () => "missing",
    codexAuth: async () => null,
    codexUsage: async () => ({ status: "unavailable" }),
  });

  const account = await store.addManagedAccount("codex", {
    label: "existing@example.test",
  });
  const managedDir = await createManagedAccountDirectory(
    data,
    "codex",
    account.id,
  );
  await writeFile(join(managedDir, "auth.json"), '{"token":"old-valid"}');
  await writeFile(join(managedDir, "config.toml"), 'model = "gpt-5"\n');

  let notifyCb: ((ok: boolean) => void) | undefined;
  let lastStagingDir = "";
  const opener = createStagedAccountLoginOpener({
    dataRoot: data,
    store,
    activity,
    statuses,
    processes,
    openTransport: async (_agentId, stagingDir) => {
      lastStagingDir = stagingDir;
      return {
        start: async (_input, notify) => {
          notifyCb = notify;
          await writeFile(
            join(stagingDir, "auth.json"),
            '{"token":"new-refreshed"}',
          );
          return { authUrl: "https://chatgpt.com/auth/relogin" };
        },
        cancel: async () => {},
        close: async () => {},
      };
    },
    readIdentity: async () => ({
      loggedIn: true,
      email: "existing@example.test",
    }),
  });
  const login = createLoginManager(opener);

  try {
    // 1) Start re-login and cancel -> original credentials 100% untouched.
    const canceled = await login.start("codex", account.id, "chatgpt");
    expect(canceled.status).toBe("pending");
    expect(login.hasPending("codex", account.id)).toBe(true);
    // Verify config.toml was carried over to staging dir.
    expect(
      await readFile(join(lastStagingDir, "config.toml"), "utf8"),
    ).toContain('model = "gpt-5"');
    expect(await login.cancel(canceled.id)).toBe(true);
    expect(await readFile(join(managedDir, "auth.json"), "utf8")).toBe(
      '{"token":"old-valid"}',
    );
    expect(
      (await listProviderDir(data, "codex")).filter((name) =>
        name.startsWith(".staging-"),
      ),
    ).toEqual([]);

    // 2) Start re-login and complete -> atomically replaces credentials while preserving config.toml.
    const completed = await login.start("codex", account.id, "chatgpt");
    notifyCb?.(true);
    await waitUntil(() => login.get(completed.id)?.status === "completed");
    expect(await readFile(join(managedDir, "auth.json"), "utf8")).toBe(
      '{"token":"new-refreshed"}',
    );
    expect(await readFile(join(managedDir, "config.toml"), "utf8")).toContain(
      'model = "gpt-5"',
    );
  } finally {
    await login.close();
    await processes.terminateAll();
    await rm(root, { recursive: true, force: true });
  }
});

it("keeps host ~/.codex byte-identical through staged mock-codex add, cancel, and stale staging cleanup", async () => {
  const root = await mkdtemp(join(tmpdir(), "zora-staged-tripwire-"));
  const host = join(root, "host");
  const systemCodex = join(host, ".codex");
  const data = join(root, "data");
  await mkdir(host);
  await mkdir(systemCodex);
  await mkdir(data);
  await writeFile(join(systemCodex, "auth.json"), "host-original-auth");
  await writeFile(join(systemCodex, "config.toml"), "# host-original-config");
  const before = await snapshotCodexHome(systemCodex);

  vi.stubEnv("HOME", host);
  vi.stubEnv("CODEX_HOME", systemCodex);

  const processes = new ActiveProcessRegistry();
  const store = createRuntimeAgentRunnerConfigStore(data);
  const activity = new AccountActivity();
  const statuses = createAccountStatusReader({
    dataRoot: data,
    fingerprint: async () => "missing",
    codexAuth: async () => null,
    codexUsage: async () => ({ status: "unavailable" }),
  });

  const binary = await writeMockCodex(
    root,
    `
    if (request.method === "initialize") reply({});
    if (request.method === "account/login/start") {
      if (!process.env.CODEX_HOME || process.env.CODEX_HOME !== process.env.HOME) process.exit(41);
      if (process.env.CODEX_HOME.includes(".codex")) process.exit(42);
      const fs = require("node:fs");
      const path = require("node:path");
      if (request.params.type === "apiKey") {
        fs.writeFileSync(path.join(process.env.CODEX_HOME, "auth.json"), JSON.stringify({ OPENAI_API_KEY: "staged-key" }));
        reply({ type: "apiKey" });
      } else {
        const payload = Buffer.from(JSON.stringify({ email: "staged@example.test" })).toString("base64url");
        fs.writeFileSync(
          path.join(process.env.CODEX_HOME, "auth.json"),
          JSON.stringify({ tokens: { access_token: "a." + payload + ".c" } }),
        );
        reply({ type: request.params.type, loginId: "login-1", authUrl: "https://chatgpt.com/auth/test" });
        setTimeout(() => notify("account/login/completed", { loginId: "login-1", success: true }), 20);
      }
    }
    if (request.method === "account/read") {
      reply({ account: { email: "staged@example.test", planType: "plus" } });
    }
  `,
  );

  await store.updateRunnerConfig("codex", {
    enabled: true,
    binaryPath: binary,
  });

  const opener = createStagedAccountLoginOpener({
    dataRoot: data,
    store,
    activity,
    statuses,
    processes,
    openTransport: async (_agentId, stagingDir) =>
      openCodexLogin(
        data,
        store.getState().runners.codex,
        stagingDir,
        processes,
      ),
  });
  const login = createLoginManager(opener);

  try {
    const staleDir = await createStagingAccountDirectory(data, "codex");
    await cleanupStaleStagingDirectories(data);
    await expect(lstat(staleDir)).rejects.toThrow();

    const session = await login.startAdd("codex", "chatgpt");
    expect(session.status).toBe("pending");
    await waitUntil(() => login.get(session.id)?.status === "completed");
    const done = login.get(session.id);
    expect(done?.committedLabel).toBe("staged@example.test");
    expect(done?.committedAccountId).toMatch(/^acc_/);

    expect(
      describeCodexHomeChange(before, await snapshotCodexHome(systemCodex)),
    ).toBeNull();
  } finally {
    await login.close();
    await processes.terminateAll();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});
