import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  imageSearchEngineSchema,
  modelRulesSchema,
  normalizeProviderEnvKey,
  validateCustomProviderId,
} from "@zora/shared";
import { parse as parseDotenv } from "dotenv";
import { providerAddons } from "../addons/registry.js";
import {
  getBuiltinProviders,
  isBuiltinConnection,
} from "../providers/builtin-registry.js";
import type { ProviderConnection } from "./env.js";
import {
  type NewProviderConnection,
  type ProviderSettingsPatch,
  apiKeyEnvName,
  defaultCapabilities,
  legacyApiKeyEnvName,
  newConnection,
  resolveProxyPatch,
  validatePatch,
} from "./provider-config-schema.js";

export function createProviderConfigMutations(
  getConnections: () => ProviderConnection[],
  getRawConnections: () => ProviderConnection[],
  setConnections: (next: ProviderConnection[]) => void,
  readEnv: () => Promise<string>,
  writeConnections: (next: ProviderConnection[]) => Promise<void>,
) {
  return {
    async update(patches: ProviderSettingsPatch[]) {
      const ids = new Set<string>();
      const next = getConnections();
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
      setConnections(next);
      return getConnections();
    },

    async createConnection(input: NewProviderConnection) {
      const providerId = input.providerId?.trim();
      const customGroups = getRawConnections().filter(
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
      if (invalidId) throw new Error(`Invalid provider settings: ${invalidId}`);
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
        ? getRawConnections().find((item) => item.connectionId === requestedId)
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
        getRawConnections().flatMap((item) => [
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
        const saved = getRawConnections().find(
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
        const next = [...getRawConnections(), connection];
        await writeConnections(next);
        setConnections(next);
        return { connection, created: true };
      }
      throw new Error(
        "Could not allocate a provider connection ID. Try again.",
      );
    },
  };
}
