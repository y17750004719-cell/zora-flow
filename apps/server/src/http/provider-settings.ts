import {
  type DiscoveredModelMetadata,
  type FetchModelsResponse,
  type ModelRules,
  type ProviderSettingsConnection,
  type ProviderSettingsResponse,
  classifyConnectionModel,
  classifyModel,
  imageSearchConnectionConfigSchema,
  midjourneyConnectionConfigSchema,
  normalizeGeminiBaseUrl,
  providerProxyConfigSchema,
  redactProxyUrl,
  stripProxyUrlCredentials,
  validateProxyUrl,
} from "@zora/shared";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAuth } from "./route-helpers.js";

function sameEffectiveProxy(
  saved: ProviderConnection["proxy"],
  next: ProviderConnection["proxy"],
) {
  const savedMode = saved?.mode ?? "inherit";
  const nextMode = next?.mode ?? "inherit";
  if (savedMode !== nextMode) return false;
  if (savedMode !== "custom") return true;
  if (!saved?.url || !next?.url) return false;
  try {
    return validateProxyUrl(saved.url) === validateProxyUrl(next.url);
  } catch {
    return false;
  }
}

import {
  classifyProviderModel,
  getProviderAddon,
  isKnownProviderProtocol,
  providerAddons,
} from "../addons/registry.js";
import type { ProviderConnection } from "../config/env.js";
import {
  type RuntimeProviderConfigStore,
  isHttpUrl,
  modelContextSettingSchema,
  modelRulesSettingSchema,
  resolveProxyPatch,
} from "../config/runtime-provider-config.js";
import type { RequestAuthenticator } from "../database/user.js";
import {
  environmentProxyLabel,
  resolveConnectionFetch,
  setRuntimeGlobalOutboundProxy,
} from "../net/outbound-proxy.js";
import {
  getBuiltinProviders,
  isBuiltinConnection,
} from "../providers/builtin-registry.js";
import { fetchDeepSeekModels } from "../providers/deepseek/deepseek-adapter.js";
import {
  DEEPSEEK_CONFIG,
  isDeepSeekConnection,
} from "../providers/deepseek/deepseek-config.js";
import { testProviderConnection } from "./provider-connection-test.js";

const connectionSettingsSchema = z
  .object({
    midjourneyConfig: z
      .custom<import("@zora/shared").MidjourneyConnectionConfig>(
        (value) => midjourneyConnectionConfigSchema.safeParse(value).success,
      )
      .transform((value) => midjourneyConnectionConfigSchema.parse(value))
      .optional(),
    imageSearchConfig: z
      .custom<import("@zora/shared").ImageSearchConnectionConfig>(
        (value) => imageSearchConnectionConfigSchema.safeParse(value).success,
      )
      .transform((value) => imageSearchConnectionConfigSchema.parse(value))
      .optional(),
    proxy: z
      .custom<import("@zora/shared").ProviderProxyConfig>(
        (value) => providerProxyConfigSchema.strict().safeParse(value).success,
      )
      .optional(),
    displayName: z.string().trim().max(120).optional(),
    modelContexts: z.record(z.string(), modelContextSettingSchema).optional(),
    connectionId: z
      .string()
      .min(1)
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
    baseUrl: z.string().url().refine(isHttpUrl),
    providerId: z
      .string()
      .min(1)
      .regex(/^[a-z0-9]+(?:[-_][a-z0-9]+)*$/i)
      .optional(),
    newProvider: z.boolean().optional(),
    protocol: z.string().min(1).max(64).optional(),
    capabilities: z
      .array(z.enum(["chat", "image", "video", "workflow", "search"]))
      .optional(),
    models: z.array(z.string().trim().min(1)).optional(),
    modelRules: modelRulesSettingSchema.optional(),
    enabled: z.boolean().optional(),
    webToolsEnabled: z.boolean().optional(),
    apiKey: z.string().trim().min(1).max(4096).optional(),
    clearApiKey: z.boolean().optional(),
  })
  .strict();

const createSchema = connectionSettingsSchema
  .omit({ clearApiKey: true })
  .partial({ connectionId: true })
  .required({ protocol: true, providerId: true });

