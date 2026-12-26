import {
  type CodexRunnerConfig,
  agentRunnerDefaultsUpdateSchema,
  codexRunnerConfigSchema,
} from "@zora/shared";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { getManagedAccountDirectory } from "../agent/accounts/account-dirs.js";
import type { ExternalAgentRunner } from "../agent/runners/types.js";
import type { RuntimeAgentRunnerConfigStore } from "../config/runtime-agent-runner-config.js";
import type { RequestAuthenticator } from "../database/user.js";
import { requireAuth, sendDomainError } from "./route-helpers.js";

export function registerAgentRunnerRoutes(
  app: FastifyInstance,
  options: {
    auth: RequestAuthenticator;
    store: RuntimeAgentRunnerConfigStore;
    runners: readonly ExternalAgentRunner[];
    detectInstalled?: () => Promise<void>;
    dataRoot?: string;
  },
) {
  const { store, runners } = options;
  const prefix = "/api/agent-runners";
  const patchSchema = codexRunnerConfigSchema
    .partial()
    .extend({
      binaryPath: codexRunnerConfigSchema.shape.binaryPath
        .nullable()
        .transform((path) => path ?? undefined),
      workspaceDir: codexRunnerConfigSchema.shape.workspaceDir
        .nullable()
        .transform((path) => path ?? undefined),
      defaultModel: codexRunnerConfigSchema.shape.defaultModel
        .nullable()
        .transform((model) => model ?? undefined),
    })
    .strict();
  const overview = async () => {
    await options.detectInstalled?.();
    const {
      defaultEngine,
      defaultReasoningEffort,
      runners: configs,
    } = store.getState();
    return {
      defaultEngine,
      defaultReasoningEffort,
      runners: await Promise.all(
        runners.map(async (runner) => {
          const config = await runnerConfig(runner.id);
          return {
            id: runner.id,
            displayName: runner.displayName,
            description: runner.description,
            enabled: configs[runner.id].enabled,
            config,
            probe: runner.cachedProbe ?? null,
            rateLimits: runner.cachedRateLimits ?? null,
          };
        }),
      ),
    };
  };
  const authenticated =
    (handler: (request: FastifyRequest, reply: FastifyReply) => unknown) =>
    async (request: FastifyRequest, reply: FastifyReply) => {
      if (await requireAuth(options.auth, request, reply))
        return handler(request, reply);
    };
  const forRunner = (
    handler: (
      runner: ExternalAgentRunner,
      request: FastifyRequest,
      reply: FastifyReply,
    ) => unknown,
  ) =>
    authenticated((request, reply) => {
      const id = (request.params as { id: string }).id;
      const runner = runners.find((entry) => entry.id === id);
      if (!runner)
        return sendDomainError(reply, 404, {
          code: "invalid_request",
          message: "找不到 Agent 驱动。",
        });
      return handler(runner, request, reply);
    });
  const invalid = (reply: FastifyReply) =>
    sendDomainError(reply, 400, {
      code: "invalid_request",
      message: "Agent 驱动配置无效。",
    });
  const refresh = (request: FastifyRequest) =>
    (request.query as { refresh?: string }).refresh === "1";
  const runnerConfig = async (id: string) => {
    const state = store.getState();
    if (id !== "codex") return state.runners[id] as CodexRunnerConfig;
    const config = state.runners.codex;
    if (!options.dataRoot)
      return {
        ...config,
        activeAccountId: state.agents.codex?.activeAccountId ?? "system",
      };
    const activeAccountId = state.agents.codex?.activeAccountId ?? "system";
    if (activeAccountId === "system") return { ...config, activeAccountId };
    const managedHome = await getManagedAccountDirectory(
      options.dataRoot,
      "codex",
      activeAccountId,
    );
    return { ...config, activeAccountId, managedHome };
  };

  app.get(prefix, authenticated(overview));
  app.put(
    `${prefix}/defaults`,
    authenticated(async (request, reply) => {
      const patch = agentRunnerDefaultsUpdateSchema
        .strict()
        .safeParse(request.body);
      if (!patch.success) return invalid(reply);
      try {
        await options.detectInstalled?.();
        await store.updateDefaults(patch.data);
        return overview();
      } catch (error) {
        if (error instanceof Error && error.message === "agent_runner_disabled")
          return invalid(reply);
        throw error;
      }
    }),
  );
  app.put(
    `${prefix}/:id/config`,
    forRunner(async (runner, request, reply) => {
      const patch = patchSchema.safeParse(request.body);
      if (!patch.success) return invalid(reply);
      try {
        await store.updateRunnerConfig(
          runner.id,
          patch.data as Partial<CodexRunnerConfig>,
          (config) => runner.validateConfig(config),
        );
        return overview();
      } catch {
        return invalid(reply);
      }
    }),
  );
  app.get(
    `${prefix}/:id/probe`,
    forRunner(async (runner, request) =>
      runner.probe(await runnerConfig(runner.id), refresh(request)),
    ),
  );
  app.get(
    `${prefix}/:id/rate-limits`,
    forRunner(async (runner, request, reply) => {
      try {
        return await runner.readRateLimits(
          await runnerConfig(runner.id),
          refresh(request),
        );
      } catch {
        return sendDomainError(reply, 503, {
          code: "run_failed",
          message: "暂时无法读取 Agent 额度。",
        });
      }
    }),
  );
  app.post(
    `${prefix}/:id/test`,
    forRunner(async (runner, request, reply) => {
      const draft = patchSchema.safeParse(request.body ?? {});
      if (!draft.success) return invalid(reply);
      const activeConfig = await runnerConfig(runner.id);
      const config = {
        ...codexRunnerConfigSchema.parse({
          ...activeConfig,
          ...draft.data,
        }),
        ...(runner.id === "codex"
          ? {
              activeAccountId: (
                activeConfig as CodexRunnerConfig & { activeAccountId?: string }
              ).activeAccountId,
              managedHome: (
                activeConfig as CodexRunnerConfig & { managedHome?: string }
              ).managedHome,
            }
          : {}),
      };
      return runner.testConnection(config);
    }),
  );
}
