import {
  agentConfigSchema,
  agentEngineIdSchema,
  agentRunnerDefaultsUpdateSchema,
} from "@zora/shared";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { createAgentCatalog } from "../agent-registry/catalog.js";
import type { createAgentDetector } from "../agent-registry/detector.js";
import type { createAgentIcons } from "../agent-registry/icons.js";
import type { createAgentInstaller } from "../agent-registry/installer.js";
import type { createAcpAuthService } from "../agent/runners/acp/auth.js";
import type { RuntimeAgentRunnerConfigStore } from "../config/runtime-agent-runner-config.js";
import type { RequestAuthenticator } from "../database/user.js";
import { requireAuth, sendDomainError } from "./route-helpers.js";

export function registerAgentCenterRoutes(
  app: FastifyInstance,
  options: {
    auth: RequestAuthenticator;
    store: RuntimeAgentRunnerConfigStore;
    catalog: ReturnType<typeof createAgentCatalog>;
    detector: ReturnType<typeof createAgentDetector>;
    installer: ReturnType<typeof createAgentInstaller>;
    icons: ReturnType<typeof createAgentIcons>;
    acpAuth?: ReturnType<typeof createAcpAuthService>;
  },
) {
  const auth =
    (handler: (request: FastifyRequest, reply: FastifyReply) => unknown) =>
    async (request: FastifyRequest, reply: FastifyReply) => {
      if (await requireAuth(options.auth, request, reply))
        return handler(request, reply);
    };
  const invalid = (reply: FastifyReply, message = "智能体请求无效。") =>
    sendDomainError(reply, 400, { code: "invalid_request", message });
  const id = (request: FastifyRequest) => (request.params as { id: string }).id;
  const validId = (value: string) =>
    agentEngineIdSchema.safeParse(value).success && value !== "builtin";
  const overview = async (refresh = false) => {
    const catalog = await options.catalog.getCatalog(refresh);
    const detections = await options.detector.detect(
      catalog,
      options.store.getDetectionConfigs(),
      refresh,
    );
    const state = options.store.setDetectedAgents(detections);
    return {
      defaultEngine: state.defaultEngine,
      defaultReasoningEffort: state.defaultReasoningEffort,
      globalPermissionMode: state.globalPermissionMode,
      agents: Object.entries(state.agents).map(([agentId, config]) => ({
        id: agentId,
        config,
      })),
      catalog,
      detections,
    };
  };
  app.get(
    "/api/agent-center/overview",
    auth((request) =>
      overview((request.query as { refresh?: string }).refresh === "1"),
    ),
  );
  app.get(
    "/api/agent-registry/icons/:id",
    auth(async (request, reply) => {
      const agentId = id(request);
      if (!validId(agentId)) return invalid(reply);
      const icon = await options.icons.getIcon(
        agentId,
        await options.catalog.getCatalog(),
      );
      if (!icon) return reply.code(404).send();
      return reply
        .header("Content-Security-Policy", "sandbox")
        .header("X-Content-Type-Options", "nosniff")
        .type("image/svg+xml")
        .send(icon);
    }),
  );
  app.put(
    "/api/agent-center/defaults",
    auth(async (request, reply) => {
      const patch = agentRunnerDefaultsUpdateSchema
        .strict()
        .safeParse(request.body);
      if (!patch.success) return invalid(reply);
      try {
        await options.store.updateDefaults(patch.data);
        return overview();
      } catch {
        return invalid(reply);
      }
    }),
  );
  const configPatch = agentConfigSchema
    .innerType()
    .partial()
    .extend({
      binaryPath: agentConfigSchema
        .innerType()
        .shape.binaryPath.unwrap()
        .nullable()
        .transform((value) => value ?? undefined)
        .optional(),
      defaultModel: agentConfigSchema
        .innerType()
        .shape.defaultModel.unwrap()
        .nullable()
        .transform((value) => value ?? undefined)
        .optional(),
      workspaceDir: agentConfigSchema
        .innerType()
        .shape.workspaceDir.unwrap()
        .nullable()
        .transform((value) => value ?? undefined)
        .optional(),
    })
    .omit({
      accounts: true,
      activeAccountId: true,
      managedInstall: true,
      explicitlyDisabled: true,
    })
    .strict();
  app.put(
    "/api/agent-center/agents/:id/config",
    auth(async (request, reply) => {
      const agentId = id(request);
      const patch = configPatch.safeParse(request.body);
      if (!validId(agentId) || !patch.success) return invalid(reply);
      const catalog = await options.catalog.getCatalog();
      if (!catalog.some((item) => item.id === agentId))
        return reply.code(404).send();
      try {
        await options.store.updateAgentConfig(agentId, patch.data);
        return overview();
      } catch {
        return invalid(reply);
      }
    }),
  );
  app.get(
    "/api/agent-center/agents/:id/models",
    auth(async (request, reply) => {
      const agentId = id(request);
      const accountId =
        (request.query as { accountId?: string }).accountId ?? "system";
      if (!validId(agentId) || agentId === "codex" || !options.acpAuth)
        return invalid(reply);
      try {
        return await options.acpAuth.models(agentId, accountId);
      } catch {
        return sendDomainError(reply, 503, {
          code: "run_failed",
          message: "无法获取智能体模型，请检查登录状态。",
        });
      }
    }),
  );
  app.post(
    "/api/agent-center/agents/:id/auth-sessions",
    auth(async (request, reply) => {
      const agentId = id(request);
      if (!validId(agentId) || agentId === "codex" || !options.acpAuth)
        return invalid(reply);
      try {
        return await options.acpAuth.open(agentId);
      } catch {
        return invalid(reply, "无法启动智能体登录。");
      }
    }),
  );
  app.post(
    "/api/agent-center/auth-sessions/:id/authenticate",
    auth((request, reply) => {
      const body = z
        .object({ methodId: z.string().min(1).max(200) })
        .strict()
        .safeParse(request.body);
      if (!body.success || !options.acpAuth) return invalid(reply);
      try {
        return options.acpAuth.start(id(request), body.data.methodId);
      } catch {
        return invalid(reply);
      }
    }),
  );
  app.get(
    "/api/agent-center/auth-sessions/:id",
    auth(
      (request, reply) => options.acpAuth?.get(id(request)) ?? invalid(reply),
    ),
  );
  app.delete(
    "/api/agent-center/auth-sessions/:id",
    auth(async (request, reply) => {
      if (!options.acpAuth) return invalid(reply);
      await options.acpAuth.close(id(request));
      return { ok: true };
    }),
  );
  for (const operation of ["install", "update", "uninstall"] as const) {
    const handler = auth(async (request, reply) => {
      const agentId = id(request);
      if (!validId(agentId)) return invalid(reply);
      try {
        return (await options.installer[operation](agentId)) ?? { ok: true };
      } catch {
        return sendDomainError(reply, 400, {
          code: "invalid_request",
          message: "智能体操作失败，请检查安装条件。",
        });
      }
    });
    const route = `/api/agent-center/agents/:id/${operation}`;
    if (operation === "uninstall") app.delete(route, handler);
    else app.post(route, handler);
  }
  app.get(
    "/api/agent-center/agents/:id/install-status",
    auth((request, reply) => {
      const agentId = id(request);
      if (!validId(agentId) || agentId === "codex") return invalid(reply);
      return options.installer.getInstallStatus(agentId) ?? { status: "idle" };
    }),
  );
}
