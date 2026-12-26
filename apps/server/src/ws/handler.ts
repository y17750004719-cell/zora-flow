import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { WebSocket } from "ws";
import type { PendingQuestionRegistry } from "../agent/pending-question-registry.js";

import {
  type RunCreateRequest,
  type WsResumeCommand,
  accountSwitchNotice,
  compactionNotice,
  normalizeStreamEvent,
  wsCommandSchema,
  wsRpcResponseSchema,
} from "@zora/shared";
import type { ContentBlock, StreamEvent, ToolBlock } from "@zora/shared";
import { AgentRunnerDisabledError } from "../agent/runners/registry.js";
import type { AgentRunService } from "../agent/runtime.js";
import type {
  AuthenticatedUser,
  RequestAuthenticator,
} from "../database/user.js";
import type { AgentRunMetadataService } from "../features/agent-runs/agent-run-service.js";
import type { ViewerService } from "../features/bootstrap/ensure-user-foundation.js";
import type { ChatService } from "../features/chat/chat-service.js";
import type { ThreadService } from "../features/chat/thread-service.js";
import type { SettingsService } from "../features/settings/settings-service.js";
import {
  classifyRunError,
  sanitizeErrorForClient,
} from "../utils/error-sanitizer.js";
import type { ConnectionManager } from "./connection-manager.js";
import type { CanvasEventBuffer } from "./event-buffer.js";
import { createPipelineLogger } from "./logger.js";

type RegisterWsOptions = {
  pendingQuestions?: PendingQuestionRegistry;
  resolveAgentEngine?: AgentRunService["resolveEngine"];
  agentRuns: AgentRunService;
  agentRunMetadataService?: AgentRunMetadataService;
  auth?: RequestAuthenticator;
  chatService?: ChatService;
  connectionManager: ConnectionManager;
  eventBuffer?: CanvasEventBuffer;
  settingsService?: SettingsService;
  threadService?: ThreadService;
  viewerService?: ViewerService;
};

export async function registerWsRoute(
  app: FastifyInstance,
  options: RegisterWsOptions,
) {
  const { agentRuns, connectionManager } = options;

  app.get(
    "/api/ws",
    { websocket: true },
    (socket: WebSocket, request: FastifyRequest) => {
      const url = new URL(request.url, `http://${request.headers.host}`);
      const token = url.searchParams.get("token");

      if (!options.auth) {
        socket.close(4001, "Unauthorized");
        return;
      }

      // Request authentication is asynchronous. Install a tiny buffer before
      // starting it so commands sent immediately after the browser's `open`
      // event are not lost while the authenticated message handler is attaching.
      const pendingMessages: Array<Buffer | string> = [];
      const bufferMessage = (raw: Buffer | string) => {
        pendingMessages.push(raw);
      };
      socket.on("message", bufferMessage);

      void authenticateAndBind(
        socket,
        token ?? "local",
        request,
        options,
        agentRuns,
        connectionManager,
        pendingMessages,
        bufferMessage,
      );
    },
  );
}

