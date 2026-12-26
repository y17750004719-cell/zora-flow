// Adapted from stablyai/orca (src/main/codex-accounts/account-management/codex-account-registration.ts @ 77cb0af3), MIT License, Copyright (c) 2026 Lovecast Inc.
// Adapted from stablyai/orca (src/main/claude-accounts/sign-in/claude-account-registration.ts @ 77cb0af3), MIT License, Copyright (c) 2026 Lovecast Inc.
// Adapted from stablyai/orca (src/main/claude-accounts/sign-in/claude-duplicate-account.ts @ 77cb0af3), MIT License, Copyright (c) 2026 Lovecast Inc.
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { open, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AgentAccountMeta } from "@zora/shared";
import type { RuntimeAgentRunnerConfigStore } from "../../config/runtime-agent-runner-config.js";
import { createSerialQueue } from "../../config/runtime-provider-config.js";
import { structuredLogger } from "../../utils/structured-logger.js";
import type { ActiveProcessRegistry } from "../process-registry.js";
import type { AccountActivity } from "./account-activity.js";
import {
  createStagingAccountDirectory,
  getManagedAccountDirectory,
  promoteStagingAccountDirectory,
  removeManagedAccountDirectory,
  removeStagingAccountDirectory,
} from "./account-dirs.js";
import type { createAccountStatusReader } from "./account-status.js";
import { readClaudeAuthStatus } from "./claude-auth.js";
import { openClaudeLogin } from "./claude-login.js";
import { openCodexLogin } from "./codex-login.js";
import { readCodexAccountIdentity } from "./codex-status.js";
import type {
  LoginCommitResult,
  LoginMethod,
  LoginOpenFn,
  LoginTransport,
} from "./login-manager.js";
import { readCodexUsageAuth } from "./usage-providers/auth-readers.js";

export type StagedAccountIdentity = {
  loggedIn: boolean;
  email?: string | undefined;
  planType?: string | undefined;
  authMode?: string | undefined;
};

type RawLoginTransport = Pick<LoginTransport, "start" | "cancel" | "close">;

export type StagedAccountLoginDependencies = {
  dataRoot: string;
  store: RuntimeAgentRunnerConfigStore;
  activity: AccountActivity;
  statuses: ReturnType<typeof createAccountStatusReader>;
  processes: ActiveProcessRegistry;
  openTransport?: (
    agentId: "codex" | "claude",
    stagingDir: string,
  ) => Promise<RawLoginTransport>;
  readIdentity?: (
    agentId: "codex" | "claude",
    stagingDir: string,
  ) => Promise<StagedAccountIdentity>;
  readExistingAccountEmail?: (
    agentId: "codex" | "claude",
    account: AgentAccountMeta,
  ) => Promise<string | undefined>;
};

export function normalizeAccountEmail(
  email: string | undefined,
): string | null {
  if (!email) return null;
  const normalized = email.trim().toLowerCase();
  return normalized.length > 0 ? normalized : null;
}

function defaultApiKeyLabel(agentId: "codex" | "claude"): string {
  return agentId === "codex" ? "Codex API Key" : "Claude API Key";
}

