import { createHash } from "node:crypto";
import type {
  ActivityMeta,
  ChatMessage,
  ChatMessageCreateRequest,
  ChatSessionSummary,
  ContentBlock,
  Database,
  Json,
  MessageListResponse,
  SessionStats,
} from "@zora/shared";
import { activityMetaSchema } from "@zora/shared";

import { tableRows } from "../../database/file-store.js";
import { insertRecord, isVisibleRecord } from "../../database/records.js";
import type { AuthenticatedUser, LocalClient } from "../../database/user.js";
import { agentRunPatch } from "../agent-runs/agent-run-service.js";
import { aggregateSessionStats } from "../agent-runs/session-stats.js";
import type { UpdateAgentRunInput } from "../agent-runs/types.js";
import { DeletionError, createTrashService } from "../cleanup/trash-service.js";
import { reconcileImageJobBlocks } from "../jobs/image-job-results.js";
import type { WebImageProxyRegistry } from "../web-images/proxy-token-registry.js";
import {
  isAgentReply,
  rehydrateWebImageTokens,
} from "../web-images/web-reference-images.js";
import type { ThreadService } from "./thread-service.js";

export class ChatServiceError extends Error {
  readonly statusCode: number;
  readonly code: "chat_error" | "session_not_found";

  constructor(
    code: "chat_error" | "session_not_found",
    message: string,
    statusCode: number,
  ) {
    super(message);
    this.code = code;
    this.statusCode = statusCode;
  }
}

type MessageRow = Database["public"]["Tables"]["chat_messages"]["Row"];
export type MessagePage = {
  limit: number;
  before?: [string, string];
  after?: [string, string];
  messageId?: string;
};

export type ChatService = {
  listSessions(
    user: AuthenticatedUser,
    canvasId: string,
  ): Promise<ChatSessionSummary[]>;
  createSession(
    user: AuthenticatedUser,
    canvasId: string,
    title?: string,
  ): Promise<ChatSessionSummary>;
  updateSessionTitle(
    user: AuthenticatedUser,
    sessionId: string,
    title: string,
  ): Promise<void>;
  deleteSession(user: AuthenticatedUser, sessionId: string): Promise<void>;
  listMessages(
    user: AuthenticatedUser,
    sessionId: string,
  ): Promise<ChatMessage[]>;
  listMessagePage(
    user: AuthenticatedUser,
    sessionId: string,
    page: MessagePage,
  ): Promise<MessageListResponse>;
  getSessionStats(
    user: AuthenticatedUser,
    sessionId: string,
  ): Promise<SessionStats>;
  settleAgentReply(
    user: AuthenticatedUser,
    sessionId: string,
    input: {
      run: UpdateAgentRunInput & { completedAt: string };
      threadId?: string;
      content: string;
      contentBlocks: ContentBlock[];
      activityMeta: ActivityMeta;
    },
  ): Promise<string | null>;
  createMessage(
    user: AuthenticatedUser,
    sessionId: string,
    input: ChatMessageCreateRequest & { activityMeta?: ActivityMeta },
  ): Promise<ChatMessage>;
};

