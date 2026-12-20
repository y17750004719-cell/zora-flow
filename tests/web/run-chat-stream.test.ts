import type { WebSocketHandle } from "@/hooks/use-websocket";
import { runChatStream } from "@/lib/run-chat-stream";
import type { RunCreateRequest, StreamEvent } from "@zora/shared";
import { afterEach, expect, it, vi } from "vitest";

const request: RunCreateRequest = {
  sessionId: "s",
  conversationId: "c",
  canvasId: "c",
  prompt: "test",
};
function setup() {
  const unsubscribe = vi.fn();
  const listeners = new Set<(event: StreamEvent) => void>();
  const ws: WebSocketHandle = {
    connected: true,
    startRun: vi.fn(),
    cancelRun: vi.fn(),
    resumeCanvas: vi.fn(),
    registerRPC: vi.fn(() => () => {}),
    onEvent: (listener) => {
      listeners.add(listener);
      return () => {
        unsubscribe();
        listeners.delete(listener);
      };
    },
  };
  return { ws, unsubscribe, listeners };
}
afterEach(() => vi.useRealTimers());

it("pauses on a missing acknowledgement and always removes the listener", async () => {
  vi.useFakeTimers();
  const { ws, unsubscribe } = setup();
  const promise = runChatStream(
    ws,
    request,
    vi.fn(),
    new AbortController().signal,
  );
  const rejected = expect(promise).rejects.toThrow("ack timeout");
  await vi.advanceTimersByTimeAsync(10_000);
  await rejected;
  expect(unsubscribe).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it("cleans up on local disposal and ignores a late acknowledgement", async () => {
  vi.useFakeTimers();
  const { ws, unsubscribe, listeners } = setup();
  const controller = new AbortController();
  const promise = runChatStream(ws, request, vi.fn(), controller.signal);
  const rejected = expect(promise).rejects.toThrow("Chat changed");
  controller.abort();
  await rejected;
  vi.mocked(ws.startRun).mock.calls[0]?.[1]?.({
    type: "command.ack",
    action: "agent.run",
    payload: { runId: "late" },
  });
  expect(listeners.size).toBe(0);
  expect(unsubscribe).toHaveBeenCalledOnce();
  expect(ws.cancelRun).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it.each([true, false])(
  "stops the acknowledged server run (stop before ack: %s)",
  async (stopEarly) => {
    const { ws, listeners } = setup();
    const stop = new AbortController();
    const onEvent = vi.fn();
    const promise = runChatStream(
      ws,
      request,
      onEvent,
      new AbortController().signal,
      stop.signal,
    );
    if (stopEarly) {
      stop.abort();
      expect(ws.cancelRun).not.toHaveBeenCalled();
    }
    vi.mocked(ws.startRun).mock.calls[0]?.[1]?.({
      type: "command.ack",
      action: "agent.run",
      payload: { runId: "active" },
    });
    if (!stopEarly) stop.abort();
    expect(ws.cancelRun).toHaveBeenCalledExactlyOnceWith(
      "active",
      expect.any(Function),
    );
    expect(listeners.size).toBe(1);

    const event = {
      type: "run.canceled" as const,
      runId: "active",
      timestamp: "2026-12-05T00:00:00.000Z",
    };
    for (const listener of listeners) listener(event);
    await promise;
    expect(onEvent).toHaveBeenCalledWith(event);
    expect(listeners.size).toBe(0);
  },
);