// Carry over non-credential Codex config.toml when re-authenticating an existing
// managed account so forced-workspace or credential-store settings stay intact.
async function copyExistingCodexConfigToStaging(
  dataRoot: string,
  targetAccountId: string,
  stagingDir: string,
) {
  try {
    const existingDir = await getManagedAccountDirectory(
      dataRoot,
      "codex",
      targetAccountId,
    );
    const handle = await open(
      join(existingDir, "config.toml"),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size > 128_000) return;
      const content = await handle.readFile();
      await writeFile(join(stagingDir, "config.toml"), content, {
        mode: 0o600,
      });
    } finally {
      await handle.close();
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") {
      structuredLogger.warn("codex_reauth_config_copy_skipped", {
        accountId: targetAccountId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

export function createStagedAccountLoginOpener(
  deps: StagedAccountLoginDependencies,
): LoginOpenFn {
  const commitQueue = createSerialQueue();

  const openTransport =
    deps.openTransport ??
    (async (agentId: "codex" | "claude", stagingDir: string) => {
      if (agentId === "codex") {
        return openCodexLogin(
          deps.dataRoot,
          deps.store.getState().runners.codex,
          stagingDir,
          deps.processes,
        );
      }
      return openClaudeLogin(stagingDir, deps.processes);
    });

  const readIdentity =
    deps.readIdentity ??
    (async (
      agentId: "codex" | "claude",
      stagingDir: string,
    ): Promise<StagedAccountIdentity> => {
      if (agentId === "codex") {
        const identity = await readCodexAccountIdentity(
          deps.dataRoot,
          deps.store.getState().runners.codex,
          stagingDir,
        );
        if (identity.loggedIn && identity.email) return identity;
        const authFallback = await readCodexUsageAuth(stagingDir).catch(
          () => null,
        );
        if (authFallback?.loggedIn) {
          return {
            loggedIn: true,
            ...((identity.email ?? authFallback.email)
              ? { email: identity.email ?? authFallback.email }
              : {}),
            ...((identity.planType ?? authFallback.planType)
              ? { planType: identity.planType ?? authFallback.planType }
              : {}),
          };
        }
        return identity;
      }
      return readClaudeAuthStatus(stagingDir);
    });

  const readExistingAccountEmail =
    deps.readExistingAccountEmail ??
    (async (
      agentId: "codex" | "claude",
      account: AgentAccountMeta,
    ): Promise<string | undefined> => {
      try {
        const status = await deps.statuses.read(agentId, account, false);
        if (status.email) return status.email;
      } catch {
        // Fall through to lightweight local auth inspection or stored label.
      }
      if (agentId === "codex") {
        try {
          const home = await getManagedAccountDirectory(
            deps.dataRoot,
            "codex",
            account.id,
          );
          const auth = await readCodexUsageAuth(home);
          if (auth?.email) return auth.email;
        } catch {
          // Ignore missing/unreadable directories and fall back to label.
        }
      }
      return account.label?.includes("@") ? account.label : undefined;
    });

  async function findDuplicateManagedAccount(
    agentId: "codex" | "claude",
    normalizedEmail: string,
  ): Promise<AgentAccountMeta | null> {
    const accounts = deps.store.getState().agents[agentId]?.accounts ?? [];
    for (const account of accounts) {
      if (account.kind !== "managed") continue;
      const existingEmail = await readExistingAccountEmail(agentId, account);
      if (normalizeAccountEmail(existingEmail) === normalizedEmail) {
        return account;
      }
    }
    return null;
  }

  async function commitStagedLogin(
    agentId: "codex" | "claude",
    stagingDir: string,
    method: LoginMethod,
    targetAccountId: string | undefined,
  ): Promise<LoginCommitResult> {
    return commitQueue(async () => {
      const identity = await readIdentity(agentId, stagingDir);
      const isApiKey = method === "apiKey";
      if (!isApiKey && !identity.loggedIn) {
        throw new Error("登录未完成，未能读取有效凭据。");
      }
      const normalizedEmail = normalizeAccountEmail(identity.email);
      if (!isApiKey && !normalizedEmail) {
        throw new Error("登录已完成，但未能识别账户邮箱。");
      }
      const trimmedEmail = identity.email?.trim() || undefined;

      if (targetAccountId !== undefined) {
        const existing = deps.store
          .getState()
          .agents[agentId]?.accounts.find(
            (account) =>
              account.id === targetAccountId && account.kind === "managed",
          );
        if (!existing) {
          throw new Error("目标托管账户不存在。");
        }
        const unlock = deps.activity.lock(agentId, targetAccountId);
        try {
          await promoteStagingAccountDirectory(
            deps.dataRoot,
            agentId,
            stagingDir,
            targetAccountId,
          );
          let committedLabel = existing.label;
          if (!existing.label && trimmedEmail) {
            await deps.store.updateAccount(agentId, targetAccountId, {
              label: trimmedEmail,
            });
            committedLabel = trimmedEmail;
          }
          deps.statuses.invalidate(agentId, targetAccountId);
          void deps.statuses
            .read(
              agentId,
              {
                ...existing,
                ...(committedLabel ? { label: committedLabel } : {}),
              },
              true,
            )
            .catch(() => undefined);
          structuredLogger.info("staged_account_reauth_committed", {
            agentId,
            accountId: targetAccountId,
          });
          return {
            committedAccountId: targetAccountId,
            ...(committedLabel ? { committedLabel } : {}),
            deduplicated: false,
          };
        } finally {
          unlock();
        }
      }

      // Ensure provider section exists in agent-runners.json only when committing.
      if (!deps.store.getState().agents[agentId]) {
        await deps.store.updateAgentConfig(agentId, {});
      }

      if (normalizedEmail) {
        const duplicate = await findDuplicateManagedAccount(
          agentId,
          normalizedEmail,
        );
        if (duplicate) {
          const unlock = deps.activity.lock(agentId, duplicate.id);
          try {
            await promoteStagingAccountDirectory(
              deps.dataRoot,
              agentId,
              stagingDir,
              duplicate.id,
            );
            deps.statuses.invalidate(agentId, duplicate.id);
            void deps.statuses
              .read(agentId, duplicate, true)
              .catch(() => undefined);
            structuredLogger.info("staged_account_add_deduplicated", {
              agentId,
              accountId: duplicate.id,
            });
            return {
              committedAccountId: duplicate.id,
              committedLabel: duplicate.label ?? trimmedEmail,
              deduplicated: true,
            };
          } finally {
            unlock();
          }
        }
      }

      const newAccountId = `acc_${randomUUID()}`;
      const label = trimmedEmail ?? defaultApiKeyLabel(agentId);
      await promoteStagingAccountDirectory(
        deps.dataRoot,
        agentId,
        stagingDir,
        newAccountId,
      );
      let created: AgentAccountMeta;
      try {
        created = await deps.store.addManagedAccount(agentId, {
          id: newAccountId,
          label,
        });
      } catch (error) {
        await removeManagedAccountDirectory(
          deps.dataRoot,
          agentId,
          newAccountId,
        ).catch(() => undefined);
        throw error;
      }
      deps.statuses.invalidate(agentId, created.id);
      void deps.statuses.read(agentId, created, true).catch(() => undefined);
      structuredLogger.info("staged_account_add_committed", {
        agentId,
        accountId: created.id,
      });
      return {
        committedAccountId: created.id,
        committedLabel: created.label ?? label,
        deduplicated: false,
      };
    });
  }

  return async (
    agentId: string,
    accountId?: string,
  ): Promise<LoginTransport> => {
    if (agentId !== "codex" && agentId !== "claude") {
      throw new Error("Unsupported provider");
    }
    if (accountId !== undefined) {
      const existing = deps.store
        .getState()
        .agents[agentId]?.accounts.find(
          (account) => account.id === accountId && account.kind === "managed",
        );
      if (!existing) throw new Error("Managed account not found");
    }

    const stagingDir = await createStagingAccountDirectory(
      deps.dataRoot,
      agentId,
    );
    let cleanedUp = false;
    const cleanupStaging = async () => {
      if (cleanedUp) return;
      cleanedUp = true;
      await removeStagingAccountDirectory(stagingDir).catch(() => undefined);
    };

    try {
      if (agentId === "codex" && accountId !== undefined) {
        await copyExistingCodexConfigToStaging(
          deps.dataRoot,
          accountId,
          stagingDir,
        );
      }
      const raw = await openTransport(agentId, stagingDir);
      return {
        start: (input, notify) => raw.start(input, notify),
        cancel: () => raw.cancel(),
        close: () => raw.close(),
        commit: async (method) => {
          const result = await commitStagedLogin(
            agentId,
            stagingDir,
            method,
            accountId,
          );
          // Directory was atomically moved into its final managed home.
          cleanedUp = true;
          return result;
        },
        cleanup: cleanupStaging,
      };
    } catch (error) {
      await cleanupStaging();
      throw error;
    }
  };
}