export function createChatService(options: {
  createUserClient: (accessToken: string) => LocalClient;
  getSessionStats?: (sessionId: string) => Promise<SessionStats>;
  threadService: Pick<ThreadService, "createThreadId">;
  webImageProxyRegistry?: WebImageProxyRegistry;
}): ChatService {
  return {
    async getSessionStats(user, sessionId) {
      const client = options.createUserClient(user.accessToken);
      const { data, error } = await client
        .from("chat_sessions")
        .select("id")
        .eq("id", sessionId)
        .single();
      if (error || !data)
        throw new ChatServiceError(
          "session_not_found",
          "Session not found.",
          404,
        );
      if (options.getSessionStats) return options.getSessionStats(sessionId);
      const { data: runs, error: runsError } = await client
        .from("agent_runs")
        .select("completed_at, created_at, performance, status, usage")
        .eq("session_id", sessionId);
      if (runsError)
        throw new ChatServiceError(
          "chat_error",
          "Failed to read session statistics.",
          500,
        );
      return aggregateSessionStats(sessionId, runs ?? []);
    },
    async listSessions(user, canvasId) {
      const client = options.createUserClient(user.accessToken);
      const { data, error } = await client
        .from("chat_sessions")
        .select("id, title, updated_at")
        .eq("canvas_id", canvasId)
        .order("updated_at", { ascending: false });

      if (error) {
        throw new ChatServiceError(
          "chat_error",
          "Failed to list sessions.",
          500,
        );
      }

      return (data ?? []).map((row) => ({
        id: row.id,
        title: row.title,
        updatedAt: row.updated_at,
      }));
    },

    async createSession(user, canvasId, title) {
      const client = options.createUserClient(user.accessToken);
      const { data, error } = await client
        .from("chat_sessions")
        .insert({
          canvas_id: canvasId,
          created_by: user.id,
          thread_id: options.threadService.createThreadId(),
          ...(title ? { title } : {}),
        })
        .select("id, title, updated_at")
        .single();

      if (error || !data) {
        throw new ChatServiceError(
          "chat_error",
          "Failed to create session.",
          500,
        );
      }

      return {
        id: data.id,
        title: data.title,
        updatedAt: data.updated_at,
      };
    },

    async updateSessionTitle(user, sessionId, title) {
      const client = options.createUserClient(user.accessToken);
      const { error } = await client
        .from("chat_sessions")
        .update({ title })
        .eq("id", sessionId);

      if (error) {
        throw new ChatServiceError(
          "chat_error",
          "Failed to update session title.",
          500,
        );
      }
    },

    async deleteSession(user, sessionId) {
      const client = options.createUserClient(user.accessToken);
      try {
        await createTrashService(client).delete("chat_sessions", sessionId);
      } catch (error) {
        throw new ChatServiceError(
          error instanceof DeletionError && error.statusCode === 404
            ? "session_not_found"
            : "chat_error",
          error instanceof DeletionError
            ? error.message
            : "Failed to delete session.",
          error instanceof DeletionError ? error.statusCode : 500,
        );
      }
    },

    async listMessages(user, sessionId) {
      const client = options.createUserClient(user.accessToken);
      const { data, error } = await client
        .from("chat_messages")
        .select("id, role, content, content_blocks, created_at, activity_meta")
        .eq("session_id", sessionId)
        .order("created_at", { ascending: true });

      if (error) {
        throw new ChatServiceError(
          "chat_error",
          "Failed to list messages.",
          500,
        );
      }

      if (options.webImageProxyRegistry) {
        const session = await client
          .from("chat_sessions")
          .select("id, created_by")
          .eq("id", sessionId)
          .maybeSingle();
        if (
          session.error ||
          !session.data ||
          (session.data.created_by && session.data.created_by !== user.id)
        )
          throw new ChatServiceError(
            "session_not_found",
            "Session not found.",
            404,
          );
      }
      return hydrateMessages(
        client,
        sessionId,
        data ?? [],
        false,
        options.webImageProxyRegistry,
      );
    },

    async listMessagePage(user, sessionId, page) {
      const client = options.createUserClient(user.accessToken);
      const { data: session, error } = await client
        .from("chat_sessions")
        .select("id, created_by")
        .eq("id", sessionId)
        .maybeSingle();
      if (
        error ||
        !session ||
        (session.created_by && session.created_by !== user.id)
      ) {
        throw new ChatServiceError(
          "session_not_found",
          "Session not found.",
          404,
        );
      }
      const limit = Math.max(1, Math.min(100, page.limit));
      const boundary = page.before ?? page.after;
      const [operator, order] = page.after ? [">", "ASC"] : ["<", "DESC"];
      const filter = page.messageId
        ? "AND id=?"
        : boundary
          ? `AND (created_at, id) ${operator} (?, ?)`
          : "";
      const params = page.messageId ? [page.messageId] : (boundary ?? []);
      const result = client.database.sqlite
        .prepare(`
        SELECT data FROM chat_messages
        WHERE session_id=? AND (coalesce(deleted_at, '')='' OR deleted_at=0) ${filter}
        ORDER BY created_at ${order}, id ${order} LIMIT ?
      `)
        .all(sessionId, ...params, limit + 1) as { data: string }[];
      const rows = result
        .slice(0, limit)
        .map(({ data }) => JSON.parse(data) as MessageRow);
      const last = result.length > limit ? rows.at(-1) : undefined;
      return {
        messages: await hydrateMessages(
          client,
          sessionId,
          page.after ? rows : rows.reverse(),
          true,
          options.webImageProxyRegistry,
        ),
        nextCursor: last ? JSON.stringify([last.created_at, last.id]) : null,
      };
    },

    async settleAgentReply(user, sessionId, input) {
      const client = options.createUserClient(user.accessToken);
      const { run, threadId, content, contentBlocks, activityMeta } = input;
      const id = `reply-${createHash("sha256")
        .update(JSON.stringify([sessionId, run.runId]))
        .digest("hex")}`;
      const database = client.database;
      return database.transaction(
        (state) => {
          const session = tableRows(state, "chat_sessions")[0];
          const canvas =
            session &&
            database.rows("canvases", [String(session.canvas_id)])[0];
          const project =
            canvas && database.rows("projects", [String(canvas.project_id)])[0];
          if (
            !session ||
            !canvas ||
            !project ||
            !isVisibleRecord(
              { ...state, canvases: [canvas], projects: [project] },
              "chat_sessions",
              session,
            ) ||
            (session.created_by && session.created_by !== user.id)
          ) {
            throw new ChatServiceError(
              "session_not_found",
              "Session not found.",
              404,
            );
          }
          const persistedRun = tableRows(state, "agent_runs")[0];
          if (
            threadId &&
            (session.thread_id !== threadId ||
              persistedRun?.thread_id !== threadId ||
              persistedRun.session_id !== sessionId)
          ) {
            throw new ChatServiceError(
              "chat_error",
              "Agent run does not match this session.",
              409,
            );
          }
          const existing = tableRows(state, "chat_messages")[0];
          if (persistedRun?.settled_at || existing) return existing ? id : null;
          const hasReply = Boolean(content || contentBlocks.length);
          if (hasReply) {
            insertRecord(state, "chat_messages", {
              id,
              session_id: sessionId,
              agent_run_id: run.runId,
              role: "assistant",
              content,
              content_blocks: contentBlocks,
              activity_meta: activityMeta,
            });
            session.updated_at = new Date().toISOString();
          }
          if (persistedRun)
            Object.assign(persistedRun, agentRunPatch(run), {
              assistant_message_id: hasReply ? id : null,
              settled_at: run.completedAt,
              updated_at: new Date().toISOString(),
            });
          return hasReply ? id : null;
        },
        ["chat_sessions", "chat_messages", "agent_runs"],
        {
          table: "chat_sessions",
          ids: [sessionId],
          related: { chat_messages: [id], agent_runs: [run.runId] },
        },
      );
    },

    async createMessage(user, sessionId, input) {
      const client = options.createUserClient(user.accessToken);
      const { data, error } = await client
        .from("chat_messages")
        .insert({
          session_id: sessionId,
          role: input.role,
          content: input.content,
          ...(input.activityMeta
            ? { activity_meta: input.activityMeta as Json }
            : {}),
          content_blocks: (input.contentBlocks ??
            (input.content
              ? [{ type: "text", text: input.content }]
              : [])) as unknown as Json,
        })
        .select("id, role, content, content_blocks, created_at, activity_meta")
        .single();

      if (error || !data) {
        throw new ChatServiceError(
          "chat_error",
          "Failed to save message.",
          500,
        );
      }

      // Touch session updated_at
      await client
        .from("chat_sessions")
        .update({ updated_at: new Date().toISOString() })
        .eq("id", sessionId);

      return {
        id: data.id,
        role: data.role as "user" | "assistant",
        content: data.content,
        contentBlocks: data.content_blocks as ContentBlock[] | null,
        createdAt: data.created_at,
        ...(input.activityMeta ? { activityMeta: input.activityMeta } : {}),
      };
    },
  };
}

