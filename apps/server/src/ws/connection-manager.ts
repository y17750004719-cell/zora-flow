import { randomUUID } from "node:crypto";
import { type StreamEvent, normalizeStreamEvent } from "@zora/shared";
import type { WebSocket } from "ws";

import { structuredLogger } from "../utils/structured-logger.js";

type PendingRPC = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
};

export type ConnectionEntry = {
  ws: WebSocket;
  userId: string;
  connectionId: string;
  canvasId: string | null;
};

type ActiveRun = { runId: string; startedAt: number; sessionId?: string };

export class ConnectionManager {
  /** Primary store: connectionId -> entry */
  private connections = new Map<string, ConnectionEntry>();
  /** User-level index: userId -> set of connectionIds */
  private userIndex = new Map<string, Set<string>>();
  /** Canvas-level index: canvasId -> set of connectionIds */
  private canvasIndex = new Map<string, Set<string>>();
  private runClaims = new Map<string, symbol>();
  private activeRuns = new Map<string, Map<string, ActiveRun>>();
  /** Pending RPC calls, keyed by unique request UUID (unchanged) */
  private pendingRPCs = new Map<string, PendingRPC>();

  // ---------------------------------------------------------------------------
  // Registration & removal
  // ---------------------------------------------------------------------------

  /**
   * Register a connection. Multiple connections per user are allowed.
   * If the same connectionId already exists (reconnect), replace only that entry
   * without closing any other connections.
   */
  register(connectionId: string, userId: string, ws: WebSocket): void {
    const existing = this.connections.get(connectionId);
    if (existing) {
      // Reconnect for same connectionId: clean up old entry from indexes
      this.removeFromIndexes(connectionId, existing);
    }

    const entry: ConnectionEntry = { ws, userId, connectionId, canvasId: null };
    this.connections.set(connectionId, entry);

    let userSet = this.userIndex.get(userId);
    if (!userSet) {
      userSet = new Set();
      this.userIndex.set(userId, userSet);
    }
    userSet.add(connectionId);
  }

  /** Remove a connection from all indexes. */
  remove(connectionId: string, ws?: WebSocket): boolean {
    const entry = this.connections.get(connectionId);
    if (!entry || (ws && entry.ws !== ws)) return false;
    this.removeFromIndexes(connectionId, entry);
    this.connections.delete(connectionId);
    return true;
  }

  /**
   * Associate a connection with a canvas.
   * Updates the canvasIndex so events can be broadcast to all viewers of that canvas.
   */
  bindCanvas(connectionId: string, canvasId: string): void {
    const entry = this.connections.get(connectionId);
    if (!entry) return;

    // Remove from previous canvas index if switching canvases
    if (entry.canvasId && entry.canvasId !== canvasId) {
      const prevSet = this.canvasIndex.get(entry.canvasId);
      if (prevSet) {
        prevSet.delete(connectionId);
        if (prevSet.size === 0) this.canvasIndex.delete(entry.canvasId);
      }
    }

    entry.canvasId = canvasId;

    let canvasSet = this.canvasIndex.get(canvasId);
    if (!canvasSet) {
      canvasSet = new Set();
      this.canvasIndex.set(canvasId, canvasSet);
    }
    canvasSet.add(connectionId);
  }

  claimRun(canvasId: string, sessionId: string, threadId?: string) {
    const key = threadId ? `thread:${threadId}` : `session:${sessionId}`;
    if (this.runClaims.has(key)) return null;
    const claim = Symbol();
    this.runClaims.set(key, claim);
    return {
      accept: (runId: string, startedAt: number) => {
        if (this.runClaims.get(key) !== claim) return;
        const runs =
          this.activeRuns.get(canvasId) ?? new Map<string, ActiveRun>();
        runs.set(sessionId, { runId, startedAt, sessionId });
        this.activeRuns.set(canvasId, runs);
      },
      release: () => {
        if (this.runClaims.get(key) !== claim) return;
        this.runClaims.delete(key);
        const runs = this.activeRuns.get(canvasId);
        runs?.delete(sessionId);
        if (!runs?.size) this.activeRuns.delete(canvasId);
      },
    };
  }

  getActiveRun(canvasId: string, sessionId?: string) {
    const runs = this.activeRuns.get(canvasId);
    if (!runs) return null;
    if (sessionId !== undefined) return runs.get(sessionId) ?? null;
    return [...runs.values()].at(-1) ?? null;
  }

  // ---------------------------------------------------------------------------
  // Lookups
  // ---------------------------------------------------------------------------

  hasActiveRun(canvasId: string, runId: string): boolean {
    return [...(this.activeRuns.get(canvasId)?.values() ?? [])].some(
      (run) => run.runId === runId,
    );
  }

  /** Get the WebSocket for a specific connection. */
  get(connectionId: string): WebSocket | undefined {
    return this.connections.get(connectionId)?.ws;
  }

