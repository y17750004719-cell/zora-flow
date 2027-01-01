import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { WebSocket } from "ws";
import { resumeCanvas } from "./canvas-resume.js";
import { handleRunCommand } from "./run-command.js";

import { wsCommandSchema, wsRpcResponseSchema } from "@zora/shared";
import type { AgentRunService } from "../agent/runtime.js";
import type { AuthenticatedUser } from "../database/user.js";
import { sanitizeErrorForClient } from "../utils/error-sanitizer.js";
import type { ConnectionManager } from "./connection-manager.js";
import { createPipelineLogger } from "./logger.js";

import type { RegisterWsOptions } from "./types.js";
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
            ...(p.activeDesignDocument !== undefined
              ? { activeDesignDocument: p.activeDesignDocument }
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
