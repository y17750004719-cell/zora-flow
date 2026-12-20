import type { AddonConnection } from "@zora/addon-sdk";
import type { JobPolicy } from "@zora/addon-sdk";
import type { FastifyInstance } from "fastify";
import { connection, plugin } from "../addon.js";
import { runningHubClient } from "./client.js";
import { executeWorkflow } from "./executor.js";
import type { RunningHubExecutorContext } from "./executor.js";
import { workflowJobPolicy } from "./policy.js";
import { registerRunningHub } from "./routes.js";
import type { RunningHubRouteOptions } from "./routes.js";
type RegisterExecutor = (
  jobType: "workflow_run",
  executor: (
    jobId: string,
    payload: Record<string, unknown>,
    ctx: RunningHubExecutorContext,
  ) => Promise<Record<string, unknown>>,
  policy: JobPolicy,
) => void;
type Stored = Omit<AddonConnection, "capabilities" | "models"> & {
  capabilities: AddonConnection["capabilities"][number][];
  models: string[];
};
export const providerPlugin = {
  ...plugin,
  testConnection(connection: AddonConnection, signal: AbortSignal) {
    return runningHubClient(
      connection.apiKey ?? "",
      connection.fetchImpl,
      10_000,
      signal,
    ).test();
  },
  registerRoutes(app: FastifyInstance, options: RunningHubRouteOptions) {
    registerRunningHub(app, options);
  },
  registerExecutors(register: RegisterExecutor) {
    register(
      "workflow_run",
      executeWorkflow as unknown as Parameters<RegisterExecutor>[1],
      workflowJobPolicy,
    );
  },
  initializeConnections(current: Stored[]) {
    const existing = current.find(
      (c) => c.connectionId === connection.connectionId,
    );
    if (existing && !plugin.ownsConnection(existing))
      throw new Error("RunningHub connection ID already in use");
    return existing
      ? current
      : [
          ...current,
          {
            ...connection,
            capabilities: [...connection.capabilities],
            models: [],
            enabled: false,
          },
        ];
  },
  isValidSettingsPatch(p: {
    connectionId: string;
    baseUrl: string;
    providerId?: string | undefined;
    protocol?: string | undefined;
    capabilities?: string[] | undefined;
    models?: string[] | undefined;
    webToolsEnabled?: boolean | undefined;
  }) {
    return (
      p.connectionId === connection.connectionId &&
      p.baseUrl === connection.baseUrl &&
      (!p.providerId || p.providerId === connection.providerId) &&
      (!p.protocol || p.protocol === connection.protocol) &&
      (!p.capabilities || p.capabilities.join() === "workflow") &&
      !p.models?.length &&
      !p.webToolsEnabled
    );
  },
};

export { executeWorkflow };
export type { RunningHubExecutorContext, RunningHubRouteOptions };