async function authenticateAndBind(
  socket: WebSocket,
  token: string,
  _request: FastifyRequest,
  options: RegisterWsOptions,
  agentRuns: AgentRunService,
  connectionManager: ConnectionManager,
  pendingMessages: Array<Buffer | string>,
  bufferMessage: (raw: Buffer | string) => void,
) {
  const log = createPipelineLogger("ws");

  let authenticatedUser: AuthenticatedUser;
  try {
    const fakeRequest = {
      headers: { authorization: `Bearer ${token}` },
    } as unknown as FastifyRequest;
    const authenticator = options.auth;
    if (!authenticator) {
      throw new Error("WebSocket authenticator is not configured");
    }
    const user = await authenticator.authenticate(fakeRequest);
    if (!user) {
      log.warn("auth_rejected", { reason: "invalid_token" });
      socket.close(4001, "Unauthorized");
      return;
    }
    authenticatedUser = user;
    log.info("connected", { userId: user.id });
  } catch (err) {
    log.warn("auth_error", {
      error: err instanceof Error ? err.message : String(err),
    });
    socket.close(4001, "Unauthorized");
    return;
  }

  if (socket.readyState !== 1) return;

  // Use client-provided connectionId for reconnect identity; fallback to server UUID
  const urlForParams = new URL(_request.url, `http://${_request.headers.host}`);
  const connectionId =
    urlForParams.searchParams.get("connectionId") || randomUUID();
  connectionManager.register(connectionId, authenticatedUser.id, socket);

  // Replace the pre-authentication buffer with the real command handler. The
  // swap is synchronous, so no message can arrive between these operations.
  socket.off("message", bufferMessage);

  // Heartbeat with pong timeout (spec §1.3: 60s no-pong → disconnect)
  let lastPong = Date.now();
  socket.on("pong", () => {
    lastPong = Date.now();
  });

  const pingInterval = setInterval(() => {
    if (Date.now() - lastPong > 60_000) {
      log.warn("pong_timeout", { userId: authenticatedUser.id });
      socket.terminate();
      return;
    }
    if (socket.readyState === 1) {
      socket.ping();
    }
  }, 30_000);

  let resumeRequest = 0;
  const handleMessage = (raw: Buffer | string) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(
        typeof raw === "string" ? raw : raw.toString("utf-8"),
      );
    } catch {
      socket.send(JSON.stringify({ type: "error", message: "Invalid JSON" }));
      return;
    }

    const obj = parsed as Record<string, unknown>;

    if (obj.type === "rpc.response") {
      try {
        const rpcResponse = wsRpcResponseSchema.parse(parsed);
        connectionManager.handleRpcResponse(connectionId, {
          type: rpcResponse.type,
          id: rpcResponse.id,
          ...(rpcResponse.result !== undefined
            ? { result: rpcResponse.result }
            : {}),
          ...(rpcResponse.error !== undefined
            ? { error: rpcResponse.error }
            : {}),
        });
      } catch {
        // Ignore malformed RPC responses
      }
      return;
    }

    if (obj.type === "command") {
      let msg: ReturnType<typeof wsCommandSchema.parse>;
      try {
        msg = wsCommandSchema.parse(parsed);
      } catch {
        socket.send(
          JSON.stringify({ type: "error", message: "Invalid command format" }),
        );
        return;
      }

      if (msg.action === "agent.run") {
        const p = msg.payload;
        void handleRunCommand(
          authenticatedUser,
          connectionId,
          {
            sessionId: p.sessionId,
            conversationId: p.conversationId,
            prompt: p.prompt,
            ...(p.canvasId !== undefined ? { canvasId: p.canvasId } : {}),
            ...(p.canvasVisibleBounds !== undefined
              ? { canvasVisibleBounds: p.canvasVisibleBounds }
              : {}),
            ...(p.attachments !== undefined
              ? { attachments: p.attachments }
              : {}),
            ...(p.imageGenerationPreference !== undefined
              ? { imageGenerationPreference: p.imageGenerationPreference }
              : {}),
            ...(p.videoGenerationPreference !== undefined
              ? { videoGenerationPreference: p.videoGenerationPreference }
              : {}),
            ...(p.mentions !== undefined ? { mentions: p.mentions } : {}),
            ...(p.model !== undefined ? { model: p.model } : {}),
            ...(p.agentEngine !== undefined
              ? { agentEngine: p.agentEngine }
              : {}),
            ...(p.agentAccountId !== undefined
              ? { agentAccountId: p.agentAccountId }
              : {}),
            ...(p.thinkingEffort !== undefined
              ? { thinkingEffort: p.thinkingEffort }
              : {}),
          },
          agentRuns,
          connectionManager,
          options,
          msg.requestId,
        );
      } else if (msg.action === "agent.cancel") {
        log.info("run_cancel", {
          userId: authenticatedUser.id,
          runId: msg.payload.runId,
        });
        const { runId } = msg.payload;
        const cancelResult = agentRuns.cancelRun(runId);
        const canvasId = connectionManager.getEntry(connectionId)?.canvasId;
        // A terminal event may still be waiting for the reply to be persisted.
        const found =
          Boolean(cancelResult) ||
          Boolean(canvasId && connectionManager.hasActiveRun(canvasId, runId));
        connectionManager.sendTo(connectionId, {
          type: "command.ack",
          action: "agent.cancel",
          payload: {
            runId,
            found,
            ...(found ? {} : { error: "Run not found" }),
          },
        });
      } else if (msg.action === "chat.question_answer") {
        const command = msg;
        void (async () => {
          let authorized = false;
          try {
            if (options.threadService) {
              await options.threadService.resolveOwnedSessionThread(
                authenticatedUser,
                command.payload.sessionId,
              );
              authorized = true;
            }
          } catch {
            authorized = false;
          }
          const status = authorized
            ? (options.pendingQuestions?.resolveAnswer({
                ...command.payload,
                userId: authenticatedUser.id,
              }) ?? "not_found")
            : "forbidden";
          connectionManager.sendTo(connectionId, {
            type: "command.ack",
            action: command.action,
            payload: {
              ...(command.requestId ? { requestId: command.requestId } : {}),
              questionId: command.payload.questionId,
              status: status === "ok" ? "accepted" : status,
            },
          });
        })();
      } else if (msg.action === "canvas.resume") {
        const current = ++resumeRequest;
        void resumeCanvas(
          authenticatedUser,
          connectionId,
          msg,
          options,
          () =>
            current === resumeRequest &&
            connectionManager.get(connectionId) === socket,
        ).catch((error) => {
          log.warn("canvas_resume_failed", {
            error: sanitizeErrorForClient(error),
          });
        });
      }
    }
  };

  socket.on("message", handleMessage);
  for (const raw of pendingMessages.splice(0)) {
    handleMessage(raw);
  }

  socket.on("close", () => {
    log.info("disconnected", { userId: authenticatedUser.id, connectionId });
    clearInterval(pingInterval);
    connectionManager.remove(connectionId, socket);
  });

  socket.on("error", () => {
    log.error("socket_error", { userId: authenticatedUser.id, connectionId });
    clearInterval(pingInterval);
    connectionManager.remove(connectionId, socket);
  });
}