  /** Get the full ConnectionEntry for a specific connection. */
  getEntry(connectionId: string): ConnectionEntry | undefined {
    return this.connections.get(connectionId);
  }

  // ---------------------------------------------------------------------------
  // Broadcasting (StreamEvent)
  // ---------------------------------------------------------------------------

  /** Send a StreamEvent to ALL connections viewing a specific canvas. */
  pushToCanvas(
    canvasId: string,
    event: StreamEvent,
    seq?: number,
    scope?: { sessionId: string; generation: string },
  ): void {
    const ids = this.canvasIndex.get(canvasId);
    if (!ids) return;
    const normalizedEvent = normalizeStreamEvent(event);
    if (!normalizedEvent) {
      structuredLogger.error("ws_malformed_event", {
        eventType: event?.type ?? "unknown",
      });
      return;
    }
    const payload = JSON.stringify({
      type: "event",
      event: normalizedEvent,
      seq,
      ...scope,
    });
    for (const cid of ids) {
      const entry = this.connections.get(cid);
      if (entry && entry.ws.readyState === 1) {
        entry.ws.send(payload);
      }
    }
  }

  /** Send a StreamEvent to ALL connections for a user. */
  pushToUser(userId: string, event: StreamEvent): void {
    const ids = this.userIndex.get(userId);
    if (!ids) return;
    const normalizedEvent = normalizeStreamEvent(event);
    if (!normalizedEvent) {
      structuredLogger.error("ws_malformed_event", {
        eventType: event?.type ?? "unknown",
      });
      return;
    }
    const payload = JSON.stringify({ type: "event", event: normalizedEvent });
    for (const cid of ids) {
      const entry = this.connections.get(cid);
      if (entry && entry.ws.readyState === 1) {
        entry.ws.send(payload);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Direct messaging
  // ---------------------------------------------------------------------------

  /** Send a raw JSON message to a specific connection. */
  sendTo(connectionId: string, message: Record<string, unknown>): boolean {
    const entry = this.connections.get(connectionId);
    if (!entry || entry.ws.readyState !== 1) return false;
    entry.ws.send(JSON.stringify(message));
    return true;
  }

  // ---------------------------------------------------------------------------
  // RPC (unchanged semantics, keyed by UUID)
  // ---------------------------------------------------------------------------

  /**
   * RPC to a specific connection by connectionId.
   */
  async rpc<T = unknown>(
    connectionId: string,
    method: string,
    params: Record<string, unknown>,
    timeout = 10_000,
  ): Promise<T> {
    const ws = this.connections.get(connectionId)?.ws;

    if (!ws || ws.readyState !== 1) {
      throw new Error(`Connection ${connectionId} not available`);
    }

    const id = randomUUID();

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRPCs.delete(id);
        reject(new Error(`RPC timeout: ${method} (${timeout}ms)`));
      }, timeout);

      this.pendingRPCs.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
        timer,
      });

      ws.send(
        JSON.stringify({
          type: "rpc.request",
          id,
          method,
          params,
        }),
      );
    });
  }

  /**
   * Handle an incoming RPC response. Keyed by the unique RPC request UUID,
   * so connectionId is accepted but not needed for dispatch.
   */
  handleRpcResponse(
    _connectionId: string,
    msg: { type: "rpc.response"; id: string; result?: unknown; error?: string },
  ): void {
    const pending = this.pendingRPCs.get(msg.id);
    if (!pending) return;

    this.pendingRPCs.delete(msg.id);
    clearTimeout(pending.timer);

    if (msg.error) {
      pending.reject(new Error(msg.error));
    } else {
      pending.resolve(msg.result);
    }
  }

  // ---------------------------------------------------------------------------
  // Lifecycle
  // ---------------------------------------------------------------------------

  dispose(): void {
    for (const pending of this.pendingRPCs.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error("ConnectionManager disposed"));
    }
    this.pendingRPCs.clear();
    this.connections.clear();
    this.userIndex.clear();
    this.canvasIndex.clear();
    this.activeRuns.clear();
    this.runClaims.clear();
  }

  // ---------------------------------------------------------------------------
  // Internal helpers
  // ---------------------------------------------------------------------------

  private removeFromIndexes(
    connectionId: string,
    entry: ConnectionEntry,
  ): void {
    // Remove from user index
    const userSet = this.userIndex.get(entry.userId);
    if (userSet) {
      userSet.delete(connectionId);
      if (userSet.size === 0) this.userIndex.delete(entry.userId);
    }

    // Remove from canvas index
    if (entry.canvasId) {
      const canvasSet = this.canvasIndex.get(entry.canvasId);
      if (canvasSet) {
        canvasSet.delete(connectionId);
        if (canvasSet.size === 0) this.canvasIndex.delete(entry.canvasId);
      }
    }
  }
}
