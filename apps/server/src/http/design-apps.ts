import {
  designAppIdSchema,
  designAppResponseSchema,
  designAppToggleRequestSchema,
  designAppsResponseSchema,
} from "@zora/shared";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type {
  AuthenticatedUser,
  RequestAuthenticator,
} from "../database/user.js";
import type { ViewerService } from "../features/bootstrap/ensure-user-foundation.js";
import {
  DesignAppConflict,
  type DesignAppManager,
} from "../features/editors/design-app-manager.js";
import type { SettingsService } from "../features/settings/settings-service.js";
import { isZodError, requireAuth, sendDomainError } from "./route-helpers.js";

export function registerDesignAppsRoutes(
  app: FastifyInstance,
  options: {
    manager: DesignAppManager;
    auth: RequestAuthenticator;
    viewerService: ViewerService;
    settingsService: SettingsService;
  },
) {
  const prefix = "/api/design-apps";
  const { manager, auth, viewerService, settingsService } = options;
  const authorized =
    (
      run: (
        request: FastifyRequest,
        reply: FastifyReply,
        user: AuthenticatedUser,
      ) => unknown,
    ) =>
    async (request: FastifyRequest, reply: FastifyReply) => {
      reply.header("Cache-Control", "no-store");
      try {
        const user = await requireAuth(auth, request, reply);
        if (user) return await run(request, reply, user);
        return reply;
      } catch (error) {
        if (error instanceof DesignAppConflict)
          return sendDomainError(reply, 409, {
            code: "conflict",
            message: error.message,
          });
        if (isZodError(error))
          return sendDomainError(reply, 400, {
            code: "invalid_request",
            message: "设计应用请求参数无效。",
          });
        request.log.error({ err: error }, "Design app request failed");
        return sendDomainError(reply, 500, {
          code: "application_error",
          message: "设计应用操作失败，请重试。",
        });
      }
    };
  const appId = (request: FastifyRequest) =>
    designAppIdSchema.parse((request.params as { appId: unknown }).appId);
  app.get(
    prefix,
    authorized(() => designAppsResponseSchema.parse({ apps: manager.list() })),
  );
  app.patch(
    `${prefix}/:appId`,
    authorized(async (request, _reply, user) => {
      const id = appId(request);
      const { enabled } = designAppToggleRequestSchema.parse(request.body);
      const info = await manager.setEnabled(id, enabled, async () => {
        const viewer = await viewerService.ensureViewer(user);
        return settingsService.getWorkspaceSettings(user, viewer.workspace.id);
      });
      return designAppResponseSchema.parse({ app: info });
    }),
  );
  app.post(
    `${prefix}/:appId/verify`,
    authorized(async (request) =>
      designAppResponseSchema.parse({
        app: await manager.verify(appId(request)),
      }),
    ),
  );
  app.post(
    `${prefix}/:appId/install`,
    authorized((request, reply) => {
      const info = manager.install(appId(request));
      return reply.code(202).send(designAppResponseSchema.parse({ app: info }));
    }),
  );
}
