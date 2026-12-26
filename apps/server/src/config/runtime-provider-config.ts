import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { resolveDataRoot } from "./data-root.js";

import {
  type ModelContext,
  type ModelRules,
  hasProxyUrlCredentials,
  imageSearchConnectionConfigSchema,
  imageSearchEngineSchema,
  midjourneyConnectionConfigSchema,
  modelContextSchema,
  modelRulesSchema,
  normalizeProviderEnvKey,
  stripProxyUrlCredentials,
  validateCustomProviderId,
  validateProxyUrl,
} from "@zora/shared";
import { parse as parseDotenv } from "dotenv";
import { z } from "zod";

import {
  getProviderAddon,
  initializeAddonConnections,
  isKnownProviderProtocol,
  protocolRequiresModels,
  providerAddons,
} from "../addons/registry.js";
import {
  getBuiltinProviders,
  isBuiltinConnection,
} from "../providers/builtin-registry.js";
import { structuredLogger } from "../utils/structured-logger.js";
import type { ProviderConnection } from "./env.js";

export const modelContextSettingSchema = z.custom<ModelContext>(
  (value) => modelContextSchema.safeParse(value).success,
);

export const modelRulesSettingSchema = z
  .custom<ModelRules>((value) => modelRulesSchema.safeParse(value).success)
  .transform((value) => modelRulesSchema.parse(value));

const providerConnectionSchema = z.object({
  proxy: z
    .object({
      mode: z.enum(["inherit", "direct", "custom"]),
      url: z.string().optional(),
      hasAuth: z.boolean().optional(),
    })
    .optional(),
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
  displayName: z.string().max(120).optional(),
  modelRules: modelRulesSettingSchema.optional(),
  modelContexts: z.record(z.string(), modelContextSettingSchema).optional(),
  providerId: z
    .string()
    .min(1)
    .regex(/^[a-z0-9]+(?:[-_][a-z0-9]+)*$/i),
  connectionId: z
    .string()
    .min(1)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  protocol: z.string().min(1).max(64),
  baseUrl: z.string().url().refine(isHttpUrl),
  capabilities: z
    .array(z.enum(["chat", "image", "video", "workflow", "search"]))
    .describe("API capabilities, not the category of each configured model"),
  models: z.array(z.string().min(1)),
  enabled: z.boolean(),
  webToolsEnabled: z.boolean().optional(),
});

const storedConnectionsSchema = z.array(providerConnectionSchema);
const storedImageSearchEngineSchema = z.object({
  protocol: z.literal("image-search"),
  imageSearchConfig: z.object({ engine: z.string().min(1) }),
});

export type ProviderSettingsPatch = {
  midjourneyConfig?: ProviderConnection["midjourneyConfig"];
  imageSearchConfig?: ProviderConnection["imageSearchConfig"];
  proxy?: import("@zora/shared").ProviderProxyConfig | undefined;
  displayName?: string | undefined;
  modelRules?: ProviderConnection["modelRules"];
  modelContexts?: ProviderConnection["modelContexts"];
  connectionId: string;
  baseUrl: string;
  providerId?: string | undefined;
  protocol?: ProviderConnection["protocol"] | undefined;
  capabilities?: ProviderConnection["capabilities"] | undefined;
  models?: string[] | undefined;
  enabled?: boolean | undefined;
  webToolsEnabled?: boolean | undefined;
  apiKey?: string | undefined;
  clearApiKey?: boolean | undefined;
};

export type NewProviderConnection = Omit<
  ProviderSettingsPatch,
  "connectionId" | "clearApiKey"
> &
  Pick<ProviderConnection, "protocol"> & {
    connectionId?: string | undefined;
    providerId: string;
    newProvider?: boolean | undefined;
  };

export function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash
    );
  } catch {
    return false;
  }
}

