import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import {
  type AgentRunnerModel,
  type AgentRunnerProbeResult,
  type CodexRunnerConfig,
  SAFE_THINKING_EFFORT_PATTERN,
} from "@zora/shared";
import {
  credentialWatchPaths,
  readCredentialPathsFingerprint,
} from "../../accounts/account-fingerprint.js";
import { ActiveProcessRegistry } from "../../process-registry.js";
import { CodexAppServerClient } from "./app-server-client.js";
import { resolveCodexModelCatalogPath } from "./config-toml.js";
import type { CodexRateLimits } from "./rate-limits.js";
import {
  type CodexSpawnPermissionConfig,
  buildCodexSpawnSpec,
  buildSanitizedCodexEnv,
} from "./sandbox.js";

export async function resolveCodexBinary(
  config: Pick<CodexRunnerConfig, "binaryPath">,
) {
  const fromPath = config.binaryPath
    ? ""
    : await promisify(execFile)("which", ["codex"], {
        env: buildSanitizedCodexEnv(),
        timeout: 1000,
      }).then(
        ({ stdout }) => stdout.trim(),
        () => "",
      );
  const candidates = config.binaryPath
    ? [config.binaryPath]
    : [
        fromPath,
        join(homedir(), ".local/bin/codex"),
        "/opt/homebrew/bin/codex",
        "/usr/local/bin/codex",
      ];
  for (const candidate of candidates.filter(Boolean)) {
    const path = resolve(candidate);
    try {
      await access(path, constants.X_OK);
      if ((await stat(path)).isFile()) return path;
    } catch {}
  }
  throw new Error("找不到可执行的 Codex CLI。");
}

type AccountResponse = {
  account?: { email?: string; planType?: string | null } | null;
};
type ModelPage = {
  data: {
    id: string;
    model?: string;
    displayName: string;
    description?: string;
    isDefault?: boolean;
    hidden?: boolean;
    defaultReasoningEffort?: string | null;
    supportedReasoningEfforts?: { reasoningEffort: string }[];
  }[];
  nextCursor?: string | null;
};

