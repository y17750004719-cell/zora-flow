import type { SessionStats, StreamEvent } from "@zora/shared";
import type { LocalClient } from "../../database/admin.js";
import { tableRows } from "../../database/file-store.js";
import { aggregateSessionStats } from "./session-stats.js";
import type {
  CreateAcceptedAgentRunInput,
  UpdateAgentRunInput,
} from "./types.js";

export class AgentRunPersistenceError extends Error {
  readonly statusCode: number;
  readonly code: "application_error";

  constructor(message: string, statusCode = 500) {
    super(message);
    this.code = "application_error";
    this.statusCode = statusCode;
  }
}

export type AgentRunMetadataService = {
  createAcceptedRun(input: CreateAcceptedAgentRunInput): Promise<void>;
  getSessionStats(sessionId: string): Promise<SessionStats>;
  getSettlement(sessionId: string, runId: string): Promise<StreamEvent | null>;
  recoverInterruptedRuns(): Promise<number>;
  updateRun(input: UpdateAgentRunInput): Promise<void>;
};

export function createAgentRunMetadataService(options: {
  getAdminClient: () => LocalClient;
}): AgentRunMetadataService {
  return {
    async getSessionStats(sessionId) {
      const { data, error } = await options
        .getAdminClient()
        .from("agent_runs")
        .select("completed_at, created_at, performance, status, usage")
        .eq("session_id", sessionId)
        .order("created_at", { ascending: false });
      if (error) {
        throw new AgentRunPersistenceError(
          "Failed to read session statistics.",
        );
      }
      return aggregateSessionStats(sessionId, data ?? []);
    },
    async getSettlement(sessionId, runId) {
      const { data } = await options
        .getAdminClient()
        .from("agent_runs")
        .select(
          "id,status,completed_at,error_code,error_message,assistant_message_id",
        )
        .eq("id", runId)
        .eq("session_id", sessionId)
        .maybeSingle();
      if (!data?.completed_at || !["completed", "failed"].includes(data.status))
        return null;
      const row = data as typeof data & { assistant_message_id?: string };
      const base = {
        runId,
        timestamp: data.completed_at,
        ...(row.assistant_message_id
          ? { assistantMessageId: row.assistant_message_id }
          : {}),
      };
      if (data.status === "completed")
        return { ...base, type: "run.completed" };
      if (data.error_code === "run_canceled")
        return { ...base, type: "run.canceled" };
      return {
        ...base,
        type: "run.failed",
        error: {
          code: "run_failed",
          message: data.error_message ?? "运行未完成。",
          ...(data.error_code
            ? { details: { errorCode: data.error_code } }
            : {}),
        },
      };
    },
    async recoverInterruptedRuns() {
      const completedAt = new Date().toISOString();
      return options.getAdminClient().database.transaction((state) => {
        let recovered = 0;
        for (const run of tableRows(state, "agent_runs")) {
          if (!["accepted", "running"].includes(String(run.status))) continue;
          Object.assign(run, {
            completed_at: completedAt,
            error_code: "server_restart",
            error_message: "服务器重启，本次 Agent 运行已中断。",
            status: "failed",
            updated_at: completedAt,
          });
          recovered++;
        }
        return recovered;
      });
    },
    async createAcceptedRun(input) {
      const { error } = await options
        .getAdminClient()
        .from("agent_runs")
        .insert({
          id: input.runId,
          model: input.model ?? null,
          session_id: input.sessionId,
          status: "accepted",
          thread_id: input.threadId,
        });

      if (error) {
        throw new AgentRunPersistenceError("Failed to persist accepted run.");
      }
    },

    async updateRun(input) {
      const { error } = await options
        .getAdminClient()
        .from("agent_runs")
        .update(agentRunPatch(input))
        .eq("id", input.runId);

      if (error) {
        throw new AgentRunPersistenceError("Failed to update run metadata.");
      }
    },
  };
}

export function agentRunPatch(input: UpdateAgentRunInput) {
  return {
    ...(input.completedAt ? { completed_at: input.completedAt } : {}),
    ...(input.errorCode ? { error_code: input.errorCode } : {}),
    ...(input.errorMessage ? { error_message: input.errorMessage } : {}),
    ...(input.performance ? { performance: input.performance } : {}),
    status: input.status,
    ...(input.usage ? { usage: input.usage } : {}),
  };
}
