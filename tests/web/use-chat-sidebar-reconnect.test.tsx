import { useChatSessions } from "@/hooks/use-chat-sessions";
import { useChatSidebarReconnect } from "@/hooks/use-chat-sidebar-reconnect";
import { useChatSidebarSend } from "@/hooks/use-chat-sidebar-send";
import { useChatStream } from "@/hooks/use-chat-stream";
import type { WebSocketHandle } from "@/hooks/use-websocket";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ChatMessage, StreamEvent } from "@zora/shared";
import { useRef } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createTestWebSocket } from "./helpers/mock-ws";

const { fetchSessions, fetchMessages, saveMessage } = vi.hoisted(() => ({
  fetchSessions: vi.fn(),
  fetchMessages: vi.fn(),
  saveMessage: vi.fn(),
}));
vi.mock("@/lib/server-api", () => ({
  fetchSessions,
  fetchMessages,
  saveMessage,
  createSession: vi.fn(),
  deleteSession: vi.fn(),
  updateSessionTitle: vi.fn(),
}));
const history: ChatMessage = {
  id: "history",
  role: "user",
  content: "Earlier message",
  createdAt: "2026-12-05T00:00:00.000Z",
};
beforeEach(() => {
  fetchSessions
    .mockReset()
    .mockResolvedValue({ sessions: [{ id: "session" }] });
  fetchMessages.mockReset().mockResolvedValue({ messages: [history] });
  saveMessage.mockReset().mockResolvedValue({
    message: { ...history, id: "saved-user", content: "Continue" },
  });
});
afterEach(cleanup);

function setup(local = false) {
  const listeners = new Set<(event: StreamEvent) => void>();
  const onRunFailed = vi.fn();
  const setStreaming = vi.fn();
  const ws = createTestWebSocket({
    startRun: vi.fn(),
    resumeCanvas: vi.fn((_canvasId, ack) =>
      ack?.({
        type: "command.ack",
        action: "canvas.resume",
        payload: { activeRunId: "resumed", activeSessionId: "session" },
      }),
    ),
    onEvent: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  });
  const updateSessionMessages = vi.fn();
  const localSend = local ? {} : null;
  const sessionRef = { current: "session" };
  const result = renderHook(
    ({ session }) => {
      sessionRef.current = session;
      useChatSidebarReconnect({
        ws,
        getActiveSend: () => localSend,
        onRunFailed,
        activeSessionIdRef: sessionRef,
        applyStreamEvent: vi.fn(),
        canvasId: "canvas",
        initialPromptSent: { current: false },
        onCanvasSync: undefined,
        onImageGenerated: undefined,
        onVideoGenerated: undefined,
        onStreamEvent: undefined,
        reloadMessages: vi.fn().mockResolvedValue(undefined),
        sessionsLoading: false,
        setStreaming,
        updateSessionMessages,
      });
    },
    { initialProps: { session: "session" } },
  );
  return { ...result, ws, listeners, onRunFailed, setStreaming };
}

it("reports resumed run failures before releasing streaming state", async () => {
  const { ws, listeners, onRunFailed, setStreaming } = setup();
  await waitFor(() => expect(ws.resumeCanvas).toHaveBeenCalled());
  act(() => {
    for (const listener of listeners)
      listener({
        type: "run.failed",
        runId: "resumed",
        timestamp: new Date().toISOString(),
        error: { code: "run_failed", message: "offline" },
      });
  });
  expect(onRunFailed).toHaveBeenCalledOnce();
  expect(setStreaming).toHaveBeenLastCalledWith(false);
  expect(listeners.size).toBe(0);
});

it("lets the existing local sender consume replay instead of duplicating its listener", async () => {
  const { ws, listeners } = setup(true);
  await waitFor(() => expect(ws.resumeCanvas).toHaveBeenCalled());
  expect(listeners.size).toBe(0);
});

it("only resumes the task in its own session", async () => {
  const { listeners, rerender, ws } = setup();
  await waitFor(() => expect(listeners.size).toBe(1));
  rerender({ session: "other" });
  await waitFor(() => expect(ws.resumeCanvas).toHaveBeenCalledTimes(2));
  expect(listeners.size).toBe(0);
  rerender({ session: "session" });
  await waitFor(() => expect(listeners.size).toBe(1));
});