export function createRuntimeProviderConfigStore(
  directory = resolveDataRoot(),
) {
  const configFile = join(directory, "provider_connections.json");
  const addonsFile = join(directory, "addons.json");
  const envFile = join(directory, ".env");
  let connections: ProviderConnection[] = [];
  let retiredSearchConnections: unknown[] = [];
  let addonStates: Record<string, boolean> = {};
  const writeAddonSettings = createSerialQueue();
  // The API server owns writes. Keep each read/modify/write together for concurrent requests.
  const writeConnectionSettings = createSerialQueue();

  async function readAddonStates() {
    try {
      return z
        .record(z.string(), z.boolean())
        .parse(JSON.parse(await fs.readFile(addonsFile, "utf8")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
      throw error;
    }
  }

  async function readEnv(): Promise<string> {
    try {
      return await fs.readFile(envFile, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
      throw error;
    }
  }

  async function writeEnv(
    updates: Record<string, string | undefined>,
    previous: string,
  ) {
    const lines = previous.split(/\r?\n/);
    const seen = new Set<string>();
    const nextLines = lines.flatMap((line) => {
      const match = line.match(
        /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/,
      );
      const key = match?.[1];
      if (!key || !(key in updates)) return [line];
      if (seen.has(key) || updates[key] === undefined) return [];
      seen.add(key);
      return [`${key}=${JSON.stringify(updates[key])}`];
    });

    for (const [key, value] of Object.entries(updates)) {
      if (!seen.has(key) && value !== undefined) {
        nextLines.push(`${key}=${JSON.stringify(value)}`);
      }
    }
    await atomicWrite(envFile, nextLines.join("\n"), 0o600);
  }

  async function readConnections(
    readOnly = false,
  ): Promise<ProviderConnection[]> {
    const content = await fs.readFile(configFile, "utf8");
    const activeRows: unknown[] = [];
    const retiredRows: unknown[] = [];
    // Keep unsupported search rows on disk without exposing them to the runtime.
    for (const row of z.array(z.unknown()).parse(JSON.parse(content))) {
      const search = storedImageSearchEngineSchema.safeParse(row);
      if (
        search.success &&
        !imageSearchEngineSchema.safeParse(search.data.imageSearchConfig.engine)
          .success
      ) {
        retiredRows.push(row);
      } else {
        activeRows.push(row);
      }
    }
    const stored = storedConnectionsSchema.parse(activeRows);
    for (const connection of stored) {
      if (readOnly || isKnownProviderProtocol(connection.protocol)) continue;
      structuredLogger.warn("provider_connection_unknown_protocol_disabled", {
        connectionId: connection.connectionId,
        providerId: connection.providerId,
        protocol: connection.protocol,
      });
    }
    const envText = await readEnv();
    const envKeys = parseDotenv(envText);
    if (!readOnly) await fs.chmod(envFile, 0o600);
    retiredSearchConnections = retiredRows;
    return stored.map((connection) => {
      const apiKey =
        envKeys[apiKeyEnvName(connection)] ??
        envKeys[legacyApiKeyEnvName(connection)] ??
        providerAddons
          .map((addon) =>
            "keySource" in addon ? addon.keySource(connection) : undefined,
          )
          .filter((source) => source !== undefined)
          .map(
            (source) =>
              envKeys[apiKeyEnvName(source)] ??
              envKeys[legacyApiKeyEnvName(source)],
          )
          .find((value) => value !== undefined);
      const proxyUrl =
        envKeys[proxyEnvName(connection)] ??
        envKeys[legacyProxyEnvName(connection)];
      return {
        ...connection,
        ...(apiKey ? { apiKey } : {}),
        ...(connection.proxy?.mode === "custom" &&
        proxyUrl &&
        stripProxyUrlCredentials(proxyUrl) === connection.proxy.url
          ? {
              proxy: {
                ...connection.proxy,
                url: proxyUrl,
                hasAuth: hasProxyUrlCredentials(proxyUrl),
              },
            }
          : {}),
      };
    });
  }

  async function writeConnections(next: ProviderConnection[]) {
    if (
      next.some(
        (connection) =>
          connection.enabled &&
          !isKnownProviderProtocol(connection.protocol) &&
          !connections.some(
            (stored) =>
              stored.enabled &&
              stored.protocol === connection.protocol &&
              stored.connectionId === connection.connectionId,
          ),
      )
    ) {
      throw new Error(
        "Cannot enable a provider connection with an unknown protocol.",
      );
    }
    const stored = storedConnectionsSchema.parse(
      next.map(({ apiKey: _apiKey, proxy, ...connection }) => ({
        ...connection,
        ...(proxy
          ? {
              proxy: {
                ...proxy,
                ...(proxy.url
                  ? {
                      url: stripProxyUrlCredentials(
                        validateProxyUrl(proxy.url),
                      ),
                    }
                  : {}),
              },
            }
          : {}),
      })),
    );
    const allConnections = new Set(
      [...connections, ...next].flatMap((connection) => [
        apiKeyEnvName(connection),
        legacyApiKeyEnvName(connection),
        proxyEnvName(connection),
        legacyProxyEnvName(connection),
      ]),
    );
    const nextByKey = new Map(
      next.flatMap((connection) => [
        [apiKeyEnvName(connection), connection.apiKey] as const,
        [legacyApiKeyEnvName(connection), undefined] as const,
        [
          proxyEnvName(connection),
          connection.proxy?.url && hasProxyUrlCredentials(connection.proxy.url)
            ? connection.proxy.url
            : undefined,
        ] as const,
        [legacyProxyEnvName(connection), undefined] as const,
      ]),
    );
    const keyUpdates = Object.fromEntries(
      [...allConnections].map((key) => [key, nextByKey.get(key)]),
    );
    await fs.mkdir(directory, { recursive: true });
    const previousEnv = await readEnv();
    await writeEnv(keyUpdates, previousEnv);
    try {
      await atomicWrite(
        configFile,
        `${JSON.stringify([...stored, ...retiredSearchConnections], null, 2)}\n`,
      );
    } catch (error) {
      await atomicWrite(envFile, previousEnv, 0o600);
      throw error;
    }
  }

  const globalProxyFile = join(directory, "outbound_proxy.json");
  let globalProxy: import("@zora/shared").GlobalOutboundProxyConfig = {
    managed: false,
    enabled: false,
  };
  async function readGlobalProxy() {
    try {
      const stored = z
        .object({
          managed: z.literal(true),
          enabled: z.boolean(),
          url: z.string().optional(),
          hasAuth: z.boolean().optional(),
        })
        .parse(JSON.parse(await fs.readFile(globalProxyFile, "utf8")));
      const env = parseDotenv(await readEnv());
      const secret =
        env.ZORA_GLOBAL_OUTBOUND_PROXY_URL ??
        env.LOOMIC_GLOBAL_OUTBOUND_PROXY_URL;
      globalProxy = {
        ...stored,
        ...(secret && stripProxyUrlCredentials(secret) === stored.url
          ? { url: secret, hasAuth: hasProxyUrlCredentials(secret) }
          : {}),
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      globalProxy = { managed: false, enabled: false };
    }
    return globalProxy;
  }

  return {
    async inspectActiveConnections(baseConnections: ProviderConnection[]) {
      // The launcher must use the runtime parser without creating files or changing permissions.
      const [stored, states] = await Promise.all([
        readConnections(true).catch((error: unknown) => {
          if ((error as NodeJS.ErrnoException).code === "ENOENT")
            return baseConnections;
          throw error;
        }),
        readAddonStates(),
      ]);
      connections = initializeAddonConnections(stored);
      addonStates = states;
      return this.getActiveConnections();
    },

    async initialize(baseConnections: ProviderConnection[]) {
      await fs.mkdir(directory, { recursive: true });
      try {
        await fs.access(configFile);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        await writeConnections(baseConnections);
      }
      await fs
        .writeFile(envFile, "", { flag: "wx", mode: 0o600 })
        .catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "EEXIST") throw error;
        });
      connections = await readConnections();
      await readGlobalProxy();
      addonStates = await readAddonStates();
      const expanded = initializeAddonConnections(connections);
      if (expanded.length !== connections.length) {
        await fs
          .copyFile(configFile, `${configFile}.before-zhenzhen-chat-video`, 1)
          .catch((error: NodeJS.ErrnoException) => {
            if (error.code !== "EEXIST") throw error;
          });
        await writeConnections(expanded);
        connections = expanded;
      }
      return this.getConnections();
    },

    async reload() {
      const [nextConnections, nextAddonStates] = await Promise.all([
        readConnections(),
        readAddonStates(),
      ]);
      connections = nextConnections;
      addonStates = nextAddonStates;
      await readGlobalProxy();
      return this.getConnections();
    },

    isAddonEnabled(id: string) {
      return addonStates[id] !== false;
    },

    isConnectionEnabled(connection: ProviderConnection) {
      if (!isKnownProviderProtocol(connection.protocol)) return false;
      const addon = getProviderAddon(connection);
      return !addon || this.isAddonEnabled(addon.manifest.id);
    },

    setAddonEnabled(id: string, enabled: boolean) {
      if (
        !providerAddons.some((addon) => addon.manifest.id === id) ||
        typeof enabled !== "boolean"
      )
        return Promise.reject(new Error("Invalid add-on settings."));
      return writeAddonSettings(async () => {
        const next = { ...addonStates, [id]: enabled };
        await atomicWrite(addonsFile, `${JSON.stringify(next, null, 2)}\n`);
        addonStates = next;
      });
    },

    getConnections() {
      return connections.map((connection) => ({
        ...connection,
        capabilities: [...connection.capabilities],
        models: [...connection.models],
        ...(connection.modelRules
          ? { modelRules: structuredClone(connection.modelRules) }
          : {}),
      }));
    },

    getGlobalOutboundProxy() {
      return { ...globalProxy };
    },

    setGlobalOutboundProxy(input: {
      enabled: boolean;
      url?: string | undefined;
      clearAuth?: boolean | undefined;
    }) {
      return writeConnectionSettings(async () => {
        const prior = globalProxy;
        const url = mergeProxyUrl(prior.url, input.url, input.clearAuth);
        if (input.enabled && !url)
          throw new Error("开启全局代理前请填写代理地址。");
        const next = {
          managed: true,
          enabled: input.enabled,
          ...(url ? { url, hasAuth: hasProxyUrlCredentials(url) } : {}),
        };
        const previousEnv = await readEnv();
        await writeEnv(
          {
            ZORA_GLOBAL_OUTBOUND_PROXY_URL:
              url && hasProxyUrlCredentials(url) ? url : undefined,
            LOOMIC_GLOBAL_OUTBOUND_PROXY_URL: undefined,
          },
          previousEnv,
        );
        try {
          await atomicWrite(
            globalProxyFile,
            `${JSON.stringify({ ...next, ...(url ? { url: stripProxyUrlCredentials(url) } : {}) }, null, 2)}\n`,
          );
        } catch (error) {
          await atomicWrite(envFile, previousEnv, 0o600);
          throw error;
        }
        globalProxy = next;
        return this.getGlobalOutboundProxy();
      });
    },

    getActiveConnections(includeDisabledAddons = false) {
      return this.getConnections().filter(
        (connection) =>
          (includeDisabledAddons
            ? isKnownProviderProtocol(connection.protocol)
            : this.isConnectionEnabled(connection)) &&
          connection.apiKey &&
          ((connection.enabled &&
            (connection.models.length > 0 ||
              !protocolRequiresModels(connection.protocol))) ||
            connection.webToolsEnabled),
      );
    },

    update(patches: ProviderSettingsPatch[]) {
      return writeConnectionSettings(async () => {
        const ids = new Set<string>();
        const next = this.getConnections();
        for (const patch of patches) {
          validatePatch(patch);
          if (ids.has(patch.connectionId))
            throw new Error("Invalid provider settings.");
          ids.add(patch.connectionId);
          const index = next.findIndex(
            (item) => item.connectionId === patch.connectionId,
          );
          const current = next[index];
          if (!current) {
            // Fixed built-in IDs already use PUT to provision their first configuration.
            if (
              !patch.providerId ||
              !patch.protocol ||
              !isBuiltinConnection({
                providerId: patch.providerId,
                connectionId: patch.connectionId,
              })
            )
              throw new Error("Unknown provider connection.");
            next.push(
              newConnection({
                ...patch,
                providerId: patch.providerId,
                protocol: patch.protocol,
              }),
            );
            continue;
          }
          if (
            patch.providerId !== undefined &&
            patch.providerId !== current.providerId
          )
            throw new Error(
              "Invalid provider settings: provider ID cannot be changed.",
            );
          if (
            patch.midjourneyConfig &&
            (patch.protocol ?? current.protocol) !== "midjourney-proxy"
          )
            throw new Error(
              "Invalid provider settings: Midjourney config requires midjourney-proxy.",
            );
          const protocol = patch.protocol ?? current.protocol;
          if (patch.imageSearchConfig && protocol !== "image-search")
            throw new Error(
              "Invalid provider settings: imageSearchConfig requires image-search.",
            );
          if (
            (protocol === "image-search" ||
              current.protocol === "image-search") &&
            (protocol !== current.protocol ||
              patch.baseUrl !== current.baseUrl ||
              (patch.imageSearchConfig &&
                patch.imageSearchConfig.engine !==
                  current.imageSearchConfig?.engine)) &&
            current.apiKey &&
            !patch.apiKey?.trim() &&
            !patch.clearApiKey
          )
            throw new Error(
              "Invalid provider settings: enter a new API key when changing the image search engine.",
            );
          const updated = {
            ...current,
            ...(patch.proxy
              ? { proxy: resolveProxyPatch(current.proxy, patch.proxy) }
              : {}),
            ...(patch.protocol && patch.protocol !== "midjourney-proxy"
              ? { midjourneyConfig: undefined }
              : patch.midjourneyConfig
                ? { midjourneyConfig: patch.midjourneyConfig }
                : {}),
            ...(protocol === "image-search"
              ? {
                  imageSearchConfig:
                    patch.imageSearchConfig ?? current.imageSearchConfig,
                }
              : { imageSearchConfig: undefined }),
            baseUrl: patch.baseUrl,
            ...(patch.displayName !== undefined
              ? { displayName: patch.displayName.trim() }
              : {}),
            ...(patch.protocol ? { protocol: patch.protocol } : {}),
            ...(patch.capabilities ||
            (protocol !== current.protocol &&
              [protocol, current.protocol].includes("image-search"))
              ? {
                  capabilities:
                    patch.capabilities ?? defaultCapabilities(protocol),
                }
              : {}),
            ...(patch.models ? { models: patch.models } : {}),
            ...(patch.modelRules
              ? { modelRules: modelRulesSchema.parse(patch.modelRules) }
              : {}),
            ...(patch.modelContexts
              ? { modelContexts: patch.modelContexts }
              : {}),
            ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
            ...(patch.webToolsEnabled !== undefined
              ? { webToolsEnabled: patch.webToolsEnabled }
              : {}),
            ...(patch.apiKey !== undefined
              ? { apiKey: patch.apiKey.trim() }
              : {}),
          };
          if (patch.clearApiKey) {
            const { apiKey: _cleared, ...withoutKey } = updated;
            next[index] = withoutKey;
          } else next[index] = updated;
        }
        for (const addon of providerAddons)
          if ("synchronizeKeys" in addon)
            addon.synchronizeKeys(
              next as Parameters<typeof addon.synchronizeKeys>[0],
              patches.map(({ connectionId, apiKey, clearApiKey }) => ({
                connectionId,
                apiKey,
                ...(clearApiKey ? { clearApiKey } : {}),
              })),
            );
        await writeConnections(next);
        connections = next;
        return this.getConnections();
      });
    },

    createConnection(input: NewProviderConnection) {
      return writeConnectionSettings(async () => {
        const providerId = input.providerId?.trim();
        const customGroups = connections.filter(
          (item) => !isBuiltinConnection(item),
        );
        const exactGroup = customGroups.filter(
          (item) => item.providerId === providerId,
        );
        const normalizedGroup = customGroups.filter(
          (item) =>
            normalizeProviderEnvKey(item.providerId) ===
            normalizeProviderEnvKey(providerId ?? ""),
        );
        const newProvider = input.newProvider ?? exactGroup.length === 0;
        const invalidId = validateCustomProviderId(
          providerId ?? "",
          getBuiltinProviders().map((item) => item.providerId),
        );
        if (invalidId)
          throw new Error(`Invalid provider settings: ${invalidId}`);
        const requestedId = input.connectionId;
        const isOfficialImageSearchId =
          providerId === "image-search" &&
          input.protocol === "image-search" &&
          requestedId !== undefined &&
          requestedId === input.imageSearchConfig?.engine &&
          imageSearchEngineSchema.safeParse(requestedId).success;
        if (
          requestedId !== undefined &&
          !isOfficialImageSearchId &&
          !/^conn-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
            requestedId,
          )
        ) {
          throw new Error(
            "Invalid provider settings: invalid system connection ID.",
          );
        }
        const savedById = requestedId
          ? connections.find((item) => item.connectionId === requestedId)
          : undefined;
        if (savedById && requestedId && savedById.providerId === providerId) {
          const patch = { ...input, providerId, connectionId: requestedId };
          validatePatch(patch);
          const connection = newConnection(patch);
          if (isDeepStrictEqual(savedById, connection))
            return { connection: savedById, created: false };
          throw new Error(
            "Connection ID is already in use. Close and reopen the new connection form to get another ID.",
          );
        }
        if (
          newProvider
            ? normalizedGroup.length > 0
            : normalizedGroup.some((item) => item.providerId !== providerId)
        )
          throw new Error(
            `Provider ID is already in use: ${normalizedGroup[0]?.providerId}`,
          );
        if (!newProvider && exactGroup.length === 0) {
          if (normalizedGroup.length > 0)
            throw new Error(
              `Provider ID is already in use: ${normalizedGroup[0]?.providerId}`,
            );
          throw new Error("Unknown provider ID. Create the provider first.");
        }
        const envKeys = parseDotenv(await readEnv());
        const occupiedKeys = new Set(
          connections.flatMap((item) => [
            apiKeyEnvName(item),
            legacyApiKeyEnvName(item),
          ]),
        );
        for (
          let attempt = 0;
          attempt < (requestedId === undefined ? 5 : 1);
          attempt++
        ) {
          const connectionId = requestedId ?? `conn-${randomUUID()}`;
          const patch = {
            ...input,
            providerId,
            connectionId,
          };
          validatePatch(patch);
          const connection = newConnection(patch);
          const saved = connections.find(
            (item) => item.connectionId === connectionId,
          );
          const envKey = apiKeyEnvName(connection);
          const legacyEnvKey = legacyApiKeyEnvName(connection);
          if (
            saved ||
            occupiedKeys.has(envKey) ||
            occupiedKeys.has(legacyEnvKey) ||
            Object.hasOwn(envKeys, envKey) ||
            Object.hasOwn(envKeys, legacyEnvKey)
          ) {
            if (requestedId === undefined) continue;
            if (saved && isDeepStrictEqual(saved, connection)) {
              return { connection: saved, created: false };
            }
            throw new Error(
              "Connection ID is already in use. Close and reopen the new connection form to get another ID.",
            );
          }
          const next = [...connections, connection];
          await writeConnections(next);
          connections = next;
          return { connection, created: true };
        }
        throw new Error(
          "Could not allocate a provider connection ID. Try again.",
        );
      });
    },

    deleteConnection(connectionId: string) {
      return writeConnectionSettings(async () => {
        const next = connections.filter(
          (connection) => connection.connectionId !== connectionId,
        );
        if (next.length === connections.length) {
          throw new Error("Provider connection not found.");
        }
        await writeConnections(next);
        connections = next;
        return this.getConnections();
      });
    },
  };
}

