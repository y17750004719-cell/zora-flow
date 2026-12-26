import { setTimeout as delay } from "node:timers/promises";

import type { ContentBlock, StreamEvent } from "@zora/shared";
import type { AuthenticatedUser } from "../database/user.js";
import type { ChatService } from "../features/chat/chat-service.js";
import { sanitizeErrorForClient } from "../utils/error-sanitizer.js";
import type { createPipelineLogger } from "./logger.js";

export async function persistChatTerminal({
  user,
  sessionId,
  threadId,
  terminal,
  startedAt,
  content,
  contentBlocks,
  status,
  chatService,
  publish,
  log,
}: {
  user: AuthenticatedUser;
  sessionId: string;
  threadId: string | undefined;
  terminal: Extract<
    StreamEvent,
    { type: "run.completed" | "run.failed" | "run.canceled" }
  >;
  startedAt: number;
  content: string;
  contentBlocks: ContentBlock[];
  status: "completed" | "canceled" | "failed";
  chatService: ChatService;
  publish: (event: StreamEvent) => void;
  log: ReturnType<typeof createPipelineLogger>;
}): Promise<typeof terminal> {
  const { runId, timestamp } = terminal;
  const completedAt = Date.parse(timestamp);
  const retryDelays = [0, 250, 1_000, 3_000, 10_000];
  for (const wait of retryDelays) {
    if (wait) await delay(wait);
    let savedId: string | null;
    try {
      savedId = await chatService.settleAgentReply(user, sessionId, {
        ...(threadId ? { threadId } : {}),
        content,
        contentBlocks,
        activityMeta: {
          startedAt,
          completedAt,
          durationMs: Math.max(0, completedAt - startedAt),
          status,
        },
        run: {
          runId,
          completedAt: timestamp,
          status: status === "completed" ? "completed" : "failed",
          ...(terminal.usage ? { usage: terminal.usage } : {}),
          ...(terminal.type === "run.completed" && terminal.performance
            ? { performance: terminal.performance }
            : {}),
          ...(terminal.type === "run.canceled"
            ? {
                errorCode: "run_canceled",
                errorMessage: "Agent run was canceled.",
              }
            : {}),
          ...(terminal.type === "run.failed"
            ? {
                errorCode: terminal.error.code,
                errorMessage: terminal.error.message,
              }
            : {}),
        },
      });
    } catch (error) {
      log.warn("assistant_message_persist_failed", {
        runId,
        error: sanitizeErrorForClient(error),
      });
      if (!wait)
        publish({
          type: "run.save_pending",
          runId,
          timestamp: new Date().toISOString(),
        });
      continue;
    }
    const saved = savedId
      ? { ...terminal, assistantMessageId: savedId }
      : terminal;
    if (saved.type !== "run.completed") return saved;
    try {
      return {
        ...saved,
        sessionStats: await chatService.getSessionStats(user, sessionId),
      };
    } catch (error) {
      log.warn("assistant_session_stats_failed", {
        runId,
        error: sanitizeErrorForClient(error),
      });
      return saved;
    }
  }
  return {
    type: "run.failed",
    runId,
    timestamp: new Date().toISOString(),
    error: {
      code: "run_failed",
      details: { errorCode: "reply_save_failed" },
      message: "回复保存失败。请复制当前回复以免丢失。",
    },
  };
}
