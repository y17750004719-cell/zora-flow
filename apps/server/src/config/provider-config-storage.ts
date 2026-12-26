import { promises as fs } from "node:fs";
import { join } from "node:path";
import {
  hasProxyUrlCredentials,
  imageSearchEngineSchema,
  stripProxyUrlCredentials,
  validateProxyUrl,
} from "@zora/shared";
import { parse as parseDotenv } from "dotenv";
import { z } from "zod";
import { isKnownProviderProtocol, providerAddons } from "../addons/registry.js";
import { structuredLogger } from "../utils/structured-logger.js";
import { atomicWrite, readEnvFile, writeEnvFile } from "./atomic-file-store.js";
import type { ProviderConnection } from "./env.js";
import {
  apiKeyEnvName,
  legacyApiKeyEnvName,
  legacyProxyEnvName,
  proxyEnvName,
  storedConnectionsSchema,
  storedImageSearchEngineSchema,
} from "./provider-config-schema.js";

export function createProviderConfigStorage(
  directory: string,
  getConnections: () => ProviderConnection[],
) {
  const configFile = join(directory, "provider_connections.json");
  const addonsFile = join(directory, "addons.json");
  const envFile = join(directory, ".env");
  let retiredSearchConnections: unknown[] = [];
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

  const readEnv = () => readEnvFile(envFile);
  const writeEnv = (
    updates: Record<string, string | undefined>,
    previous: string,
  ) => writeEnvFile(envFile, updates, previous);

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
          !getConnections().some(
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
      [...getConnections(), ...next].flatMap((connection) => [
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
  async function readGlobalProxyFile(): Promise<
    import("@zora/shared").GlobalOutboundProxyConfig
  > {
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
      return {
        ...stored,
        ...(secret && stripProxyUrlCredentials(secret) === stored.url
          ? { url: secret, hasAuth: hasProxyUrlCredentials(secret) }
          : {}),
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return { managed: false, enabled: false };
    }
  }

  async function writeGlobalProxyFile(
    next: import("@zora/shared").GlobalOutboundProxyConfig,
  ) {
    const url = next.url;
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
  }

  async function writeAddonStates(next: Record<string, boolean>) {
    await atomicWrite(addonsFile, `${JSON.stringify(next, null, 2)}\n`);
  }

  async function backupConnections() {
    await fs
      .copyFile(configFile, `${configFile}.before-zhenzhen-chat-video`, 1)
      .catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "EEXIST") throw error;
      });
  }

  return {
    readAddonStates,
    writeAddonStates,
    readGlobalProxyFile,
    writeGlobalProxyFile,
    backupConnections,
    readEnv,
    readConnections,
    writeConnections,
  };
}