export type RuntimeProviderConfigStore = ReturnType<
  typeof createRuntimeProviderConfigStore
>;

function apiKeyEnvName(
  connection: Pick<ProviderConnection, "providerId" | "connectionId">,
) {
  const provider = connection.providerId
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_");
  const id = connection.connectionId.toUpperCase().replace(/[^A-Z0-9]+/g, "_");
  return `ZORA_PROVIDER_${provider}_${id}_API_KEY`;
}

function legacyApiKeyEnvName(
  connection: Pick<ProviderConnection, "providerId" | "connectionId">,
) {
  return apiKeyEnvName(connection).replace(/^ZORA_/, "LOOMIC_");
}

function proxyEnvName(
  connection: Pick<ProviderConnection, "providerId" | "connectionId">,
) {
  const provider = connection.providerId
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_");
  const id = connection.connectionId.toUpperCase().replace(/[^A-Z0-9]+/g, "_");
  return `ZORA_PROVIDER_${provider}_${id}_PROXY_URL`;
}

function legacyProxyEnvName(
  connection: Pick<ProviderConnection, "providerId" | "connectionId">,
) {
  return proxyEnvName(connection).replace(/^ZORA_/, "LOOMIC_");
}

export function resolveProxyPatch(
  previous: ProviderConnection["proxy"],
  patch: NonNullable<ProviderSettingsPatch["proxy"]>,
): ProviderConnection["proxy"] {
  if (patch.mode !== "custom") return { mode: patch.mode };
  const url = mergeProxyUrl(previous?.url, patch.url, patch.clearAuth);
  if (!url)
    throw new Error("Invalid provider settings: 单独代理需要有效的代理地址。");
  return { mode: "custom", url, hasAuth: hasProxyUrlCredentials(url) };
}