export function createCodexProbe(
  dataRoot: string,
  limits: CodexRateLimits,
  fingerprint = readCredentialPathsFingerprint,
) {
  const processes = new ActiveProcessRegistry();
  const cacheMs = 30_000;
  let cached: { key: string; result: AgentRunnerProbeResult } | undefined;
  let quotaKey: string | undefined;

  async function fingerprintPaths(managedHome?: string) {
    const codexHome = managedHome ?? join(homedir(), ".codex");
    const catalogPath = await resolveCodexModelCatalogPath(codexHome);
    return [
      ...credentialWatchPaths("codex", managedHome),
      ...(catalogPath ? [catalogPath] : []),
    ];
  }

  async function withClient<T>(
    config: CodexSpawnPermissionConfig,
    binary: string,
    read: (client: CodexAppServerClient, version?: string) => Promise<T>,
    effectivePermissionMode?: "safe" | "workspace",
    managedHome?: string,
  ) {
    const spec = await buildCodexSpawnSpec(
      config,
      dataRoot,
      undefined,
      managedHome,
      effectivePermissionMode ? { effectivePermissionMode } : undefined,
    );
    let client: CodexAppServerClient | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      client = new CodexAppServerClient(binary, spec, processes, randomUUID());
      const connection = client;
      return await Promise.race([
        connection
          .initialize<{ userAgent?: string }>()
          .then(({ userAgent }) => read(connection, userAgent)),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("Codex 探测超时。")), 5000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
      try {
        await client?.close();
      } finally {
        await spec.cleanup();
      }
    }
  }

  async function refreshLimits(client: CodexAppServerClient, key: string) {
    const result = await client.rateLimitsRead<{
      ordinaryUsageAllowed?: boolean;
      rateLimits: Parameters<CodexRateLimits["update"]>[0];
    }>();
    const snapshot = limits.update(
      {
        ...result.rateLimits,
        ordinaryUsageAllowed:
          result.ordinaryUsageAllowed ??
          result.rateLimits.ordinaryUsageAllowed ??
          null,
      },
      true,
    );
    quotaKey = key;
    return snapshot;
  }

  return {
    invalidate() {
      cached = undefined;
      quotaKey = undefined;
      limits.snapshot = null;
    },
    get cached() {
      return cached?.result ?? null;
    },
    async probe(
      config: CodexSpawnPermissionConfig & {
        activeAccountId?: string;
        managedHome?: string;
      },
      forceRefresh = false,
    ): Promise<AgentRunnerProbeResult> {
      const fingerprintValue = await fingerprint(
        await fingerprintPaths(config.managedHome),
      );
      const key = JSON.stringify([
        config,
        config.managedHome ?? "system",
        fingerprintValue,
      ]);
      if (
        !forceRefresh &&
        fingerprintValue !== "unreadable" &&
        cached?.key === key &&
        Date.now() - Date.parse(cached.result.probedAt) < cacheMs
      )
        return cached.result;
      const result: AgentRunnerProbeResult = {
        installed: false,
        authenticated: false,
        models: [],
        probedAt: new Date().toISOString(),
      };
      try {
        const binary = await resolveCodexBinary(config);
        result.installed = true;
        result.binaryPath = binary;
        await withClient(
          config,
          binary,
          async (client, version) => {
            const [account, page] = await Promise.all([
              client.accountRead<AccountResponse>(),
              client.modelList<ModelPage>(),
              refreshLimits(client, key).then(
                (snapshot) => {
                  result.rateLimits = snapshot;
                },
                () => {
                  result.warning = "暂时无法读取 Codex 额度。";
                },
              ),
            ]);
            const models: AgentRunnerModel[] = [];
            const seenCursors = new Set<string>();
            for (let current = page, pageCount = 0; ; pageCount++) {
              for (const model of current.data) {
                if (model.hidden) continue;
                const efforts = [
                  ...new Set(
                    (model.supportedReasoningEfforts ?? [])
                      .map(({ reasoningEffort }) => reasoningEffort)
                      .filter(
                        (effort) =>
                          typeof effort === "string" &&
                          SAFE_THINKING_EFFORT_PATTERN.test(effort),
                      ),
                  ),
                ];
                const defaultEffort = model.defaultReasoningEffort;
                models.push({
                  id: model.model ?? model.id,
                  displayName: model.displayName,
                  ...(model.description
                    ? { description: model.description }
                    : {}),
                  ...(model.isDefault ? { isDefault: true } : {}),
                  thinking: {
                    supported: efforts.length > 0,
                    mode: efforts.length ? "levels" : "none",
                    efforts,
                    defaultEffort:
                      defaultEffort && efforts.includes(defaultEffort)
                        ? defaultEffort
                        : "default",
                  },
                });
              }
              if (
                !current.nextCursor ||
                pageCount >= 19 ||
                seenCursors.has(current.nextCursor)
              )
                break;
              seenCursors.add(current.nextCursor);
              current = await client.modelList<ModelPage>(current.nextCursor);
            }
            result.models = models;
            result.authenticated = Boolean(account.account);
            if (version) result.version = version;
            if (account.account?.email)
              result.accountLabel = account.account.email;
            if (account.account?.planType !== undefined)
              result.planType = account.account.planType;
            const defaultModel = models.find(({ isDefault }) => isDefault);
            if (defaultModel) result.defaultModel = defaultModel.id;
            if (!result.authenticated) result.loginCommand = "codex login";
          },
          "safe",
          config.managedHome,
        );
      } catch {
        result.error = result.installed
          ? "无法探测 Codex，请检查目录和登录状态。"
          : "找不到可执行的 Codex CLI。";
      }
      cached = { key, result };
      return result;
    },
    async readRateLimits(
      config: CodexSpawnPermissionConfig & {
        activeAccountId?: string;
        managedHome?: string;
      },
      forceRefresh = false,
    ) {
      const fingerprintValue = await fingerprint(
        await fingerprintPaths(config.managedHome),
      );
      const key = JSON.stringify([
        config,
        config.activeAccountId ?? "system",
        config.managedHome ?? "system",
        fingerprintValue,
      ]);
      if (
        !forceRefresh &&
        fingerprintValue !== "unreadable" &&
        quotaKey === key &&
        limits.snapshot &&
        Date.now() - Date.parse(limits.snapshot.updatedAt) < cacheMs
      )
        return limits.snapshot;
      return withClient(
        config,
        await resolveCodexBinary(config),
        (client) => refreshLimits(client, key),
        "safe",
        config.managedHome,
      );
    },
    async testConnection(config: CodexSpawnPermissionConfig) {
      return withClient(
        config,
        await resolveCodexBinary(config),
        async (client) => {
          const latencyMs = client.latencyMs;
          const { account } = await client.accountRead<AccountResponse>();
          return {
            ok: Boolean(account),
            message: account ? "Codex 连接成功。" : "请先运行 codex login。",
            latencyMs,
          };
        },
        "safe",
      ).catch(() => ({
        ok: false,
        message: "Codex 连接失败，请检查可执行文件和工作区目录。",
      }));
    },
    dispose: () => processes.terminateAll(),
  };
}
