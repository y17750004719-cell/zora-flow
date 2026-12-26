import { randomUUID } from "node:crypto";
import {
  type AgentEngineId,
  type ThinkingEffort,
  agentEngineIdSchema,
  thinkingEffortSchema,
} from "@zora/shared";

import type { AuthenticatedUser, LocalClient } from "../../database/user.js";

export class ThreadServiceError extends Error {
  readonly statusCode: number;
  readonly code: "session_not_found";

  constructor(message: string, statusCode: number) {
    super(message);
    this.code = "session_not_found";
    this.statusCode = statusCode;
  }
}

export type SessionThreadBinding = {
  agentEngine?: AgentEngineId;
  agentAccountId?: string;
  externalSessionId?: string;
  builtinHandoffAfter?: string;
  agentModel?: string;
  reasoningEffort?: ThinkingEffort;
  canvasId: string;
  sessionId: string;
  threadId: string;
};

export type ThreadService = {
  createThreadId(): string;
  resolveOwnedSessionThread(
    user: Pick<AuthenticatedUser, "accessToken" | "id">,
    sessionId: string,
  ): Promise<SessionThreadBinding>;
};

export function createThreadService(options: {
  createUserClient: (accessToken: string) => LocalClient;
  threadIdFactory?: () => string;
}): ThreadService {
  const threadIdFactory =
    options.threadIdFactory ?? (() => `thread_${randomUUID()}`);

  return {
    createThreadId() {
      return threadIdFactory();
    },

    async resolveOwnedSessionThread(user, sessionId) {
      const client = options.createUserClient(user.accessToken);
      const { data, error } = await client
        .from("chat_sessions")
        .select(
          "id, canvas_id, thread_id, created_by, agent_engine, agent_account_id, external_session_id, builtin_handoff_after, agent_model, reasoning_effort",
        )
        .eq("id", sessionId)
        .single();

      if (error || !data || (data.created_by && data.created_by !== user.id)) {
        throw new ThreadServiceError("Session not found.", 404);
      }

      if (!data.thread_id) {
        throw new ThreadServiceError(
          "Session is not resumable because no thread is bound yet.",
          409,
        );
      }

      const engine = agentEngineIdSchema.safeParse(data.agent_engine);
      const effort = thinkingEffortSchema.safeParse(data.reasoning_effort);
      return {
        ...(engine.success ? { agentEngine: engine.data } : {}),
        ...(data.agent_account_id
          ? { agentAccountId: data.agent_account_id }
          : {}),
        ...(data.external_session_id
          ? { externalSessionId: data.external_session_id }
          : {}),
        ...(data.builtin_handoff_after
          ? { builtinHandoffAfter: data.builtin_handoff_after }
          : {}),
        ...(data.agent_model ? { agentModel: data.agent_model } : {}),
        ...(effort.success ? { reasoningEffort: effort.data } : {}),
        sessionId: data.id,
        canvasId: data.canvas_id,
        threadId: data.thread_id,
      };
    },
  };
}