async function resumeCanvas(
  user: AuthenticatedUser,
  connectionId: string,
  command: WsResumeCommand,
  options: RegisterWsOptions,
  isCurrent: () => boolean,
) {
  const { payload, requestId } = command;
  const { canvasId, sessionId, lastSeq, generation, runId } = payload;
  const {
    connectionManager,
    eventBuffer,
    threadService,
    agentRunMetadataService,
  } = options;
  const scoped = payload.replayScope === "session" && Boolean(sessionId);
  let authorized = true;
  if (sessionId && threadService) {
    try {
      authorized =
        (await threadService.resolveOwnedSessionThread(user, sessionId))
          .canvasId === canvasId;
    } catch {
      authorized = false;
    }
  }
  if (!isCurrent()) return;
  let settlement: StreamEvent | null = null;
  if (
    authorized &&
    scoped &&
    sessionId &&
    runId &&
    !connectionManager.hasActiveRun(canvasId, runId)
  ) {
    settlement =
      (await agentRunMetadataService?.getSettlement(sessionId, runId)) ?? null;
  }
  if (!isCurrent()) return;
  // Re-snapshot after the history query so events arriving during the read are included.
  const current =
    scoped && sessionId
      ? eventBuffer?.getSessionReplay(canvasId, sessionId, lastSeq, generation)
      : undefined;
  const missed = !authorized
    ? []
    : (current?.missed ?? eventBuffer?.getAfter(canvasId, lastSeq) ?? []);
  const active = authorized
    ? connectionManager.getActiveRun(canvasId, sessionId)
    : null;
  const terminalIds = new Set(
    missed.flatMap(({ event }) =>
      event.type === "run.completed" ||
      event.type === "run.failed" ||
      event.type === "run.canceled"
        ? [event.runId]
        : [],
    ),
  );
  if (settlement) {
    if (terminalIds.has(settlement.runId)) settlement = null;
    else terminalIds.add(settlement.runId);
  }
  if (authorized) connectionManager.bindCanvas(connectionId, canvasId);
  connectionManager.sendTo(connectionId, {
    type: "command.ack",
    action: "canvas.resume",
    payload: {
      ...(requestId ? { requestId } : {}),
      canvasId,
      ...(authorized && sessionId && threadService
        ? {
            pendingQuestions:
              options.pendingQuestions?.listPendingForSession(
                user.id,
                sessionId,
              ) ?? [],
          }
        : {}),
      latestSeq: authorized ? (eventBuffer?.getLatestSeq(canvasId) ?? 0) : 0,
      ...(scoped
        ? {
            generation: current?.generation,
            gap: current?.gap ?? null,
          }
        : {}),
      activeRunId: active?.runId ?? null,
      activeRunStartedAt: active?.startedAt ?? null,
      activeSessionId: active?.sessionId ?? null,
      replayed: missed.length,
      replayedTerminalRunIds: [...terminalIds],
    },
  });
  for (const entry of missed)
    connectionManager.sendTo(connectionId, {
      type: "event",
      event: entry.event,
      seq: entry.seq,
      replay: true,
      ...(scoped ? { sessionId, generation: current?.generation } : {}),
    });
  if (settlement)
    connectionManager.sendTo(connectionId, {
      type: "event",
      event: settlement,
      replay: true,
    });
}

