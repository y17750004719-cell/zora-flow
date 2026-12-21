import type { FastifyInstance } from "fastify";
import { classifyProviderModel } from "../addons/registry.js";
import { createDefaultModelSpecifier } from "../agent/deep-agent.js";
import { resolveAgentThinking } from "../agent/model-thinking.js";
import { resolveModelContext } from "../config/model-profiles.js";

import {
  type ModelInfo,
  classifyConnectionModel,
  modelListResponseSchema,
} from "@zora/shared";
import {
  type ServerEnv,
  providerConnectionRoute,
  resolveChatConnection,
} from "../config/env.js";
import type { RequestAuthenticator } from "../database/user.js";
import type { ViewerService } from "../features/bootstrap/ensure-user-foundation.js";
import type { SettingsService } from "../features/settings/settings-service.js";

export async function registerModelRoutes(
  app: FastifyInstance,
  env: ServerEnv,
  options: {
    auth?: RequestAuthenticator;
    settingsService?: SettingsService;
    viewerService?: ViewerService;
  } = {},
) {
  app.get("/api/models", async (request, reply) => {
    const models: ModelInfo[] = [];
    for (const connection of env.providerConnections) {
      if (
        !connection.enabled ||
        !connection.apiKey ||
        connection.protocol === "image-search"
      )
        continue;
      models.push(
        ...connection.models
          .filter(
            (model) => classifyProviderModel(connection, model) === "chat",
          )
          .map((model) => ({
            id: `${connection.providerId}/${providerConnectionRoute(connection)}:${model}`,
            name: model,
            displayName: model,
            model,
            provider: connection.providerId,
            providerId: connection.providerId,
            connectionId: connection.connectionId,
            protocol: connection.protocol,
            capabilities: connection.capabilities,
            thinking: resolveAgentThinking(
              model,
              connection.protocol,
              connection,
            ),
          })),
      );
    }
    const uniqueModels = [
      ...new Map(
        models.map((model) => [
          model.id,
          { ...model, context: resolveModelContext(model.id, env).profile },
        ]),
      ).values(),
    ];

    let configuredDefault = env.agentModel;
    if (
      options.auth &&
      options.settingsService &&
      options.viewerService &&
      request.headers.authorization
    ) {
      try {
        const user = await options.auth.authenticate(request);
        if (user) {
          const viewer = await options.viewerService.ensureViewer(user);
          configuredDefault = (
            await options.settingsService.getWorkspaceSettings(
              user,
              viewer.workspace.id,
            )
          ).defaultModel;
        }
      } catch {
        // Keep the server default when workspace settings are unavailable.
      }
    }

    let defaultModel: string | undefined;
    try {
      const resolved = createDefaultModelSpecifier({
        ...env,
        agentModel: configuredDefault,
      });
      if (uniqueModels.some((model) => model.id === resolved))
        defaultModel = resolved;
      else {
        const separator = resolved.lastIndexOf(":");
        const route = separator > 0 ? resolved.slice(0, separator) : "";
        const modelName = separator > 0 ? resolved.slice(separator + 1) : "";
        const connection = route.includes("/")
          ? resolveChatConnection(route, modelName, env.providerConnections)
          : undefined;
        if (connection) {
          const normalized = `${connection.providerId}/${providerConnectionRoute(connection)}:${modelName}`;
          if (uniqueModels.some((model) => model.id === normalized))
            defaultModel = normalized;
        }
      }
    } catch {
      // An invalid or ambiguous Auto route is represented by no default.
    }

    return reply.code(200).send(
      modelListResponseSchema.parse({
        ...(defaultModel ? { defaultModel } : {}),
        models: uniqueModels,
      }),
    );
  });
}
