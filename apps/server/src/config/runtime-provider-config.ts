import { promises as fs } from "node:fs";
import { join } from "node:path";
import { createSerialQueue } from "./atomic-file-store.js";
import { resolveDataRoot } from "./data-root.js";
import { createProviderConfigMutations } from "./provider-config-mutations.js";
import {
  type NewProviderConnection,
  type ProviderSettingsPatch,
  mergeProxyUrl,
} from "./provider-config-schema.js";
import { createProviderConfigStorage } from "./provider-config-storage.js";
export { atomicWrite, createSerialQueue } from "./atomic-file-store.js";
export {
  isHttpUrl,
  modelContextSettingSchema,
  modelRulesSettingSchema,
  resolveProxyPatch,
} from "./provider-config-schema.js";
export type {
  NewProviderConnection,
  ProviderSettingsPatch,
} from "./provider-config-schema.js";

import { hasProxyUrlCredentials } from "@zora/shared";

import {
  getProviderAddon,
  initializeAddonConnections,
  isKnownProviderProtocol,
  protocolRequiresModels,
  providerAddons,
} from "../addons/registry.js";
import type { ProviderConnection } from "./env.js";

export function createRuntimeProviderConfigStore(
  directory = resolveDataRoot(),
) {
  const configFile = join(directory, "provider_connections.json");
  const envFile = join(directory, ".env");
  let connections: ProviderConnection[] = [];
  let addonStates: Record<string, boolean> = {};
  const writeAddonSettings = createSerialQueue();
  // The API server owns writes. Keep each read/modify/write together for concurrent requests.
  const writeConnectionSettings = createSerialQueue();

  const {
    readAddonStates,
    readEnv,
    readConnections,
    writeConnections,
    writeAddonStates,
    readGlobalProxyFile,
    writeGlobalProxyFile,
    backupConnections,
  } = createProviderConfigStorage(directory, () => connections);

  const mutations = createProviderConfigMutations(
    () =>
      connections.map((connection) => ({
        ...connection,
        capabilities: [...connection.capabilities],
        models: [...connection.models],
        ...(connection.modelRules
          ? { modelRules: structuredClone(connection.modelRules) }
          : {}),
      })),
    () => connections,
    (next) => {
      connections = next;
    },
    readEnv,
    writeConnections,
  );

  let globalProxy: import("@zora/shared").GlobalOutboundProxyConfig = {
    managed: false,
    enabled: false,
  };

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
      globalProxy = await readGlobalProxyFile();
      addonStates = await readAddonStates();
      const expanded = initializeAddonConnections(connections);
      if (expanded.length !== connections.length) {
        await backupConnections();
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
      globalProxy = await readGlobalProxyFile();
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
        await writeAddonStates(next);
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
        await writeGlobalProxyFile(next);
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
      return writeConnectionSettings(() => mutations.update(patches));
    },

    createConnection(input: NewProviderConnection) {
      return writeConnectionSettings(() => mutations.createConnection(input));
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