const updateSchema = z.object({
  providers: z.array(
    connectionSettingsSchema.refine(
      (provider) => !(provider.clearApiKey && provider.apiKey !== undefined),
    ),
  ),
});

const importModelsSchema = z
  .object({
    models: z.array(z.string().trim().min(1)).min(1),
    modelRules: modelRulesSettingSchema.optional(),
    modelContexts: z.record(z.string(), modelContextSettingSchema).optional(),
  })
  .strict();

const fetchModelsQuerySchema = z
  .object({ connectionId: z.string().trim().min(1).optional() })
  .strict();

const temporaryConnectionSchema = z
  .object({
    providerId: z
      .string()
      .min(1)
      .regex(/^[a-z0-9]+(?:[-_][a-z0-9]+)*$/i)
      .optional(),
    protocol: z.enum([
      "responses",
      "chat-completions",
      "openai-image",
      "openai-video",
      "gemini",
    ]),
    baseUrl: z.string().url().refine(isHttpUrl),
    apiKey: z
      .string()
      .trim()
      .min(1)
      .max(4096)
      .regex(/^[^\r\n]+$/),
  })
  .extend({ proxy: connectionSettingsSchema.shape.proxy })
  .strict();

type ModelDiscoveryResult = {
  models: string[];
  error?: string;
  metadata?: DiscoveredModelMetadata[];
};

