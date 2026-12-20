import type { AddonConnection } from "@zora/addon-sdk";
import {
  ZHENZHEN_CONFIG,
  ZHENZHEN_CONNECTIONS,
  getZhenzhenConnectionConfig,
  isZhenzhenConnection,
} from "../config.js";
import { classifyZhenzhenModel } from "../models.js";
type StoredConnection = Omit<AddonConnection, "capabilities" | "models"> & {
  capabilities: Array<"chat" | "image" | "video">;
  models: string[];
};
type KeyPatch = {
  connectionId: string;
  apiKey?: string | undefined;
  clearApiKey?: boolean;
};
export function initializeZhenzhenConnections(
  current: StoredConnection[],
): StoredConnection[] {
  const next = [...current];
  const sharedKey = current.find(
    (connection) => isZhenzhenConnection(connection) && connection.apiKey,
  )?.apiKey;
  for (const config of ZHENZHEN_CONNECTIONS) {
    const existing = next.find(
      (connection) => connection.connectionId === config.connectionId,
    );
    if (existing) {
      if (!isZhenzhenConnection(existing))
        throw new Error(
          `ZHENZHEN connection ID is already in use: ${config.connectionId}`,
        );
      continue;
    }
    next.push({
      ...config,
      capabilities: [...config.capabilities],
      models: [],
      enabled: false,
      ...(sharedKey ? { apiKey: sharedKey } : {}),
    });
  }
  return next;
}

export function synchronizeZhenzhenKeys(
  next: StoredConnection[],
  patches: KeyPatch[],
) {
  const keyPatches = patches.filter(
    (patch) =>
      next.some(
        (connection) =>
          connection.connectionId === patch.connectionId &&
          isZhenzhenConnection(connection),
      ) &&
      (patch.apiKey !== undefined || patch.clearApiKey),
  );
  if (!keyPatches.length) return;
  const keys = new Set(
    keyPatches.map((patch) =>
      patch.clearApiKey ? undefined : patch.apiKey?.trim(),
    ),
  );
  if (keys.size !== 1)
    throw new Error(
      "Invalid provider settings: ZHENZHEN uses one shared API key.",
    );
  const apiKey = [...keys][0];
  for (const [index, connection] of next.entries()) {
    if (!isZhenzhenConnection(connection)) continue;
    if (apiKey) connection.apiKey = apiKey;
    else {
      const { apiKey: _apiKey, ...settings } = connection;
      next[index] = { ...settings, enabled: false };
    }
  }
}

export function isValidSettingsPatch(patch: {
  connectionId: string;
  providerId?: string | undefined;
  protocol?: string | undefined;
  baseUrl: string;
  capabilities?: string[] | undefined;
  webToolsEnabled?: boolean | undefined;
  models?: string[] | undefined;
  modelRules?: object | undefined;
}) {
  const config = getZhenzhenConnectionConfig(patch.connectionId);
  if (!config) return false;
  return (
    !Object.keys(patch.modelRules ?? {}).length &&
    (patch.providerId === undefined ||
      patch.providerId === config.providerId) &&
    (patch.protocol === undefined || patch.protocol === config.protocol) &&
    patch.baseUrl === config.baseUrl &&
    (patch.capabilities === undefined ||
      (patch.capabilities.length === 1 &&
        patch.capabilities[0] === config.capabilities[0])) &&
    !patch.webToolsEnabled &&
    (patch.models === undefined ||
      patch.models.every(
        (model) => classifyZhenzhenModel(model) === config.capabilities[0],
      ))
  );
}
export function keySource(
  connection: Pick<AddonConnection, "providerId" | "connectionId">,
) {
  return isZhenzhenConnection(connection) ? ZHENZHEN_CONFIG : undefined;
}
