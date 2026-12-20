import type { FastifyInstance, FastifyReply } from "fastify";
import { isZodError, requireAuth, sendDomainError } from "./route-helpers.js";

import {
  workspaceSettingsResponseSchema,
  workspaceSettingsUpdateRequestSchema,
} from "@zora/shared";

import type { RequestAuthenticator } from "../database/user.js";
import type { ViewerService } from "../features/bootstrap/ensure-user-foundation.js";
import {
  type SettingsService,
  SettingsServiceError,
} from "../features/settings/settings-service.js";

export async function registerSettingsRoutes(
  app: FastifyInstance,
  options: {
    auth: RequestAuthenticator;
    settingsService: SettingsService;
    viewerService: ViewerService;
  },
) {
  app.get("/api/workspace/settings", async (request, reply) => {
    try {
      const user = await requireAuth(options.auth, request, reply);
      if (!user) return reply;

      const viewer = await options.viewerService.ensureViewer(user);
      const settings = await options.settingsService.getWorkspaceSettings(
        user,
        viewer.workspace.id,
      );

      return reply
        .code(200)
        .send(workspaceSettingsResponseSchema.parse({ settings }));
    } catch (error) {
      return sendSettingsError(error, reply);
    }
  });

  app.put("/api/workspace/settings", async (request, reply) => {
    try {
      const user = await requireAuth(options.auth, request, reply);
      if (!user) return reply;

      const payload = workspaceSettingsUpdateRequestSchema.parse(request.body);
      const viewer = await options.viewerService.ensureViewer(user);
      const settings = await options.settingsService.updateWorkspaceSettings(
        user,
        viewer.workspace.id,
        payload,
      );

      return reply
        .code(200)
        .send(workspaceSettingsResponseSchema.parse({ settings }));
    } catch (error) {
      return sendSettingsError(error, reply);
    }
  });
}

function sendSettingsError(error: unknown, reply: FastifyReply) {
  if (error instanceof SettingsServiceError) {
    return sendDomainError(reply, error.statusCode, {
      code: error.code,
      message: error.message,
    });
  }

  if (isZodError(error)) {
    return reply.code(400).send({
      issues: error.issues,
      message: "Invalid request body",
    });
  }

  return sendDomainError(reply, 500, {
    code: "application_error",
    message: "Internal server error.",
  });
}