async function fetchModelsFromProvider(
  connection: Pick<
    ProviderConnection,
    "protocol" | "baseUrl" | "apiKey" | "proxy"
  > & {
    providerId?: string | undefined;
    connectionId?: string;
  },
): Promise<ModelDiscoveryResult> {
  if (
    connection.providerId === DEEPSEEK_CONFIG.providerId &&
    (connection.connectionId === DEEPSEEK_CONFIG.connectionId ||
      connection.baseUrl.replace(/\/+$/, "") === DEEPSEEK_CONFIG.baseUrl)
  ) {
    return connection.apiKey
      ? fetchDeepSeekModels(
          connection.apiKey,
          resolveConnectionFetch(connection.proxy),
        )
      : { models: [], error: "API key is required." };
  }
  const baseUrl = connection.baseUrl.replace(/\/+$/, "");
  const isGemini = connection.protocol === "gemini";
  const url = isGemini
    ? `${normalizeGeminiBaseUrl(baseUrl)}/v1beta/models`
    : `${baseUrl}${/\/v\d+(?:beta\d*)?$/.test(baseUrl) ? "" : "/v1"}/models`;
  const signal = AbortSignal.timeout(10_000);
  const models: string[] = [];
  const metadata: DiscoveredModelMetadata[] = [];
  const tokens = new Set<string>();
  let pageUrl = url;
  const transport = resolveConnectionFetch(connection.proxy);
  try {
    for (let page = 0; page < 100; page++) {
      const response = await transport(pageUrl, {
        headers: {
          Authorization: `Bearer ${connection.apiKey}`,
          ...(isGemini ? { "x-goog-api-key": connection.apiKey ?? "" } : {}),
        },
        signal,
        redirect: "error",
      });
      if (!response.ok) return { models: [], error: `HTTP ${response.status}` };
      const body = z
        .object({
          data: z.array(z.unknown()).optional(),
          models: z.array(z.unknown()).optional(),
          nextPageToken: z.string().optional(),
        })
        .parse(await response.json());
      const entries = body.data ?? body.models;
      if (!entries)
        return { models: [], error: "Invalid model list response." };
      for (const entry of entries) {
        const parsed = z
          .object({ id: z.string().optional(), name: z.string().optional() })
          .passthrough()
          .safeParse(typeof entry === "string" ? { id: entry } : entry);
        if (!parsed.success) continue;
        const rawId = parsed.data.id ?? parsed.data.name;
        if (!rawId) continue;
        const id = isGemini
          ? rawId.trim().replace(/^models\//, "")
          : rawId.trim();
        if (!id) continue;
        models.push(id);
        if (isGemini) {
          const details = z
            .object({
              displayName: z.string().optional().catch(undefined),
              inputTokenLimit: z
                .number()
                .int()
                .positive()
                .optional()
                .catch(undefined),
              outputTokenLimit: z
                .number()
                .int()
                .positive()
                .optional()
                .catch(undefined),
              supportedGenerationMethods: z
                .array(z.string())
                .optional()
                .catch(undefined),
              thinking: z.boolean().optional().catch(undefined),
            })
            .parse(parsed.data);
          const present = Object.fromEntries(
            Object.entries(details).filter(([, value]) => value !== undefined),
          );
          if (Object.keys(present).length)
            metadata.push({
              id,
              connectionId: connection.connectionId ?? "temp-preview",
              ...present,
            });
        }
      }
      const token = isGemini ? body.nextPageToken : undefined;
      if (!token) return { models, ...(metadata.length ? { metadata } : {}) };
      if (tokens.has(token))
        return {
          models: [],
          error: "Provider repeated a model pagination token.",
        };
      tokens.add(token);
      pageUrl = `${url}?pageToken=${encodeURIComponent(token)}`;
    }
    return { models: [], error: "Provider model catalog exceeded 100 pages." };
  } catch {
    return {
      models: [],
      error: signal.aborted
        ? "Model discovery timed out after 10 seconds."
        : "Failed to fetch models.",
    };
  }
}

function modelDiscoveryResponse(
  rawModels: string[],
  failures: Array<{ connectionId: string; message: string }>,
  metadata: DiscoveredModelMetadata[] = [],
  rules?: ModelRules,
  classify?: (model: string) => "chat" | "image" | "video",
): FetchModelsResponse {
  const raw = [...new Set(rawModels)];
  const models = {
    chat: [] as string[],
    image: [] as string[],
    video: [] as string[],
  };
  for (const model of raw)
    models[
      classify ? classify(model) : classifyConnectionModel(model, rules)
    ].push(model);
  for (const category of Object.values(models)) category.sort();
  return {
    total: raw.length,
    models,
    raw,
    failures,
    ...(metadata.length ? { metadata } : {}),
  };
}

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

  app.get("/api/provider-settings/models", async (request, reply) => {
    const user = await requireAuth(options.auth, request, reply);
    if (!user) return reply;
    const parsedQuery = fetchModelsQuerySchema.safeParse(request.query);
    if (!parsedQuery.success) {
      return reply
        .code(400)
        .send({ message: "Invalid model discovery query." });
    }
    const { connectionId } = parsedQuery.data;
    const connections = options.store
      .getConnections()
      .filter(
        (connection) =>
          connection.protocol !== "midjourney-proxy" &&
          connection.protocol !== "image-search" &&
          options.store.isConnectionEnabled(connection) &&
          (connection.enabled || isBuiltinConnection(connection)) &&
          connection.apiKey &&
          (connectionId === undefined ||
            connection.connectionId === connectionId),
      );
    if (connections.length === 0) {
      if (connectionId !== undefined) {
        return reply.code(404).send({
          message: "Connection not found, disabled, or missing an API key.",
        });
      }
      return reply.code(400).send({
        message:
          "No active provider connections found. Save an enabled connection with an API key first.",
      });
    }
    const results = await Promise.allSettled(
      connections.map(fetchModelsFromProvider),
    );
    const owners = new Map<string, ProviderConnection>();
    const rawModels: string[] = [];
    const metadata: DiscoveredModelMetadata[] = [];
    const failures: Array<{ connectionId: string; message: string }> = [];
    for (const [index, connection] of connections.entries()) {
      const result = results[index];
      const error =
        result?.status === "fulfilled"
          ? result.value.error
          : "Failed to fetch models.";
      if (error) {
        failures.push({
          connectionId: connection.connectionId,
          message: error,
        });
      } else if (result?.status === "fulfilled") {
        rawModels.push(...result.value.models);
        for (const model of result.value.models) owners.set(model, connection);
        if ("metadata" in result.value)
          metadata.push(...(result.value.metadata ?? []));
      }
    }
    if (rawModels.length === 0) {
      return reply
        .code(failures.length === connections.length ? 502 : 404)
        .send({
          message:
            failures.length === connections.length
              ? `Failed to fetch models from providers. ${failures.map((failure) => `${failure.connectionId}: ${failure.message}`).join(" ")}`
              : connectionId
                ? "No models found for this connection."
                : "No models found from configured providers.",
          failures,
        });
    }
    return reply.send(
      modelDiscoveryResponse(
        rawModels,
        failures,
        metadata,
        Object.assign({}, ...connections.map((item) => item.modelRules)),
        (model) => {
          const owner = owners.get(model);
          return owner
            ? (classifyProviderModel(owner, model) ??
                classifyConnectionModel(model, owner.modelRules))
            : classifyModel(model);
        },
      ),
    );
  });

  app.post<{ Body: unknown }>(
    "/api/provider-settings/models/preview",
    async (request, reply) => {
      const user = await requireAuth(options.auth, request, reply);
      if (!user) return reply;
      const parsed = temporaryConnectionSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply
          .code(400)
          .send({ message: "Invalid connection parameters." });
      }
      const addon = providerAddons.find(
        (item) => item.builtin.providerId === parsed.data.providerId,
      );
      if (addon && !options.store.isAddonEnabled(addon.manifest.id))
        return reply
          .code(409)
          .send({ message: "Enable this plugin before fetching models." });
      const result = await fetchModelsFromProvider(parsed.data);
      if (result.error) {
        return reply.code(502).send({
          message: result.error,
          ...modelDiscoveryResponse(
            [],
            [
              {
                connectionId: "temp-preview",
                message: result.error,
              },
            ],
          ),
        });
      }
      return reply.send(
        modelDiscoveryResponse(
          result.models,
          [],
          "metadata" in result ? result.metadata : [],
          undefined,
          addon && "classifyModel" in addon ? addon.classifyModel : undefined,
        ),
      );
    },
  );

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