async function handleRunCommand(
  authenticatedUser: AuthenticatedUser,
  connectionId: string,
  payload: Omit<RunCreateRequest, "accessToken">,
  agentRuns: AgentRunService,
  connectionManager: ConnectionManager,
  services: RegisterWsOptions,
  requestId?: string,
) {
  const log = createPipelineLogger("agent.run", {
    userId: authenticatedUser.id,
    sessionId: payload.sessionId,
  });
  const ack = (result: Record<string, unknown>) =>
    connectionManager.sendTo(connectionId, {
      type: "command.ack",
      action: "agent.run",
      payload: { ...result, ...(requestId === undefined ? {} : { requestId }) },
    });
  const reject = (code: string) =>
    ack({ status: "rejected", code, sessionId: payload.sessionId });
  const canvasId = payload.canvasId ?? payload.conversationId;
  let threadId: string | undefined;
  if (services.threadService) {
    try {
      const binding = await services.threadService.resolveOwnedSessionThread(
        authenticatedUser,
        payload.sessionId,
      );
      if (binding.canvasId !== canvasId) {
        reject("session_not_found");
        return;
      }
      threadId = binding.threadId;
    } catch (error) {
      log.warn("thread_resolve_failed", {
        error: sanitizeErrorForClient(error),
      });
      reject("session_not_found");
      return;
    }
  }
  const claim = connectionManager.claimRun(
    canvasId,
    payload.sessionId,
    threadId,
  );
  if (!claim) {
    reject("session_busy");
    return;
  }
  try {
    await runClaimedCommand(
      authenticatedUser,
      connectionId,
      payload,
      canvasId,
      threadId,
      agentRuns,
      connectionManager,
      services,
      claim.accept,
      ack,
      log,
    );
  } catch (error) {
    log.error("run_start_failed", { error: sanitizeErrorForClient(error) });
    reject(
      error instanceof AgentRunnerDisabledError
        ? error.code
        : "run_start_failed",
    );
  } finally {
    claim.release();
  }
}

