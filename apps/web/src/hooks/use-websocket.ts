"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import type {
  RunCreateRequest,
  StreamEvent,
  UserQuestionAnswerItem,
  WsCommandAck,
  WsRpcRequest,
} from "@zora/shared";
import { normalizeStreamEvent } from "@zora/shared";
import { clientLogger } from "../lib/client-logger";
import { getServerBaseUrl } from "../lib/env";

type AckCallback = (ack: WsCommandAck) => void;
type ReplayCursor = { seq: number; generation: string };

type EventCallback = (
  event: StreamEvent,
  seq?: number,
  replay?: boolean,
  generation?: string,
) => void;
type RPCHandler = (
  params: Record<string, unknown>,
) => Promise<Record<string, unknown>>;

export type WebSocketHandle = {
  connected: boolean;
  startRun: (
    payload: RunCreateRequest,
    onAck?: (ack: WsCommandAck) => void,
  ) => void;
  cancelRun: (runId: string, onAck?: AckCallback) => void;
  answerQuestion?: (
    payload: {
      runId: string;
      sessionId: string;
      questionId: string;
      action: "submit" | "cancel";
      answers?: UserQuestionAnswerItem[];
    },
    onAck: AckCallback,
  ) => boolean;
  onEvent: (cb: EventCallback) => () => void;
  registerRPC: (method: string, handler: RPCHandler) => () => void;
  resumeCanvas: (
    canvasId: string,
    onAck?: AckCallback,
    sessionId?: string,
    runId?: string,
  ) => void;
  recordSessionCursor?: (
    canvasId: string,
    sessionId: string,
    seq: number,
    generation: string,
  ) => void;
};

