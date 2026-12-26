import type {
  AgentAccountMeta,
  AgentLoginSession,
  ProviderAccountsOverviewResponse,
} from "@zora/shared";
import { getServerBaseUrl } from "./env";

async function request<T>(
  token: string,
  path: string,
  method = "GET",
  data?: unknown,
): Promise<T> {
  const response = await fetch(
    `${getServerBaseUrl()}/api/provider-accounts${path}`,
    {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(data !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      ...(data !== undefined ? { body: JSON.stringify(data) } : {}),
    },
  );
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const error = body as {
      error?: { message?: string };
      message?: string;
    } | null;
    throw new Error(
      error?.error?.message ?? error?.message ?? "账户操作失败，请重试。",
    );
  }
  return body as T;
}
const providerPath = (id: string) => `/providers/${encodeURIComponent(id)}`;
const accountPath = (provider: string, account: string) =>
  `${providerPath(provider)}/accounts/${encodeURIComponent(account)}`;
export const fetchProviderAccounts = (
  token: string,
  refresh = false,
  statusRefresh = false,
) =>
  request<ProviderAccountsOverviewResponse>(
    token,
    `/overview${refresh ? "?refresh=1" : statusRefresh ? "?statusRefresh=1" : ""}`,
  );
export const setAutoSwitchAccounts = (token: string, enabled: boolean) =>
  request(token, "/settings", "PUT", { autoSwitchAccounts: enabled });
export const reorderAccounts = (
  token: string,
  provider: string,
  accountIds: string[],
) =>
  request(token, `${providerPath(provider)}/accounts/order`, "PUT", {
    accountIds,
  });
export const addAccount = (token: string, provider: string, label?: string) =>
  request<AgentAccountMeta>(
    token,
    `${providerPath(provider)}/accounts`,
    "POST",
    label ? { label } : {},
  );
export const updateAccount = (
  token: string,
  provider: string,
  account: string,
  patch: { label?: string | null; paused?: boolean; active?: boolean },
) => request(token, accountPath(provider, account), "PATCH", patch);
export const deleteAccount = (
  token: string,
  provider: string,
  account: string,
) => request(token, accountPath(provider, account), "DELETE");
export const accountOperation = (
  token: string,
  provider: string,
  account: string,
  operation: "logout" | "refresh-usage",
) => request(token, `${accountPath(provider, account)}/${operation}`, "POST");
export const startAccountLogin = (
  token: string,
  provider: string,
  account: string,
  method: "chatgpt" | "chatgptDeviceCode" | "apiKey" | "claude",
  apiKey?: string,
) =>
  request<AgentLoginSession>(
    token,
    `${accountPath(provider, account)}/login`,
    "POST",
    { method, ...(apiKey ? { apiKey } : {}) },
  );
export const startAddAccountSession = (
  token: string,
  provider: string,
  method?: "chatgpt" | "chatgptDeviceCode" | "apiKey" | "claude",
  apiKey?: string,
) =>
  request<AgentLoginSession>(
    token,
    `${providerPath(provider)}/add-sessions`,
    "POST",
    {
      ...(method ? { method } : {}),
      ...(apiKey ? { apiKey } : {}),
    },
  );
export const fetchAccountLogin = (token: string, id: string) =>
  request<AgentLoginSession>(
    token,
    `/login-sessions/${encodeURIComponent(id)}`,
  );
export const cancelAccountLogin = (token: string, id: string) =>
  request(token, `/login-sessions/${encodeURIComponent(id)}`, "DELETE");

export const configureUsageProvider = (
  token: string,
  provider: string,
  config: {
    enabled: boolean;
    connectionMode: "reuse-provider" | "dedicated-key";
    secret?: string | null;
    region?: "cn" | "overseas";
  },
) =>
  request(
    token,
    `/usage-providers/${encodeURIComponent(provider)}/config`,
    "PUT",
    config,
  );
export const refreshUsageProvider = (token: string, provider: string) =>
  request(
    token,
    `/usage-providers/${encodeURIComponent(provider)}/refresh`,
    "POST",
  );