async function runClaimedCommand(
  authenticatedUser: AuthenticatedUser,
  connectionId: string,
  payload: Omit<RunCreateRequest, "accessToken">,
  canvasId: string,
  threadId: string | undefined,
  agentRuns: AgentRunService,
  connectionManager: ConnectionManager,
  services: RegisterWsOptions,
  accept: (runId: string, startedAt: number) => void,
  acknowledge: (result: Record<string, unknown>) => boolean,
  log: ReturnType<typeof createPipelineLogger>,
) {
  let model: string | undefined;
  const engine =
    services.resolveAgentEngine?.(payload.agentEngine) ??
    payload.agentEngine ??
    "builtin";
  if (
    engine === "builtin" &&
    !payload.model &&
    services.settingsService &&
    services.viewerService
  ) {
    try {
      const viewer =
        await services.viewerService.ensureViewer(authenticatedUser);
      const settings = await services.settingsService.getWorkspaceSettings(
        authenticatedUser,
        viewer.workspace.id,
      );
      model = settings.defaultModel;
    } catch (error) {
      log.warn("model_resolve_failed", {
        error: sanitizeErrorForClient(error),
      });
    }
  }
  const resolvedModel = payload.model ?? model;
  const response = agentRuns.createRun(payload, {
    accessToken: authenticatedUser.accessToken,
    userId: authenticatedUser.id,
    retainedForSocket: true,
    ...(resolvedModel ? { model: resolvedModel } : {}),
    ...(threadId ? { threadId } : {}),
  });
  const { runId } = response;
  try {
    if (threadId && services.agentRunMetadataService) {
      await services.agentRunMetadataService.createAcceptedRun({
        ...(resolvedModel ? { model: resolvedModel } : {}),
        runId,
        sessionId: payload.sessionId,
        threadId,
      });
    }
  } catch (error) {
    agentRuns.cancelRun(runId);
    throw error;
  }
  const runStartedAt = Date.now();
  accept(runId, runStartedAt);
  connectionManager.bindCanvas(connectionId, canvasId);
  let ackSent = acknowledge(response);
  if (!ackSent) {
    for (let i = 0; i < 5; i++) {
      await new Promise((r) => setTimeout(r, 500));
      ackSent = acknowledge(response);
      if (ackSent) break;
    }
  }
  log.lap("ack_sent", { runId, connectionId, delivered: ackSent });

  const publish = (event: StreamEvent) => {
    const seq = services.eventBuffer?.push(canvasId, event, payload.sessionId);
    const generation = services.eventBuffer?.getGeneration(canvasId);
    connectionManager.pushToCanvas(
      canvasId,
      event,
      seq,
      generation ? { sessionId: payload.sessionId, generation } : undefined,
    );
  };
  const keepAlive = setInterval(() => {
    connectionManager.sendTo(connectionId, { type: "keep-alive" });
  }, 15_000);

  // Accumulate assistant content blocks for server-side persistence
  const assistantText: string[] = [];
  const assistantBlocks: ContentBlock[] = [];
  let terminalEvent:
    | Extract<
        StreamEvent,
        { type: "run.completed" | "run.failed" | "run.canceled" }
      >
    | undefined;

  try {
    let firstEvent = true;
    for await (const event of agentRuns.streamRun(runId, {
      deferSettlement: Boolean(services.chatService),
    })) {
      const normalizedEvent = normalizeStreamEvent(event);
      if (!normalizedEvent) {
        log.error("invalid_stream_event", {
          runId,
          eventType:
            typeof event === "object" && event !== null && "type" in event
              ? String((event as { type?: unknown }).type)
              : "unknown",
        });
        throw new Error("Agent stream emitted an invalid event");
      }

      if (firstEvent) {
        log.lap("first_token", { runId });
        firstEvent = false;
      }

      // Release the chat after the reply has been saved, including partial replies.
      if (
        normalizedEvent.type === "run.completed" ||
        normalizedEvent.type === "run.failed" ||
        normalizedEvent.type === "run.canceled"
      ) {
        terminalEvent = normalizedEvent;
        continue;
      }

      // Buffer for replay on reconnect
      publish(normalizedEvent);

      // Accumulate content for server-side persistence
      const lastBlock = assistantBlocks.at(-1);
      const eventTime = Date.parse(normalizedEvent.timestamp);
      if (
        lastBlock?.type === "thinking" &&
        lastBlock.startedAt !== undefined &&
        ["message.delta", "tool.started", "tool.completed"].includes(
          normalizedEvent.type,
        )
      ) {
        lastBlock.durationMs = Math.max(0, eventTime - lastBlock.startedAt);
      }
      if (normalizedEvent.type === "context.updated") {
        const block = {
          type: "context_status" as const,
          status: normalizedEvent.status,
        };
        const index = assistantBlocks.findIndex(
          (item) => item.type === "context_status",
        );
        if (index < 0) assistantBlocks.unshift(block);
        else assistantBlocks[index] = block;
      } else if (normalizedEvent.type === "context.compacted") {
        assistantBlocks.push(compactionNotice(normalizedEvent));
      } else if (normalizedEvent.type === "account.switched") {
        assistantBlocks.push(accountSwitchNotice(normalizedEvent));
      } else if (normalizedEvent.type === "message.delta") {
        if (lastBlock && lastBlock.type === "text") {
          (lastBlock as { type: "text"; text: string }).text +=
            normalizedEvent.delta;
        } else {
          assistantBlocks.push({ type: "text", text: normalizedEvent.delta });
        }
        assistantText.push(normalizedEvent.delta);
      } else if (normalizedEvent.type === "thinking.delta") {
        if (lastBlock?.type === "thinking")
          lastBlock.thinking += normalizedEvent.delta;
        else
          assistantBlocks.push({
            type: "thinking",
            thinking: normalizedEvent.delta,
            startedAt: eventTime,
          });
      } else if (normalizedEvent.type === "tool.started") {
        assistantBlocks.push({
          type: "tool",
          toolCallId: normalizedEvent.toolCallId,
          toolName: normalizedEvent.toolName,
          status: "running" as const,
          startedAt: eventTime,
          ...(normalizedEvent.input ? { input: normalizedEvent.input } : {}),
        });
      } else if (normalizedEvent.type === "tool.completed") {
        const idx = assistantBlocks.findIndex(
          (b) =>
            b.type === "tool" &&
            (b as ToolBlock).toolCallId === normalizedEvent.toolCallId,
        );
        if (idx >= 0) {
          const tool = assistantBlocks[idx] as ToolBlock;
          assistantBlocks[idx] = {
            ...tool,
            status: "completed" as const,
            completedAt: eventTime,
            ...(tool.startedAt !== undefined
              ? { durationMs: Math.max(0, eventTime - tool.startedAt) }
              : {}),
            ...(normalizedEvent.output
              ? { output: normalizedEvent.output }
              : {}),
            ...(normalizedEvent.outputSummary
              ? { outputSummary: normalizedEvent.outputSummary }
              : {}),
            ...(normalizedEvent.artifacts
              ? { artifacts: normalizedEvent.artifacts }
              : {}),
          };
        }
      }
    }
    log.lap("stream_done", { runId });
  } catch (error) {
    const message = sanitizeErrorForClient(error);
    log.error("stream_error", { runId, error: message });
    terminalEvent = {
      type: "run.failed",
      runId,
      error: {
        code: "run_failed",
        message,
        details: { errorCode: classifyRunError(error) },
      },
      timestamp: new Date().toISOString(),
    };
  } finally {
    const completedAt = terminalEvent
      ? Date.parse(terminalEvent.timestamp)
      : Date.now();
    const status =
      terminalEvent?.type === "run.canceled"
        ? "canceled"
        : terminalEvent?.type === "run.completed"
          ? "completed"
          : "failed";
    // The stream has ended; missing tool results must not persist as running.
    for (const block of assistantBlocks) {
      if (
        block.type === "thinking" &&
        block.durationMs === undefined &&
        block.startedAt !== undefined
      ) {
        block.durationMs = Math.max(0, completedAt - block.startedAt);
      }
      if (block.type === "tool" && block.status === "running") {
        block.status = "completed";
        block.completedAt = completedAt;
        if (block.startedAt !== undefined)
          block.durationMs = Math.max(0, completedAt - block.startedAt);
        block.outputSummary =
          terminalEvent?.type === "run.canceled"
            ? "已停止生成。"
            : "处理失败：Agent 已结束，但未收到工具结果。";
      }
    }
    if (terminalEvent?.type === "run.canceled") {
      assistantBlocks.push({ type: "text", text: "已停止生成。" });
      assistantText.push(
        assistantText.some(Boolean) ? "\n\n已停止生成。" : "已停止生成。",
      );
    }

    try {
      if (!terminalEvent) {
        terminalEvent = {
          type: "run.failed",
          runId,
          timestamp: new Date(completedAt).toISOString(),
          error: { code: "run_failed", message: "Agent 运行提前结束。" },
        };
      }
      if (services.chatService) {
        terminalEvent = await persistChatTerminal({
          user: authenticatedUser,
          sessionId: payload.sessionId,
          threadId: services.agentRunMetadataService ? threadId : undefined,
          terminal: terminalEvent,
          startedAt: runStartedAt,
          content: assistantText.join(""),
          contentBlocks: assistantBlocks,
          status,
          chatService: services.chatService,
          publish,
          log,
        });
      }
      publish(terminalEvent);
    } finally {
      clearInterval(keepAlive);
    }
  }
}

async function persistChatTerminal({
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