type ConnectionProps = {
  connected: boolean;
  initialPrompt?: string | undefined;
};

function setupReal(initialProps: ConnectionProps = { connected: true }) {
  type Listener = Parameters<WebSocketHandle["onEvent"]>[0];
  const listeners = new Set<Listener>();
  const ws = createTestWebSocket({
    connected: initialProps.connected,
    startRun: vi.fn((_payload, ack) =>
      ack?.({
        type: "command.ack",
        action: "agent.run",
        payload: { runId: "local-run" },
      }),
    ),
    onEvent: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
  const result = renderHook(
    ({ connected, initialPrompt }: ConnectionProps) => {
      const sessions = useChatSessions({
        canvasId: "canvas",
        accessToken: "token",
      });
      const { applyStreamEvent } = useChatStream(
        sessions.updateSessionMessages,
      );
      const socket = { ...ws, connected };
      const sender = useChatSidebarSend({
        ...sessions,
        ws: socket,
        canvasId: "canvas",
        applyStreamEvent,
        agentModelRef: useRef(null),
        activeImageGenerationPreferenceRef: useRef(undefined),
        activeVideoGenerationPreferenceRef: useRef(undefined),
        chatInputRef: useRef(null),
        clearComposerAttachments: vi.fn(),
        showToast: vi.fn(),
      });
      const stopResumedRun = useChatSidebarReconnect({
        ...sessions,
        ws: socket,
        initialPrompt,
        initialPromptSent: useRef(false),
        canvasId: "canvas",
        applyStreamEvent,
        getActiveSend: sender.getActiveSend,
        onCanvasSync: undefined,
        onImageGenerated: undefined,
        onVideoGenerated: undefined,
        onStreamEvent: undefined,
      });
      return { ...sessions, ...sender, stopResumedRun };
    },
    { initialProps },
  );
  const resume = (
    activeRunId: string | null,
    replayedTerminalRunIds: string[] = [],
  ) =>
    vi.mocked(ws.resumeCanvas).mock.lastCall?.[1]?.({
      type: "command.ack",
      action: "canvas.resume",
      payload: {
        activeRunId,
        activeSessionId: "session",
        replayedTerminalRunIds,
      },
    });
  const emit = (event: StreamEvent, seq?: number, replay?: boolean) => {
    for (const listener of listeners) listener(event, seq, replay);
  };
  return { ...result, ws, resume, emit };
}

it("merges persisted history on reconnect without dropping the local reply or replaying its token twice", async () => {
  const { result, ws, resume, emit, rerender } = setupReal();
  await waitFor(() => expect(ws.resumeCanvas).toHaveBeenCalledOnce());
  act(() => resume(null));
  act(() => {
    void result.current.handleSend("Continue");
  });
  await waitFor(() => expect(ws.startRun).toHaveBeenCalledOnce());

  const token = {
    type: "message.delta",
    delta: "partial",
    messageId: "reply",
    runId: "local-run",
    timestamp: history.createdAt,
  } as const;
  act(() => emit(token, 1));
  const assistantId = result.current.messages.at(-1)?.id;
  rerender({ connected: false });
  fetchMessages.mockResolvedValue({
    messages: [
      { ...history, content: "Refreshed history" },
      { ...history, id: "saved-user", content: "Continue" },
    ],
  });
  rerender({ connected: true });
  await waitFor(() => expect(ws.resumeCanvas).toHaveBeenCalledTimes(2));
  act(() => {
    resume("local-run");
    emit(token, 1, true);
    emit({ ...token, delta: " reply" }, 2, true);
  });
  expect(result.current.streaming).toBe(true);
  expect(result.current.messages.map(({ id }) => id)).toEqual([
    "history",
    "saved-user",
    assistantId,
  ]);
  expect(result.current.messages[0]?.contentBlocks).toEqual([
    { type: "text", text: "Refreshed history" },
  ]);
  expect(result.current.messages.at(-1)?.contentBlocks).toEqual([
    { type: "text", text: "partial reply", sourceMessageId: "reply" },
  ]);
});

it.each([null, "another-run"])(
  "releases a local send that ended offline (active: %s)",
  async (activeRunId) => {
    const { result, ws, resume, rerender } = setupReal();
    await waitFor(() => expect(ws.resumeCanvas).toHaveBeenCalledOnce());
    act(() => resume(null));
    act(() => {
      void result.current.handleSend("Continue");
    });
    await waitFor(() => expect(ws.startRun).toHaveBeenCalledOnce());
    rerender({ connected: false });
    fetchMessages.mockResolvedValue({
      messages: [
        history,
        { ...history, id: "saved-user", content: "Continue" },
        {
          ...history,
          id: "saved-reply",
          role: "assistant",
          content: "Finished offline",
        },
      ],
    });
    rerender({ connected: true });
    await waitFor(() => expect(ws.resumeCanvas).toHaveBeenCalledTimes(2));
    await act(async () => resume(activeRunId));
    expect(result.current.streaming).toBe(false);
    expect(result.current.getActiveSend()).toBeNull();
    expect(result.current.messages.map(({ id }) => id)).toEqual([
      "history",
      "saved-user",
      "saved-reply",
    ]);
  },
);

it("keeps the local run until its buffered terminal event arrives", async () => {
  const { result, ws, resume, emit, rerender } = setupReal();
  await waitFor(() => expect(ws.resumeCanvas).toHaveBeenCalledOnce());
  act(() => resume(null));
  act(() => {
    void result.current.handleSend("Continue");
  });
  await waitFor(() => expect(ws.startRun).toHaveBeenCalledOnce());
  rerender({ connected: false });
  fetchMessages.mockResolvedValue({
    messages: [
      history,
      { ...history, id: "saved-user" },
      {
        ...history,
        id: "saved-reply",
        role: "assistant",
        content: "已停止生成。",
      },
    ],
  });
  rerender({ connected: true });
  await waitFor(() => expect(ws.resumeCanvas).toHaveBeenCalledTimes(2));
  act(() => resume(null, ["local-run"]));
  expect(result.current.streaming).toBe(true);
  await act(async () => {
    emit(
      {
        type: "run.canceled",
        runId: "local-run",
        assistantMessageId: "saved-reply",
        timestamp: history.createdAt,
      },
      2,
      true,
    );
  });
  expect(result.current.streaming).toBe(false);
  expect(result.current.messages.map(({ id }) => id)).toEqual([
    "history",
    "saved-user",
    "saved-reply",
  ]);
  expect(result.current.messages.at(-1)?.contentBlocks).toEqual([
    { type: "text", text: "已停止生成。" },
  ]);
});

it("clears stopping state when the server no longer has the run", async () => {
  const { result, ws, resume } = setupReal();
  await waitFor(() => expect(ws.resumeCanvas).toHaveBeenCalledOnce());
  act(() => resume(null));
  act(() => {
    void result.current.handleSend("Continue");
  });
  await waitFor(() => expect(ws.startRun).toHaveBeenCalledOnce());
  act(() => result.current.stopActiveSend());
  await act(async () =>
    vi.mocked(ws.cancelRun).mock.lastCall?.[1]?.({
      type: "command.ack",
      action: "agent.cancel",
      payload: { runId: "local-run", found: false },
    }),
  );
  expect(result.current.streaming).toBe(false);
  expect(result.current.stopActiveSend()).toBe(false);
});

it("resumes after the initial prompt gate is cleared", async () => {
  const { result, ws, resume, rerender } = setupReal({
    connected: true,
    initialPrompt: "Initial",
  });
  await waitFor(() => expect(result.current.sessionsLoading).toBe(false));
  expect(ws.resumeCanvas).not.toHaveBeenCalled();
  rerender({ connected: true });
  await waitFor(() =>
    expect(ws.resumeCanvas).toHaveBeenCalledWith(
      "canvas",
      expect.any(Function),
      "session",
    ),
  );
  act(() => resume("remote"));
  expect(result.current.streaming).toBe(true);
  expect(result.current.messages.at(-1)?.id).toBe("resumed_remote");
});

it("waits for a selected session to load and discards a slower response from the previous session", async () => {
  const { result, ws, resume } = setupReal();
  await waitFor(() => expect(ws.resumeCanvas).toHaveBeenCalledOnce());
  act(() => resume(null));
  let finishSlow: (response: { messages: ChatMessage[] }) => void = () => {};
  let finishFast: (response: { messages: ChatMessage[] }) => void = () => {};
  fetchMessages.mockResolvedValue({
    messages: [{ ...history, id: "fast-history" }],
  });
  fetchMessages
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishSlow = resolve;
        }),
    )
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishFast = resolve;
        }),
    );
  act(() => {
    void result.current.handleSelectSession("slow");
  });
  act(() => {
    void result.current.handleSelectSession("fast");
  });
  expect(result.current.messagesLoading).toBe(true);
  expect(ws.resumeCanvas).toHaveBeenCalledOnce();
  await act(async () =>
    finishFast({ messages: [{ ...history, id: "fast-history" }] }),
  );
  await waitFor(() => expect(ws.resumeCanvas).toHaveBeenCalledTimes(2));
  await act(async () =>
    finishSlow({ messages: [{ ...history, id: "slow-history" }] }),
  );
  expect(result.current.messages.map(({ id }) => id)).toEqual(["fast-history"]);
  expect(result.current.activeSessionId).toBe("fast");
  expect(ws.resumeCanvas).toHaveBeenLastCalledWith(
    "canvas",
    expect.any(Function),
    "fast",
  );
});