function mergeProxyUrl(
  previous: string | undefined,
  input: string | undefined,
  clearAuth?: boolean,
) {
  const next =
    input === undefined
      ? previous
      : input.trim()
        ? validateProxyUrl(input)
        : undefined;
  if (!next) return undefined;
  if (clearAuth) return stripProxyUrlCredentials(next);
  if (
    previous &&
    !hasProxyUrlCredentials(next) &&
    stripProxyUrlCredentials(previous) === stripProxyUrlCredentials(next)
  )
    return previous;
  return next;
}

function defaultCapabilities(
  protocol: ProviderSettingsPatch["protocol"],
): ProviderConnection["capabilities"] {
  if (protocol === "image-search") return ["search"];
  return protocol === "openai-image"
    ? ["image"]
    : protocol === "openai-video"
      ? ["video"]
      : ["chat"];
}

function newConnection(
  patch: NewProviderConnection &
    Pick<ProviderConnection, "connectionId" | "providerId">,
): ProviderConnection {
  const { apiKey, displayName, modelRules, ...settings } = patch;
  return {
    providerId: settings.providerId,
    connectionId: settings.connectionId,
    protocol: settings.protocol,
    ...(settings.midjourneyConfig
      ? { midjourneyConfig: settings.midjourneyConfig }
      : {}),
    ...(settings.imageSearchConfig
      ? { imageSearchConfig: settings.imageSearchConfig }
      : {}),
    ...(settings.proxy
      ? { proxy: resolveProxyPatch(undefined, settings.proxy) }
      : {}),
    baseUrl: settings.baseUrl,
    capabilities:
      settings.capabilities ?? defaultCapabilities(settings.protocol),
    models: settings.models ?? [],
    enabled: settings.enabled ?? true,
    ...(displayName?.trim() ? { displayName: displayName.trim() } : {}),
    ...(modelRules ? { modelRules: modelRulesSchema.parse(modelRules) } : {}),
    ...(settings.modelContexts
      ? { modelContexts: settings.modelContexts }
      : {}),
    ...(settings.webToolsEnabled !== undefined
      ? { webToolsEnabled: settings.webToolsEnabled }
      : {}),
    ...(apiKey ? { apiKey: apiKey.trim() } : {}),
  };
}