function publicProvider(
  provider: ProviderConnection,
): ProviderSettingsConnection {
  const { apiKey, proxy, ...settings } = provider;
  return {
    ...settings,
    ...(proxy
      ? {
          proxy: {
            mode: proxy.mode,
            ...(proxy.url
              ? {
                  url: stripProxyUrlCredentials(proxy.url),
                  displayUrl: redactProxyUrl(proxy.url),
                }
              : {}),
            hasAuth: proxy.hasAuth,
          },
        }
      : {}),
    hasKey: Boolean(apiKey),
    keyPreview: maskSecret(apiKey),
    isBuiltin: isBuiltinConnection(provider),
  };
}

function publicGlobalProxy(
  proxy: import("@zora/shared").GlobalOutboundProxyConfig,
) {
  return {
    managed: proxy.managed,
    enabled: proxy.enabled,
    ...(proxy.url
      ? {
          url: stripProxyUrlCredentials(proxy.url),
          displayUrl: redactProxyUrl(proxy.url),
        }
      : {}),
    hasAuth: proxy.hasAuth,
  };
}

function isValidBuiltinPatch(
  patch: z.infer<typeof updateSchema>["providers"][number],
) {
  if (
    (providerAddons.find((addon) =>
      addon.connections.some(
        (connection) => connection.connectionId === patch.connectionId,
      ),
    ) ||
      patch.connectionId === DEEPSEEK_CONFIG.connectionId) &&
    Object.keys(patch.modelRules ?? {}).length
  )
    return false;
  const addon = providerAddons.find((addon) =>
    addon.connections.some(
      (connection) => connection.connectionId === patch.connectionId,
    ),
  );
  if (addon) return addon.isValidSettingsPatch(patch);
  if (patch.protocol && !isKnownProviderProtocol(patch.protocol)) return false;
  if (patch.connectionId !== DEEPSEEK_CONFIG.connectionId) return true;
  return (
    patch.providerId === DEEPSEEK_CONFIG.providerId &&
    (patch.protocol === "responses" || patch.protocol === "chat-completions") &&
    patch.baseUrl === DEEPSEEK_CONFIG.baseUrl &&
    patch.capabilities?.length === DEEPSEEK_CONFIG.capabilities.length &&
    patch.capabilities[0] === DEEPSEEK_CONFIG.capabilities[0]
  );
}

function maskSecret(secret: string | undefined) {
  if (!secret) return "";

  // Short keys must stay fully masked so the visible ends never reveal the whole key.
  if (secret.length <= 12) return "********";
  return `${secret.slice(0, 8)}********${secret.slice(-4)}`;
}
