import { randomUUID } from "node:crypto";
import { type StreamEvent, normalizeStreamEvent } from "@zora/shared";

import { structuredLogger } from "../utils/structured-logger.js";

type BufferedEvent = {
  event: StreamEvent;
  timestamp: number;
  seq: number;
  sessionId?: string;
};
type Window = {
  entries: BufferedEvent[];
  generation: string;
  seq: number;
  lastWrite: number;
  droppedBySession: Map<string, number>;
};

export class CanvasEventBuffer {
  private windows = new Map<string, Window>();
  private readonly maxPerCanvas: number;
  private readonly ttlMs: number;

  constructor(options?: { maxPerCanvas?: number; ttlMs?: number }) {
    this.maxPerCanvas = options?.maxPerCanvas ?? 5000;
    this.ttlMs = options?.ttlMs ?? 10 * 60 * 1000;
  }

  push(
    canvasId: string,
    event: StreamEvent,
    sessionId?: string,
  ): number | undefined {
    const normalized = normalizeStreamEvent(event);
    if (!normalized) {
      structuredLogger.error("ws_buffer_malformed_event", {
        eventType: event?.type ?? "unknown",
      });
      return;
    }
    const now = Date.now();
    const window: Window = this.currentWindow(canvasId, now) ?? {
      entries: [],
      generation: randomUUID(),
      seq: 0,
      lastWrite: now,
      droppedBySession: new Map(),
    };
    this.windows.set(canvasId, window);
    const seq = ++window.seq;
    window.lastWrite = now;
    window.entries.push({
      event: normalized,
      seq,
      timestamp: now,
      ...(sessionId ? { sessionId } : {}),
    });
    this.trim(window, now);
    return seq;
  }

  getAfter(canvasId: string, afterSeq = 0): BufferedEvent[] {
    return (
      this.currentWindow(canvasId)?.entries.filter(
        ({ seq }) => seq > afterSeq,
      ) ?? []
    );
  }

  getSessionReplay(
    canvasId: string,
    sessionId: string,
    afterSeq: number,
    generation?: string,
  ) {
    const window = this.currentWindow(canvasId);
    const reset = generation !== undefined && generation !== window?.generation;
    const gap = reset
      ? "generation"
      : afterSeq < (window?.droppedBySession.get(sessionId) ?? 0)
        ? "trimmed"
        : null;
    return {
      generation: window?.generation,
      gap,
      missed: (window?.entries ?? []).filter(
        (entry) =>
          entry.sessionId === sessionId && (reset || entry.seq > afterSeq),
      ),
    };
  }

  getGeneration(canvasId: string) {
    return this.currentWindow(canvasId)?.generation;
  }

  getLatestSeq(canvasId: string): number {
    return this.currentWindow(canvasId)?.seq ?? 0;
  }

  cleanup(): void {
    const now = Date.now();
    for (const canvasId of this.windows.keys())
      this.currentWindow(canvasId, now);
  }

  dispose(): void {
    this.windows.clear();
  }

  private currentWindow(canvasId: string, now = Date.now()) {
    const window = this.windows.get(canvasId);
    if (!window) return undefined;
    if (now - window.lastWrite > this.ttlMs) {
      this.windows.delete(canvasId);
      return undefined;
    }
    this.trim(window, now);
    return window;
  }

  private trim(window: Window, now: number) {
    let count = Math.max(0, window.entries.length - this.maxPerCanvas);
    while (
      count < window.entries.length &&
      now - (window.entries[count]?.timestamp ?? now) > this.ttlMs
    )
      count++;
    for (const entry of window.entries.splice(0, count)) {
      if (entry.sessionId)
        window.droppedBySession.set(entry.sessionId, entry.seq);
    }
    if (window.droppedBySession.size > this.maxPerCanvas) {
      window.droppedBySession.clear();
      window.generation = randomUUID();
    }
  }
}
