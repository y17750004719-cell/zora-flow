import type { AddonManifest } from "@zora/addon-sdk";
import type { ModelContext, ModelRules } from "@zora/shared";
import { getServerBaseUrl } from "./env";
import { notifyModelDirectoryChanged } from "./model-directory-sync";

import type {
  FetchModelsResponse,
  GlobalOutboundProxyConfig,
  NewProviderConnection,
  ProviderConnectionTestResult,
  ProviderSettingsConnection,
  ProviderSettingsPatch,
  ProviderSettingsResponse,
  TemporaryConnectionParams,
} from "@zora/shared";
export type {
  FetchModelsResponse,
  ProviderSettingsConnection,
  ProviderSettingsPatch,
  ProviderSettingsResponse,
  TemporaryConnectionParams,
  ProviderConnectionTestResult,
  GlobalOutboundProxyConfig,
} from "@zora/shared";

export function updateGlobalProxy(
  accessToken: string,
  value: { enabled: boolean; url?: string; clearAuth?: boolean },
) {
  return mutateProviderSettings<{ globalProxy: GlobalOutboundProxyConfig }>(
    accessToken,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(value),
    },
    "/api/provider-settings/global-proxy",
  );
}

export function testProviderConnection(
  accessToken: string,
  value: Record<string, unknown>,
) {
  return requestProviderSettings<ProviderConnectionTestResult>(
    accessToken,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(value),
    },
    "/api/provider-settings/test-connection",
  );
}

export type AddonSettings = AddonManifest & { enabled: boolean };

export function fetchAddonSettings(accessToken: string) {
  return requestProviderSettings<{ addons: AddonSettings[] }>(
    accessToken,
    undefined,
    "/api/addons",
  );
}

export function updateAddonSettings(
  accessToken: string,
  id: string,
  enabled: boolean,
) {
  return mutateProviderSettings<{ addons: AddonSettings[] }>(
    accessToken,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled }),
    },
    `/api/addons/${encodeURIComponent(id)}`,
  );
}

async function requestProviderSettings<T = ProviderSettingsResponse>(
  accessToken: string,
  init?: RequestInit,
  path = "/api/provider-settings",
): Promise<T> {
  const response = await fetch(`${getServerBaseUrl()}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...init?.headers,
    },
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(
      body?.message ??
        body?.error?.message ??
        (init?.method === "PUT" ||
        init?.method === "PATCH" ||
        (init?.method === "POST" &&
          path === "/api/provider-settings/connections")
          ? "Failed to save provider settings."
          : "Failed to load provider settings."),
    );
  }
  return (await response.json()) as T;
}

async function mutateProviderSettings<T = ProviderSettingsResponse>(
  accessToken: string,
  init: RequestInit,
  path?: string,
): Promise<T> {
  const result = await requestProviderSettings<T>(accessToken, init, path);
  notifyModelDirectoryChanged();
  return result;
}

export function fetchAvailableModels(
  accessToken: string,
  options?: { connectionId?: string },
) {
  const query =
    options?.connectionId !== undefined
      ? `?connectionId=${encodeURIComponent(options.connectionId)}`
      : "";
  return requestProviderSettings<FetchModelsResponse>(
    accessToken,
    undefined,
    `/api/provider-settings/models${query}`,
  );
}

export function fetchModelsFromTemporaryConnection(
  accessToken: string,
  params: TemporaryConnectionParams,
) {
  return requestProviderSettings<FetchModelsResponse>(
    accessToken,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(params),
    },
    "/api/provider-settings/models/preview",
  );
}

export function updateProviderConnection(
  accessToken: string,
  connectionId: string,
  updates: {
    models: string[];
    modelRules?: ModelRules;
    modelContexts?: Record<string, ModelContext>;
  },
) {
  return mutateProviderSettings(
    accessToken,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(updates),
    },
    `/api/provider-settings/connections/${encodeURIComponent(connectionId)}`,
  );
}

export function fetchProviderSettings(accessToken: string) {
  return requestProviderSettings(accessToken);
}

export function createProviderConnection(
  accessToken: string,
  connection: NewProviderConnection,
) {
  return mutateProviderSettings<
    ProviderSettingsResponse & { connection: ProviderSettingsConnection }
  >(
    accessToken,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(connection),
    },
    "/api/provider-settings/connections",
  );
}

export function updateProviderSettings(
  accessToken: string,
  providers: ProviderSettingsPatch[],
) {
  return mutateProviderSettings(accessToken, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ providers }),
  });
}

export function deleteProviderConnection(
  accessToken: string,
  connectionId: string,
) {
  return mutateProviderSettings(
    accessToken,
    {
      method: "DELETE",
    },
    `/api/provider-settings/${encodeURIComponent(connectionId)}`,
  );
}
