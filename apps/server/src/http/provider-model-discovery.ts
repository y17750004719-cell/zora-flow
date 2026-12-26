import {
  type DiscoveredModelMetadata,
  type FetchModelsResponse,
  type ModelRules,
  type ProviderSettingsResponse,
  classifyConnectionModel,
  classifyModel,
  normalizeGeminiBaseUrl,
} from "@zora/shared";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAuth } from "./route-helpers.js";

import { classifyProviderModel, providerAddons } from "../addons/registry.js";
import type { ProviderConnection } from "../config/env.js";
import { resolveConnectionFetch } from "../net/outbound-proxy.js";
import { isBuiltinConnection } from "../providers/builtin-registry.js";
import { fetchDeepSeekModels } from "../providers/deepseek/deepseek-adapter.js";
import { DEEPSEEK_CONFIG } from "../providers/deepseek/deepseek-config.js";

import {
  type ProviderRouteOptions,
  fetchModelsQuerySchema,
  temporaryConnectionSchema,
} from "./provider-settings-schemas.js";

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

export function registerProviderModelDiscoveryRoutes(
  app: FastifyInstance,
  options: ProviderRouteOptions,
  findConnection: (id: string) => ProviderConnection | undefined,
  providerSettingsResponse: (
    connections?: ProviderConnection[],
  ) => ProviderSettingsResponse,
) {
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
}