it("keeps a resumed placeholder across a second disconnect and releases it on a missing cancel ACK", async () => {
  const { result, ws, resume, emit, rerender } = setupReal();
  await waitFor(() => expect(ws.resumeCanvas).toHaveBeenCalledOnce());
  act(() => resume("remote"));
  const token = {
    type: "message.delta",
    delta: "remote partial",
    messageId: "reply",
    runId: "remote",
    timestamp: history.createdAt,
  } as const;
  act(() => emit(token, 1));
  rerender({ connected: false });
  rerender({ connected: true });
  await waitFor(() => expect(ws.resumeCanvas).toHaveBeenCalledTimes(2));
  act(() => {
    resume("remote");
    emit(token, 1, true);
  });
  expect(result.current.messages.at(-1)).toMatchObject({
    id: "resumed_remote",
    contentBlocks: [{ type: "text", text: "remote partial" }],
  });
  act(() => result.current.stopResumedRun());
  await act(async () =>
    vi.mocked(ws.cancelRun).mock.lastCall?.[1]?.({
      type: "command.ack",
      action: "agent.cancel",
      payload: { runId: "remote", found: false },
    }),
  );
  expect(result.current.streaming).toBe(false);
  expect(result.current.messages.map(({ id }) => id)).toEqual(["history"]);
});