async function hydrateMessages(
  client: LocalClient,
  sessionId: string,
  rows: MessageRow[],
  paged = false,
  webImageProxyRegistry?: WebImageProxyRegistry,
): Promise<ChatMessage[]> {
  const jobIds = paged
    ? [
        ...new Set(
          rows.flatMap((row) =>
            ((row.content_blocks as ContentBlock[] | null) ?? []).flatMap(
              (block) =>
                block.type === "tool" && typeof block.output?.jobId === "string"
                  ? [block.output.jobId]
                  : [],
            ),
          ),
        ),
      ]
    : undefined;
  const query = client
    .from("background_jobs")
    .select(
      "id, job_type, status, result, error_code, error_message, attempt_count, max_attempts",
    )
    .eq("session_id", sessionId);
  if (jobIds?.length) query.in("id", jobIds);
  const { data: jobRows, error: jobError } =
    jobIds?.length === 0 ? { data: [], error: null } : await query;
  if (jobError) {
    throw new ChatServiceError(
      "chat_error",
      "Failed to synchronize image job status.",
      500,
    );
  }
  const imageJobs = new Map(
    (jobRows ?? []).map((job) => [
      job.id,
      job as unknown as Record<string, unknown>,
    ]),
  );

  return rows.map((row) => {
    const contentBlocks = reconcileImageJobBlocks(
      row.content_blocks as ContentBlock[] | null,
      imageJobs,
    );
    const activity = activityMetaSchema.safeParse(row.activity_meta);
    return {
      id: row.id,
      role: row.role as "user" | "assistant",
      content: row.content,
      contentBlocks:
        webImageProxyRegistry && isAgentReply(row.id, row.role)
          ? rehydrateWebImageTokens(contentBlocks, webImageProxyRegistry)
          : contentBlocks,
      createdAt: row.created_at,
      ...(activity.success ? { activityMeta: activity.data } : {}),
    };
  });
}
