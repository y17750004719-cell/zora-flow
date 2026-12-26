import {
  agentAccountIdSchema,
  agentConfigSchema,
  agentEngineIdSchema,
} from "@zora/shared";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { AccountActivity } from "../agent/accounts/account-activity.js";
import {
  createManagedAccountDirectory,
  quarantineManagedAccountDirectory,
} from "../agent/accounts/account-dirs.js";
import type { createAccountStatusReader } from "../agent/accounts/account-status.js";
import { logoutManagedClaude } from "../agent/accounts/claude-auth.js";
import type {
  LoginMethod,
  createLoginManager,
} from "../agent/accounts/login-manager.js";
import type { createUsageCredentialStore } from "../agent/accounts/usage-providers/credential-store.js";
import type { createUsageRegistry } from "../agent/accounts/usage-providers/registry.js";
import type { RuntimeAgentRunnerConfigStore } from "../config/runtime-agent-runner-config.js";
import type { RequestAuthenticator } from "../database/user.js";
import { requireAuth, sendDomainError } from "./route-helpers.js";

export function registerProviderAccountRoutes(
  app: FastifyInstance,
  options: {
    auth: RequestAuthenticator;
    dataRoot: string;
    store: RuntimeAgentRunnerConfigStore;
    activity: AccountActivity;
    statuses: ReturnType<typeof createAccountStatusReader>;
    login: ReturnType<typeof createLoginManager>;
    secrets: ReturnType<typeof createUsageCredentialStore>;
    usage: ReturnType<typeof createUsageRegistry>;
    logoutCodex: (home: string) => Promise<void>;
    invalidateCodexProbe?: () => void;
  },
) {
  const authenticated =
    (handler: (request: FastifyRequest, reply: FastifyReply) => unknown) =>
    async (request: FastifyRequest, reply: FastifyReply) => {
      if (await requireAuth(options.auth, request, reply))
        return handler(request, reply);
    };
  const invalid = (reply: FastifyReply) =>
    sendDomainError(reply, 400, {
      code: "invalid_request",
      message: "账户操作失败，请检查配置。",
    });
  const params = (request: FastifyRequest) =>
    request.params as {
      providerId: string;
      accountId: string;
      loginId: string;
    };
  const systemAccount = {
    id: "system",
    kind: "system" as const,
    paused: false,
    createdAt: "1970-01-01T00:00:00.000Z",
  };
  const defaultProviders = ["codex", "claude", "antigravity"] as const;
  const accountFor = (providerId: string, accountId: string) => {
    agentEngineIdSchema.parse(providerId);
    agentAccountIdSchema.parse(accountId);
    const account = options.store
      .getState()
      .agents[providerId]?.accounts.find((item) => item.id === accountId);
    if (account) return account;
    if (
      accountId === "system" &&
      defaultProviders.includes(
        providerId as (typeof defaultProviders)[number],
      ) &&
      !options.store.getState().agents[providerId]
    )
      return systemAccount;
    throw new Error("Account not found");
  };
  const overview = async (refresh = false, statusRefresh = refresh) => {
    const state = options.store.getState();
    const agents = { ...state.agents };
    for (const id of defaultProviders)
      agents[id] ??= agentConfigSchema.parse({ accounts: [systemAccount] });
    return {
      autoSwitchAccounts: state.autoSwitchAccounts,
      providers: await Promise.all(
        Object.entries(agents)
          .filter(
            ([id]) => !["grok", "claude-acp", "antigravity-acp"].includes(id),
          )
          .map(async ([id, config]) => ({
            id,
            accounts: config.accounts,
            activeAccountId: config.activeAccountId,
            accountStatuses: Object.fromEntries(
              await Promise.all(
                config.accounts.map(
                  async (account) =>
                    [
                      account.id,
                      await options.statuses.read(id, account, statusRefresh),
                    ] as const,
                ),
              ),
            ),
          })),
      ),
      usageProviders: (await options.usage.all(refresh)).map((item) => ({
        ...item,
        ...(["zcode", "minimax"].includes(item.providerId) &&
        state.usageProviders?.[item.providerId as "zcode" | "minimax"]?.region
          ? {
              region:
                state.usageProviders[item.providerId as "zcode" | "minimax"]
                  ?.region,
            }
          : {}),
      })),
    };
  };
  const prefix = "/api/provider-accounts";
  const guarded = (
    handler: (request: FastifyRequest, reply: FastifyReply) => unknown,
  ) =>
    authenticated(async (request, reply) => {
      try {
        return await handler(request, reply);
      } catch {
        return invalid(reply);
      }
    });
  app.get(
    `${prefix}/overview`,
    guarded((request) =>
      overview(
        (request.query as { refresh?: string }).refresh === "1",
        (request.query as { refresh?: string; statusRefresh?: string })
          .refresh === "1" ||
          (request.query as { statusRefresh?: string }).statusRefresh === "1",
      ),
    ),
  );
  app.put(
    `${prefix}/settings`,
    guarded(async (request) => {
      const input = z
        .object({ autoSwitchAccounts: z.boolean() })
        .strict()
        .parse(request.body);
      await options.store.setAutoSwitchAccounts(input.autoSwitchAccounts);
      return { ok: true };
    }),
  );
  app.put(
    `${prefix}/providers/:providerId/accounts/order`,
    guarded(async (request) => {
      const { providerId } = params(request);
      const input = z
        .object({ accountIds: z.array(z.string()) })
        .strict()
        .parse(request.body);
      await options.store.reorderAccounts(providerId, input.accountIds);
      return { ok: true };
    }),
  );
  app.post(
    `${prefix}/providers/:providerId/accounts`,
    guarded(async (request) => {
      const { providerId } = params(request);
      if (!["codex", "claude"].includes(providerId))
        throw new Error("Unsupported provider");
      if (!options.store.getState().agents[providerId])
        await options.store.updateAgentConfig(providerId, {});
      const input = z
        .object({ label: z.string().min(1).max(200).optional() })
        .strict()
        .parse(request.body ?? {});
      const account = await options.store.addManagedAccount(
        providerId,
        input.label === undefined ? {} : { label: input.label },
      );
      try {
        await createManagedAccountDirectory(
          options.dataRoot,
          providerId,
          account.id,
        );
      } catch (error) {
        await options.store.removeManagedAccount(providerId, account.id);
        throw error;
      }
      return account;
    }),
  );
  app.patch(
    `${prefix}/providers/:providerId/accounts/:accountId`,
    guarded(async (request) => {
      const { providerId, accountId } = params(request);
      accountFor(providerId, accountId);
      if (!options.store.getState().agents[providerId])
        await options.store.updateAgentConfig(providerId, {});
      const input = z
        .object({
          label: z.string().min(1).max(200).nullable().optional(),
          paused: z.boolean().optional(),
          active: z.boolean().optional(),
        })
        .strict()
        .parse(request.body);
      if (input.label !== undefined || input.paused !== undefined)
        await options.store.updateAccount(providerId, accountId, {
          ...(input.label !== undefined ? { label: input.label } : {}),
          ...(input.paused !== undefined ? { paused: input.paused } : {}),
        });
      if (input.active === true)
        await options.store.setActiveAccount(providerId, accountId);
      if (providerId === "codex" && input.active === true)
        options.invalidateCodexProbe?.();
      return { ok: true };
    }),
  );
  app.delete(
    `${prefix}/providers/:providerId/accounts/:accountId`,
    guarded(async (request) => {
      const { providerId, accountId } = params(request);
      if (
        accountFor(providerId, accountId).kind !== "managed" ||
        options.login.hasPending(providerId, accountId)
      )
        throw new Error("Account in use");
      const unlock = options.activity.lock(providerId, accountId);
      try {
        if (providerId === "claude")
          await logoutManagedClaude(options.dataRoot, accountId);
        const staged = await quarantineManagedAccountDirectory(
          options.dataRoot,
          providerId,
          accountId,
        );
        try {
          await options.store.removeManagedAccount(providerId, accountId);
        } catch (error) {
          await staged.rollback();
          throw error;
        }
        await staged.commit();
        options.statuses.invalidate(providerId, accountId);
        if (providerId === "codex") options.invalidateCodexProbe?.();
        return { ok: true };
      } finally {
        unlock();
      }
    }),
  );
  app.post(
    `${prefix}/providers/:providerId/add-sessions`,
    guarded(async (request) => {
      const { providerId } = params(request);
      if (!["codex", "claude"].includes(providerId))
        throw new Error("Unsupported provider");
      const input = z
        .object({
          method: z
            .enum(["chatgpt", "chatgptDeviceCode", "apiKey", "claude"])
            .optional(),
          apiKey: z.string().min(1).max(8192).optional(),
        })
        .strict()
        .parse(request.body ?? {});
      const method: LoginMethod =
        input.method ?? (providerId === "claude" ? "claude" : "chatgpt");
      if (
        (providerId === "claude" &&
          method !== "claude" &&
          method !== "apiKey") ||
        (providerId === "codex" && method === "claude")
      )
        throw new Error("Unsupported login method");
      return options.login.startAdd(providerId, method, input.apiKey);
    }),
  );
  app.post(
    `${prefix}/providers/:providerId/accounts/:accountId/login`,
    guarded(async (request) => {
      const { providerId, accountId } = params(request);
      if (accountFor(providerId, accountId).kind !== "managed")
        throw new Error("Managed account required");
      const input = z
        .object({
          method: z.enum(["chatgpt", "chatgptDeviceCode", "apiKey", "claude"]),
          apiKey: z.string().min(1).max(8192).optional(),
        })
        .strict()
        .parse(request.body);
      if (
        (providerId === "claude" &&
          input.method !== "claude" &&
          input.method !== "apiKey") ||
        (providerId === "codex" && input.method === "claude") ||
        !["codex", "claude"].includes(providerId)
      )
        throw new Error("Unsupported login method");
      return options.login.start(
        providerId,
        accountId,
        input.method as LoginMethod,
        input.apiKey,
      );
    }),
  );
  app.get(
    `${prefix}/login-sessions/:loginId`,
    guarded(
      (request) =>
        options.login.get(params(request).loginId) ?? { status: "not-found" },
    ),
  );
  app.delete(
    `${prefix}/login-sessions/:loginId`,
    guarded(async (request) => ({
      ok: await options.login.cancel(params(request).loginId),
    })),
  );
  app.post(
    `${prefix}/providers/:providerId/accounts/:accountId/logout`,
    guarded(async (request) => {
      const { providerId, accountId } = params(request);
      if (
        accountFor(providerId, accountId).kind !== "managed" ||
        options.login.hasPending(providerId, accountId)
      )
        throw new Error("Account in use");
      const unlock = options.activity.lock(providerId, accountId);
      try {
        if (providerId === "claude")
          await logoutManagedClaude(options.dataRoot, accountId);
        else if (providerId === "codex") await options.logoutCodex(accountId);
        else throw new Error("Unsupported provider");
        options.statuses.invalidate(providerId, accountId);
        if (providerId === "codex") options.invalidateCodexProbe?.();
        return { ok: true };
      } finally {
        unlock();
      }
    }),
  );
  app.post(
    `${prefix}/providers/:providerId/accounts/:accountId/refresh-usage`,
    guarded(async (request) => {
      const { providerId, accountId } = params(request);
      return options.statuses.read(
        providerId,
        accountFor(providerId, accountId),
        true,
      );
    }),
  );
  app.post(
    `${prefix}/refresh-all`,
    guarded(() => overview(true)),
  );
  app.put(
    `${prefix}/usage-providers/:providerId/config`,
    guarded(async (request) => {
      const provider = z
        .enum(["deepseek", "zcode", "opencode-go", "minimax", "cursor", "grok"])
        .parse(params(request).providerId);
      const input = z
        .object({
          enabled: z.boolean(),
          connectionMode: z.enum(["reuse-provider", "dedicated-key"]),
          region: z.enum(["cn", "overseas"]).optional(),
          model: z.string().trim().min(1).max(200).optional(),
          credentialKind: z.enum(["api-key", "cookie"]).optional(),
          workspaceId: z
            .string()
            .regex(/^(org|wrk|wk)_[A-Za-z0-9]+$/)
            .optional(),
          secret: z.string().min(1).max(8192).nullable().optional(),
        })
        .strict()
        .parse(request.body);
      if (provider !== "deepseek" && input.connectionMode === "reuse-provider")
        throw new Error("Unsupported connection mode");
      if (provider !== "minimax" && input.model !== undefined)
        throw new Error("Unsupported model");
      if (
        provider !== "opencode-go" &&
        (input.credentialKind !== undefined || input.workspaceId !== undefined)
      )
        throw new Error("Unsupported credential type");
      if (input.secret !== undefined)
        await options.secrets.set(provider, input.secret);
      await options.store.setUsageProviderConfig(provider, {
        enabled: input.enabled,
        connectionMode: input.connectionMode,
        ...(input.region ? { region: input.region } : {}),
        ...(input.model ? { model: input.model } : {}),
        ...(input.credentialKind
          ? { credentialKind: input.credentialKind }
          : {}),
        ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
      });
      options.usage.invalidate(provider);
      return { ok: true };
    }),
  );
  app.post(
    `${prefix}/usage-providers/:providerId/refresh`,
    guarded((request) => {
      const id = z
        .enum([
          "deepseek",
          "zcode",
          "opencode-go",
          "minimax",
          "copilot",
          "cursor",
          "grok",
        ])
        .parse(params(request).providerId);
      return options.usage.get(id, true);
    }),
  );
}
