import type { ProviderSettingsResponse } from "@zora/shared";
import type { FastifyInstance } from "fastify";
import { requireAuth } from "./route-helpers.js";

import {
  classifyProviderModel,
  getProviderAddon,
  isKnownProviderProtocol,
} from "../addons/registry.js";
import type { ProviderConnection } from "../config/env.js";
import { resolveProxyPatch } from "../config/runtime-provider-config.js";
import { isBuiltinConnection } from "../providers/builtin-registry.js";
import { testProviderConnection } from "./provider-connection-test.js";

import {
  type ProviderRouteOptions,
  connectionSettingsSchema,
  createSchema,
  importModelsSchema,
  publicProvider,
  sameEffectiveProxy,
} from "./provider-settings-schemas.js";

export function registerProviderConnectionRoutes(
  app: FastifyInstance,
  options: ProviderRouteOptions,
  findConnection: (id: string) => ProviderConnection | undefined,
  providerSettingsResponse: (
    connections?: ProviderConnection[],
  ) => ProviderSettingsResponse,
) {
  app.post("/api/provider-settings/test-connection", async (request, reply) => {
    if (!(await requireAuth(options.auth, request, reply))) return reply;
    const parsed = connectionSettingsSchema
      .pick({
        connectionId: true,
        providerId: true,
        newProvider: true,
        baseUrl: true,
        apiKey: true,
        protocol: true,
        proxy: true,
        midjourneyConfig: true,
        imageSearchConfig: true,
      })
      .partial()
      .safeParse(request.body);
    if (!parsed.success)
      return reply.code(400).send({ message: "测试连接参数无效。" });
    const draft = parsed.data;
    const saved = draft.connectionId
      ? findConnection(draft.connectionId)
      : undefined;
    const isNewConnection =
      !saved && draft.newProvider === true && !!draft.providerId;
    if (draft.connectionId && !saved && !isNewConnection)
      return reply.code(404).send({ message: "连接不存在。" });
    if (saved && !options.store.isConnectionEnabled(saved))
      return reply.code(404).send({ message: "连接不存在。" });
    if (
      saved &&
      draft.apiKey === undefined &&
      ((draft.baseUrl !== undefined && draft.baseUrl !== saved.baseUrl) ||
        (draft.protocol !== undefined && draft.protocol !== saved.protocol) ||
        (draft.imageSearchConfig !== undefined &&
          draft.imageSearchConfig.engine !== saved.imageSearchConfig?.engine) ||
        (draft.midjourneyConfig?.authMode !== undefined &&
          (draft.midjourneyConfig.authMode ?? "bearer") !==
            (saved.midjourneyConfig?.authMode ?? "bearer")))
    )
      return reply.code(400).send({
        message: "修改地址、协议或认证方式后，请重新输入 API Key 再测试。",
      });
    const baseUrl = draft.baseUrl ?? saved?.baseUrl;
    const apiKey = draft.apiKey ?? saved?.apiKey;
    const protocol = draft.protocol ?? saved?.protocol;
    if (
      !baseUrl ||
      !apiKey ||
      /[\r\n]/.test(apiKey) ||
      !protocol ||
      !isKnownProviderProtocol(protocol)
    )
      return reply
        .code(400)
        .send({ message: "请填写有效的协议、地址和 API Key。" });
    if (
      saved &&
      isBuiltinConnection(saved) &&
      (baseUrl !== saved.baseUrl || protocol !== saved.protocol)
    )
      return reply.code(400).send({ message: "内置连接的地址和协议固定。" });
    try {
      const proxy = draft.proxy
        ? resolveProxyPatch(saved?.proxy, draft.proxy)
        : saved?.proxy;
      if (
        saved &&
        draft.apiKey === undefined &&
        draft.proxy &&
        !sameEffectiveProxy(saved.proxy, proxy)
      )
        return reply.code(400).send({
          message: "修改代理后，请重新输入 API Key 再测试。",
        });
      return reply.send(
        await testProviderConnection(
          {
            providerId: saved?.providerId ?? draft.providerId ?? "temporary",
            connectionId:
              saved?.connectionId ?? draft.connectionId ?? "temporary",
            enabled: true,
            models: [],
            capabilities: [],
            baseUrl,
            apiKey,
            protocol,
            proxy,
            midjourneyConfig: draft.midjourneyConfig ?? saved?.midjourneyConfig,
            imageSearchConfig:
              draft.imageSearchConfig ?? saved?.imageSearchConfig,
          },
          saved?.baseUrl === baseUrl ? new URL(baseUrl).origin : undefined,
        ),
      );
    } catch {
      return reply.code(400).send({ message: "测试连接配置无效。" });
    }
  });

  app.patch<{ Params: { connectionId: string }; Body: unknown }>(
    "/api/provider-settings/connections/:connectionId",
    async (request, reply) => {
      const user = await requireAuth(options.auth, request, reply);
      if (!user) return reply;
      const parsed = importModelsSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply
          .code(400)
          .send({ message: "Models must be a non-empty array of model IDs." });
      }
      const connection = findConnection(request.params.connectionId);
      if (!connection || !options.store.isConnectionEnabled(connection)) {
        return reply
          .code(404)
          .send({ message: "Provider connection not found." });
      }
      if (
        isBuiltinConnection(connection) &&
        Object.keys(parsed.data.modelRules ?? {}).length
      )
        return reply.code(400).send({
          message:
            "Built-in model rules are owned by their dedicated provider.",
        });
      if (
        getProviderAddon(connection) &&
        parsed.data.models.some(
          (model) =>
            classifyProviderModel(connection, model) !==
            connection.capabilities[0],
        )
      ) {
        return reply.code(400).send({
          message: "Model category does not match this add-on connection.",
        });
      }
      try {
        const connections = await options.store.update([
          {
            connectionId: connection.connectionId,
            baseUrl: connection.baseUrl,
            models: [...new Set(parsed.data.models)],
            ...(parsed.data.modelRules
              ? { modelRules: parsed.data.modelRules }
              : {}),
            ...(parsed.data.modelContexts
              ? { modelContexts: parsed.data.modelContexts }
              : {}),
          },
        ]);
        options.onChange(connections);
        return reply.send(providerSettingsResponse(connections));
      } catch (error) {
        app.log.error({ err: error }, "Failed to import provider models");
        return reply.code(500).send({ message: "Failed to save models." });
      }
    },
  );

  app.post<{ Body: unknown }>(
    "/api/provider-settings/connections",
    async (request, reply) => {
      const user = await requireAuth(options.auth, request, reply);
      if (!user) return reply;
      const parsed = createSchema.safeParse(request.body);
      if (!parsed.success || !isKnownProviderProtocol(parsed.data.protocol))
        return reply.code(400).send({ message: "Invalid provider settings." });
      try {
        const { connection, created } = await options.store.createConnection(
          parsed.data,
        );
        if (created) options.onChange(options.store.getConnections());
        return reply.code(created ? 201 : 200).send({
          ...providerSettingsResponse(),
          connection: publicProvider(connection),
        });
      } catch (error) {
        if (
          error instanceof Error &&
          (error.message.startsWith("Invalid provider settings") ||
            error.message.startsWith("Unknown provider ID"))
        )
          return reply.code(400).send({ message: error.message });
        if (
          error instanceof Error &&
          (error.message.startsWith("Connection ID is already in use") ||
            error.message.startsWith("Provider ID is already in use"))
        )
          return reply.code(409).send({ message: error.message });
        if (
          error instanceof Error &&
          error.message.startsWith("Could not allocate")
        )
          return reply.code(503).send({ message: error.message });
        app.log.error({ err: error }, "Failed to create provider connection");
        return reply
          .code(500)
          .send({ message: "Failed to create provider connection." });
      }
    },
  );

  app.delete<{ Params: { connectionId: string } }>(
    "/api/provider-settings/:connectionId",
    async (request, reply) => {
      const user = await requireAuth(options.auth, request, reply);
      if (!user) return reply;
      const connection = findConnection(request.params.connectionId);
      if (connection && !options.store.isConnectionEnabled(connection))
        return reply
          .code(404)
          .send({ message: "Provider connection not found." });
      if (connection && isBuiltinConnection(connection)) {
        return reply.code(400).send({
          message: `${connection.providerId} is built in and cannot be deleted. Clear its API key to deactivate it.`,
        });
      }
      try {
        const connections = await options.store.deleteConnection(
          request.params.connectionId,
        );
        options.onChange(connections);
        return reply.send(providerSettingsResponse(connections));
      } catch (error) {
        if (
          error instanceof Error &&
          error.message === "Provider connection not found."
        ) {
          return reply.code(404).send({ message: error.message });
        }
        app.log.error({ err: error }, "Failed to delete provider connection");
        return reply
          .code(500)
          .send({ message: "Failed to delete provider connection." });
      }
    },
  );
}
