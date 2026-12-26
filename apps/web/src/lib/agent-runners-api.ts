import type {
  AgentRunnerDefaultsUpdate,
  AgentRunnerProbeResult,
  AgentRunnerRateLimits,
  AgentRunnerTestResponse,
  AgentRunnersOverviewResponse,
  CodexRunnerConfig,
} from "@zora/shared";
import { getServerBaseUrl } from "./env";
import { notifyModelDirectoryChanged } from "./model-directory-sync";

export type AgentRunnerConfigPatch = Omit<
  Partial<CodexRunnerConfig>,
  "binaryPath" | "defaultModel" | "workspaceDir"
> & {
  binaryPath?: string | null;
  defaultModel?: string | null;
  workspaceDir?: string | null;
};

async function request<T>(
  token: string,
  path = "",
  method = "GET",
  data?: unknown,
): Promise<T> {
  const response = await fetch(
    `${getServerBaseUrl()}/api/agent-runners${path}`,
    {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(data !== undefined && { "Content-Type": "application/json" }),
      },
      ...(data !== undefined && { body: JSON.stringify(data) }),
    },
  );
  const result = await response.json();
  if (!response.ok) {
    throw new Error(
      result?.error?.message ?? result?.message ?? "暂时无法访问智能体设置。",
    );
  }
  if (method === "PUT") notifyModelDirectoryChanged();
  return result;
}

export function fetchAgentRunners(token: string) {
  return request<AgentRunnersOverviewResponse>(token);
}

export function updateAgentRunnerDefaults(
  token: string,
  patch: AgentRunnerDefaultsUpdate,
) {
  return request<AgentRunnersOverviewResponse>(
    token,
    "/defaults",
    "PUT",
    patch,
  );
}

export function updateAgentRunnerConfig(
  token: string,
  patch: AgentRunnerConfigPatch,
) {
  return request<AgentRunnersOverviewResponse>(
    token,
    "/codex/config",
    "PUT",
    patch,
  );
}

export function probeAgentRunner(token: string, refresh = false) {
  return request<AgentRunnerProbeResult>(
    token,
    refresh ? "/codex/probe?refresh=1" : "/codex/probe",
  );
}

export function fetchAgentRunnerRateLimits(token: string, refresh = false) {
  return request<AgentRunnerRateLimits | null>(
    token,
    refresh ? "/codex/rate-limits?refresh=1" : "/codex/rate-limits",
  );
}

export function testAgentRunnerConnection(
  token: string,
  draft: AgentRunnerConfigPatch,
) {
  return request<AgentRunnerTestResponse>(token, "/codex/test", "POST", draft);
}