export function useWebSocket(getToken: () => string | null): WebSocketHandle {
  const wsRef = useRef<WebSocket | null>(null);
  const connectionIdRef = useRef(
    typeof crypto !== "undefined" && crypto.randomUUID
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
  const [connected, setConnected] = useState(false);
  const reconnectAttempt = useRef(0);
  const reconnectTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const disposed = useRef(false);

  const eventListeners = useRef<Set<EventCallback>>(new Set());
  const ackListeners = useRef<Map<string, (ack: WsCommandAck) => void>>(
    new Map(),
  );
  const resumeAcks = useRef(new Map<string, AckCallback | undefined>());
  const sessionCursors = useRef(new Map<string, ReplayCursor>());
  const rpcHandlers = useRef<Map<string, RPCHandler>>(new Map());

  const connect = useCallback(() => {
    const token = getToken();
    if (disposed.current) return;
    // Skip if already connected -- prevents React Strict Mode double-mount
    // from replacing an active connection mid-stream
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      return;
    }
    // Close any existing connection before creating a new one
    if (wsRef.current) {
      wsRef.current.onclose = null; // prevent reconnect from old socket
      wsRef.current.close();
      wsRef.current = null;
    }
    if (!token) {
      // Token not yet available (auth loading) -- retry shortly
      reconnectTimer.current = setTimeout(connect, 500);
      return;
    }

    const serverBase = getServerBaseUrl();
    const wsUrl = `${serverBase.replace(/^http/, "ws")}/api/ws?token=${encodeURIComponent(token)}&connectionId=${encodeURIComponent(connectionIdRef.current)}`;

    const ws = new WebSocket(wsUrl);
    wsRef.current = ws;

    ws.onopen = () => {
      clientLogger.debug("websocket_connected", {
        connectionId: connectionIdRef.current,
      });
      setConnected(true);
      reconnectAttempt.current = 0;
    };

    ws.onmessage = (event) => {
      if (wsRef.current !== ws) return;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(event.data as string) as Record<string, unknown>;
      } catch (err) {
        console.warn("[ws] failed to parse incoming message:", err);
        return;
      }

      if (msg.type === "event") {
        const streamEvent = normalizeStreamEvent(msg.event);
        if (!streamEvent) {
          const eventRecord =
            msg.event && typeof msg.event === "object"
              ? (msg.event as Record<string, unknown>)
              : undefined;
          console.warn("[ws] received malformed stream event", {
            messageType: msg.type,
            eventType: eventRecord?.type ?? null,
          });
          return;
        }
        for (const cb of eventListeners.current) {
          try {
            if (typeof msg.seq === "number")
              cb(
                streamEvent,
                msg.seq,
                msg.replay === true,
                typeof msg.generation === "string" ? msg.generation : undefined,
              );
            else cb(streamEvent);
          } catch (listenerErr) {
            // Prevent one listener's error from breaking others
            console.error("[ws] event listener threw:", listenerErr);
          }
        }
      } else if (msg.type === "command.ack") {
        const ack = msg as unknown as WsCommandAck;
        let key = ack.action;
        if (ack.action === "agent.cancel")
          key = `agent.cancel:${ack.payload?.runId}`;
        if (ack.action === "chat.question_answer")
          key = `chat.question_answer:${ack.payload?.requestId}`;
        if (ack.action === "agent.run") {
          if (typeof ack.payload?.requestId === "string") {
            key = `agent.run:${ack.payload.requestId}`;
          } else {
            const candidates = [...ackListeners.current.keys()].filter(
              (entry) => entry.startsWith("agent.run:"),
            );
            if (candidates.length === 1 && candidates[0]) key = candidates[0];
          }
        }
        let cb: AckCallback | undefined;
        if (key === "canvas.resume") {
          const requestId =
            typeof ack.payload?.requestId === "string"
              ? ack.payload.requestId
              : resumeAcks.current.keys().next().value;
          if (requestId) {
            cb = resumeAcks.current.get(requestId);
            resumeAcks.current.delete(requestId);
          }
        } else cb = ackListeners.current.get(key);
        if (cb) {
          ackListeners.current.delete(key);
          try {
            cb(ack);
          } catch (ackErr) {
            console.error("[ws] ack listener threw:", ackErr);
          }
        }
      } else if (msg.type === "rpc.request") {
        void handleRpcRequest(ws, msg as unknown as WsRpcRequest);
      }
      // Unknown message types are silently ignored -- server may add new types
    };

    ws.onclose = (event) => {
      // Only handle close for the CURRENT connection.
      // React Strict Mode creates two connections; when the server replaces
      // the old one, its close event fires after remount resets disposed=false.
      // Without this guard, we'd enter a reconnect loop.
      if (wsRef.current !== ws) return;

      // The server may retry the initial run ACK on the replacement socket.
      const startAck = ackListeners.current.get("agent.run");
      ackListeners.current.clear();
      if (startAck) ackListeners.current.set("agent.run", startAck);
      resumeAcks.current.clear();
      sessionCursors.current.clear();
      setConnected(false);
      wsRef.current = null;

      if (event.code === 4001) {
        console.warn("[ws] Auth rejected, will retry with fresh token");
      }

      if (!disposed.current) {
        const delay = Math.min(30_000, 1000 * 2 ** reconnectAttempt.current);
        const attempt = reconnectAttempt.current + 1;
        clientLogger.debug("websocket_reconnect_scheduled", {
          attempt,
          delayMs: delay,
          code: event.code,
        });
        reconnectAttempt.current = attempt;
        reconnectTimer.current = setTimeout(connect, delay);
      }
    };

    ws.onerror = () => {
      ws.close();
    };
  }, [getToken]);

  async function handleRpcRequest(ws: WebSocket, req: WsRpcRequest) {
    const handler = rpcHandlers.current.get(req.method);
    if (!handler) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(
          JSON.stringify({
            type: "rpc.response",
            id: req.id,
            error: `No handler for method: ${req.method}`,
          }),
        );
      }
      return;
    }

    try {
      const result = await handler(req.params);
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "rpc.response", id: req.id, result }));
      }
    } catch (error) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(
          JSON.stringify({
            type: "rpc.response",
            id: req.id,
            error:
              error instanceof Error ? error.message : "RPC handler failed",
          }),
        );
      }
    }
  }

  useEffect(() => {
    disposed.current = false;
    setConnected(false);
    connect();
    return () => {
      disposed.current = true;
      if (reconnectTimer.current) clearTimeout(reconnectTimer.current);
      const ws = wsRef.current;
      wsRef.current = null;
      ws?.close();
      ackListeners.current.clear();
      resumeAcks.current.clear();
      sessionCursors.current.clear();
    };
  }, [connect]);

  const sendCommand = useCallback(
    (
      action: string,
      payload: Record<string, unknown>,
      requestId?: string,
    ): boolean => {
      const ws = wsRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        console.warn(
          "[ws] command dropped -- not connected, readyState:",
          ws?.readyState,
        );
        return false;
      }
      try {
        ws.send(
          JSON.stringify({ type: "command", action, payload, requestId }),
        );
        return true;
      } catch (err) {
        // Guard against serialization errors (e.g. circular refs in payload)
        console.error("[ws] failed to send command:", action, err);
        return false;
      }
    },
    [],
  );

  const startRun = useCallback(
    (payload: RunCreateRequest, onAck?: (ack: WsCommandAck) => void) => {
      const requestId = crypto.randomUUID();
      const key = `agent.run:${requestId}`;
      if (!sendCommand("agent.run", payload, requestId) || !onAck) return;
      const expire = setTimeout(() => ackListeners.current.delete(key), 15_000);
      ackListeners.current.set(key, (ack) => {
        clearTimeout(expire);
        onAck(ack);
      });
    },
    [sendCommand],
  );

  const cancelRun = useCallback(
    (runId: string, onAck?: AckCallback) => {
      if (sendCommand("agent.cancel", { runId }) && onAck)
        ackListeners.current.set(`agent.cancel:${runId}`, onAck);
    },
    [sendCommand],
  );

  const answerQuestion = useCallback<
    NonNullable<WebSocketHandle["answerQuestion"]>
  >(
    (payload, onAck) => {
      const requestId = crypto.randomUUID();
      const key = `chat.question_answer:${requestId}`;
      if (!sendCommand("chat.question_answer", payload, requestId))
        return false;
      const expire = setTimeout(() => ackListeners.current.delete(key), 5000);
      ackListeners.current.set(key, (ack) => {
        clearTimeout(expire);
        onAck(ack);
      });
      return true;
    },
    [sendCommand],
  );

  const recordSessionCursor = useCallback(
    (canvasId: string, sessionId: string, seq: number, generation: string) => {
      const key = JSON.stringify([canvasId, sessionId]);
      const old = sessionCursors.current.get(key);
      if (!old || old.generation !== generation || seq > old.seq)
        sessionCursors.current.set(key, { seq, generation });
    },
    [],
  );

  const resumeCanvas = useCallback(
    (
      canvasId: string,
      onAck?: AckCallback,
      sessionId?: string,
      runId?: string,
    ) => {
      const requestId = crypto.randomUUID();
      const key = JSON.stringify([canvasId, sessionId]);
      const cursor = sessionId ? sessionCursors.current.get(key) : undefined;
      if (
        sendCommand(
          "canvas.resume",
          {
            canvasId,
            sessionId,
            runId,
            lastSeq: cursor?.seq ?? 0,
            ...(sessionId
              ? { replayScope: "session", generation: cursor?.generation }
              : {}),
          },
          requestId,
        )
      ) {
        // Pending acknowledgements belong to this connection, including overlapping canvas changes.
        if (resumeAcks.current.size >= 32)
          resumeAcks.current.delete(
            resumeAcks.current.keys().next().value ?? "",
          );
        resumeAcks.current.set(requestId, (ack) => {
          if (ack.payload?.gap === "generation")
            sessionCursors.current.delete(key);
          onAck?.(ack);
        });
      }
    },
    [sendCommand],
  );

  const onEvent = useCallback((cb: EventCallback) => {
    eventListeners.current.add(cb);
    return () => {
      eventListeners.current.delete(cb);
    };
  }, []);

  const registerRPC = useCallback((method: string, handler: RPCHandler) => {
    rpcHandlers.current.set(method, handler);
    return () => {
      rpcHandlers.current.delete(method);
    };
  }, []);

  return {
    connected,
    startRun,
    cancelRun,
    answerQuestion,
    onEvent,
    registerRPC,
    resumeCanvas,
    recordSessionCursor,
  };
}