function validatePatch(patch: ProviderSettingsPatch) {
  if (
    patch.imageSearchConfig &&
    patch.protocol &&
    patch.protocol !== "image-search"
  )
    throw new Error(
      "Invalid provider settings: imageSearchConfig requires image-search.",
    );
  if (
    patch.midjourneyConfig &&
    patch.protocol &&
    patch.protocol !== "midjourney-proxy"
  )
    throw new Error(
      "Invalid provider settings: Midjourney config requires midjourney-proxy.",
    );
  if (
    !providerConnectionSchema.shape.modelRules.safeParse(patch.modelRules)
      .success
  )
    throw new Error("Invalid provider settings: model rules.");
  if (
    !providerConnectionSchema.shape.modelContexts.safeParse(patch.modelContexts)
      .success
  )
    throw new Error("Invalid provider settings: model contexts.");
  if (!providerPatchSchema.safeParse(patch).success)
    throw new Error("Invalid provider settings.");
}

const providerPatchSchema = providerConnectionSchema
  .pick({
    connectionId: true,
    displayName: true,
    midjourneyConfig: true,
    imageSearchConfig: true,
    proxy: true,
    providerId: true,
    capabilities: true,
    models: true,
    webToolsEnabled: true,
  })
  .partial()
  .extend({
    connectionId: providerConnectionSchema.shape.connectionId,
    providerId: providerConnectionSchema.shape.providerId
      .or(z.literal(""))
      .optional(),
    baseUrl: z.string().refine(isHttpUrl),
    protocol: z
      .string()
      .refine((protocol) => !protocol || isKnownProviderProtocol(protocol))
      .optional(),
    capabilities: providerConnectionSchema.shape.capabilities.min(1).optional(),
    models: z
      .array(z.string().refine((model) => model.trim().length > 0))
      .optional(),
    apiKey: z
      .string()
      .refine((key) => key.trim().length > 0 && !/[\r\n]/.test(key))
      .optional(),
    clearApiKey: z.unknown().optional(),
  })
  .refine((patch) => !(patch.clearApiKey && patch.apiKey !== undefined));

export function createSerialQueue() {
  let tail = Promise.resolve();
  return function enqueue<T>(task: () => Promise<T>) {
    const current = tail.then(task);
    tail = current.then(
      () => {},
      () => {},
    );
    return current;
  };
}

export async function atomicWrite(
  filePath: string,
  contents: string,
  mode?: number,
) {
  const tempPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(tempPath, contents, {
      encoding: "utf8",
      mode,
      flag: "wx",
    });
    if (mode !== undefined) await fs.chmod(tempPath, mode);
    await fs.rename(tempPath, filePath);
  } catch (error) {
    await fs.rm(tempPath, { force: true });
    throw error;
  }
}
