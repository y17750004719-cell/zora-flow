import type {
  AgentCatalogItem,
  AgentConfig,
  AgentRunnerDefaultsUpdate,
} from "@zora/shared";
import { getServerBaseUrl } from "./env";
import { notifyModelDirectoryChanged } from "./model-directory-sync";

export type AgentDetection = {
  id: string;
  sources: {
    source: "native" | "system" | "managed";
    executablePath?: string;
    version?: string;
    updateAvailable: boolean;
  }[];
};
export type AgentCenterOverview = {
  defaultEngine: string;
  defaultReasoningEffort: AgentConfig["defaultReasoningEffort"];
  globalPermissionMode: "safe" | "workspace";
  agents: { id: string; config: AgentConfig }[];
  catalog: AgentCatalogItem[];
  detections: AgentDetection[];
};

async function request<T>(
  token: string,
  path: string,
  method = "GET",
  data?: unknown,
): Promise<T> {
  const response = await fetch(
    `${getServerBaseUrl()}/api/agent-center${path}`,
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
      error?.error?.message ?? error?.message ?? "智能体操作失败，请重试。",
    );
  }
  if (method !== "GET") notifyModelDirectoryChanged();
  return body as T;
}
export const fetchAgentCenter = (token: string, refresh = false) =>
  request<AgentCenterOverview>(
    token,
    `/overview${refresh ? "?refresh=1" : ""}`,
  );
export const updateAgentDefaults = (
  token: string,
  patch: AgentRunnerDefaultsUpdate,
) => request<AgentCenterOverview>(token, "/defaults", "PUT", patch);
export const updateAgentConfig = (
  token: string,
  id: string,
  patch: Partial<
    Omit<
      AgentConfig,
      | "accounts"
      | "activeAccountId"
      | "managedInstall"
      | "explicitlyDisabled"
      | "binaryPath"
      | "defaultModel"
      | "workspaceDir"
    >
  > & {
    binaryPath?: string | null;
    defaultModel?: string | null;
    workspaceDir?: string | null;
  },
) =>
  request<AgentCenterOverview>(
    token,
    `/agents/${encodeURIComponent(id)}/config`,
    "PUT",
    patch,
  );
export const operateAgent = (
  token: string,
  id: string,
  operation: "install" | "update" | "uninstall",
) =>
  request<unknown>(
    token,
    `/agents/${encodeURIComponent(id)}/${operation}`,
    operation === "uninstall" ? "DELETE" : "POST",
  );

export type AcpAuthSession = {
  id: string;
  methods: {
    id: string;
    name: string;
    description?: string | undefined;
    terminalCommand?: string;
  }[];
};
export const openAcpAuth = (token: string, id: string) =>
  request<AcpAuthSession>(
    token,
    `/agents/${encodeURIComponent(id)}/auth-sessions`,
    "POST",
  );
export const startAcpAuth = (token: string, id: string, methodId: string) =>
  request<{ status: string }>(
    token,
    `/auth-sessions/${encodeURIComponent(id)}/authenticate`,
    "POST",
    { methodId },
  );
export const getAcpAuth = (token: string, id: string) =>
  request<{ status: string }>(
    token,
    `/auth-sessions/${encodeURIComponent(id)}`,
  );
export const closeAcpAuth = (token: string, id: string) =>
  request(token, `/auth-sessions/${encodeURIComponent(id)}`, "DELETE");

export type AcpModel = {
  id: string;
  displayName: string;
  description?: string | undefined;
  thinking?: import("@zora/shared").ChatModelThinkingCapability | undefined;
};

export const fetchAcpModels = (
  token: string,
  agentId: string,
  accountId: string,
) =>
  request<{
    models: AcpModel[];
    defaultModel: string | null;
  }>(
    token,
    `/agents/${encodeURIComponent(agentId)}/models?accountId=${encodeURIComponent(accountId)}`,
  );

export const fetchAgentInstallStatus = (token: string, id: string) =>
  request<{
    status: "idle" | "pending" | "installing" | "completed" | "failed";
    message?: string;
  }>(token, `/agents/${encodeURIComponent(id)}/install-status`);