it("keeps prepended history and fetches the gap when a whole new page arrives offline", async () => {
  const line = (id: string, second: number) => ({
    ...history,
    id,
    createdAt: new Date(Date.UTC(2026, 11, 5, 0, 0, second)).toISOString(),
  });
  const older = line("older", 1);
  const initial = line("initial", 2);
  const gap = line("gap", 3);
  const latest = line("latest", 4);
  fetchMessages.mockResolvedValueOnce({
    messages: [initial],
    nextCursor: "back",
  });
  const { result } = setupReal({ connected: false });
  await waitFor(() => expect(result.current.hasOlder).toBe(true));
  expect(result.current.messages.map(({ id }) => id)).toEqual(["initial"]);
  fetchMessages.mockResolvedValueOnce({
    messages: [older, initial],
    nextCursor: null,
  });
  const anchor = vi.fn();
  await act(() => result.current.loadOlder(anchor));
  expect(anchor).toHaveBeenCalledOnce();
  expect(result.current.messages.map(({ id }) => id)).toEqual([
    "older",
    "initial",
  ]);
  expect(result.current.hasOlder).toBe(false);
  act(() =>
    result.current.updateSessionMessages("session", (previous) => [
      ...previous,
      { id: "live", role: "assistant", contentBlocks: [], pending: true },
    ]),
  );
  fetchMessages.mockResolvedValueOnce({
    messages: [latest],
    nextCursor: "latest-back",
  });
  fetchMessages.mockResolvedValueOnce({
    messages: [gap, latest],
    nextCursor: null,
  });
  await act(() => result.current.reloadMessages("session"));
  expect(fetchMessages).toHaveBeenLastCalledWith(
    "token",
    "session",
    { after: JSON.stringify([initial.createdAt, "initial"]), limit: 40 },
    expect.any(AbortSignal),
  );
  expect(result.current.messages.map(({ id }) => id)).toEqual([
    "older",
    "initial",
    "gap",
    "latest",
    "live",
  ]);
  expect(result.current.hasOlder).toBe(false);
});
