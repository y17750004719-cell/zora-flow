import type { ProviderSettingsResponse } from "@zora/shared";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAuth } from "./route-helpers.js";

import { providerAddons } from "../addons/registry.js";
import type { ProviderConnection } from "../config/env.js";
import type { RuntimeProviderConfigStore } from "../config/runtime-provider-config.js";
import type { RequestAuthenticator } from "../database/user.js";
import {
  environmentProxyLabel,
  setRuntimeGlobalOutboundProxy,
} from "../net/outbound-proxy.js";
import { getBuiltinProviders } from "../providers/builtin-registry.js";

import { registerProviderModelDiscoveryRoutes } from "./provider-model-discovery.js";
import { registerProviderConnectionRoutes } from "./provider-settings-connection-routes.js";
import {
  isValidBuiltinPatch,
  publicGlobalProxy,
  publicProvider,
  updateSchema,
} from "./provider-settings-schemas.js";

export async function registerProviderSettingsRoutes(
  app: FastifyInstance,
  options: {
    auth: RequestAuthenticator;
    store: RuntimeProviderConfigStore;
    onChange: (connections: ProviderConnection[]) => void;
    localPort?: number;
  },
) {
  function providerSettingsResponse(
    connections = options.store.getConnections(),
  ): ProviderSettingsResponse {
    const envProxyLabel = environmentProxyLabel();
    return {
      providers: connections
        .filter((connection) => options.store.isConnectionEnabled(connection))
        .map(publicProvider),
      builtinProviderIds: getBuiltinProviders()
        .filter((provider) => {
          const addon = providerAddons.find(
            (item) => item.builtin.providerId === provider.providerId,
          );
          return !addon || options.store.isAddonEnabled(addon.manifest.id);
        })
        .map((provider) => provider.providerId),
      globalProxy: publicGlobalProxy(options.store.getGlobalOutboundProxy()),
      envProxyConfigured: Boolean(envProxyLabel),
      ...(envProxyLabel ? { envProxyLabel } : {}),
    };
  }

  const findConnection = (connectionId: string) =>
    options.store
      .getConnections()
      .find((item) => item.connectionId === connectionId);

  app.get("/api/provider-settings", async (request, reply) => {
    const user = await requireAuth(options.auth, request, reply);
    if (!user) return reply;
    return reply.send(providerSettingsResponse());
  });

  app.put<{ Body: unknown }>(
    "/api/provider-settings/global-proxy",
    async (request, reply) => {
      const user = await requireAuth(options.auth, request, reply);
      if (!user) return reply;
      const parsed = z
        .object({
          enabled: z.boolean(),
          url: z.string().optional(),
          clearAuth: z.boolean().optional(),
        })
        .strict()
        .safeParse(request.body);
      if (!parsed.success)
        return reply
          .code(400)
          .send({ message: "Invalid global proxy settings." });
      try {
        const updated = await options.store.setGlobalOutboundProxy(parsed.data);
        setRuntimeGlobalOutboundProxy(updated, options.localPort);
        return reply.send({ globalProxy: publicGlobalProxy(updated) });
      } catch (error) {
        return reply.code(400).send({
          message:
            error instanceof Error
              ? error.message
              : "Invalid global proxy settings.",
        });
      }
    },
  );

  registerProviderConnectionRoutes(
    app,
    options,
    findConnection,
    providerSettingsResponse,
  );
  registerProviderModelDiscoveryRoutes(
    app,
    options,
    findConnection,
    providerSettingsResponse,
  );

  app.put<{ Body: unknown }>(
    "/api/provider-settings",
    async (request, reply) => {
      const user = await requireAuth(options.auth, request, reply);
      if (!user) return reply;

      const parsed = updateSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ message: "Invalid provider settings." });
      }
      if (
        parsed.data.providers.some((provider) => !isValidBuiltinPatch(provider))
      ) {
        return reply.code(400).send({
          message:
            "Built-in provider settings cannot change provider, endpoint, or supported capabilities.",
        });
      }

      try {
        const patches = parsed.data.providers;
        if (
          patches.some((patch) =>
            providerAddons.some(
              (addon) =>
                addon.connections.some(
                  (connection) =>
                    connection.connectionId === patch.connectionId,
                ) && !options.store.isAddonEnabled(addon.manifest.id),
            ),
          )
        )
          return reply
            .code(404)
            .send({ message: "Provider connection not found." });
        const connections = await options.store.update(patches);
        options.onChange(connections);
        return reply.send(providerSettingsResponse(connections));
      } catch (error) {
        if (
          error instanceof Error &&
          error.message.startsWith("Invalid provider settings")
        ) {
          return reply.code(400).send({ message: error.message });
        }
        if (
          error instanceof Error &&
          error.message.startsWith("Unknown provider")
        ) {
          return reply.code(404).send({ message: error.message });
        }
        app.log.error({ err: error }, "Failed to save provider settings");
        return reply
          .code(500)
          .send({ message: "Failed to save provider settings." });
      }
    },
  );
}
