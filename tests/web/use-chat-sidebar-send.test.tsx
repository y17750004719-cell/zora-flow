import type { ChatInputHandle } from "@/components/chat-input";
import { useChatSidebarSend } from "@/hooks/use-chat-sidebar-send";
import { useMessageQueue } from "@/hooks/use-message-queue";
import type { WebSocketHandle } from "@/hooks/use-websocket";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { CanvasVisibleBounds, StreamEvent, ZoraError } from "@zora/shared";
import { StrictMode, useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestWebSocket } from "./helpers/mock-ws";

const { saveMessage } = vi.hoisted(() => ({ saveMessage: vi.fn() }));
vi.mock("@/lib/server-api", () => ({ saveMessage }));

function setup(
  beforeSend?: () => Promise<void>,
  getCanvasVisibleBounds?: () => CanvasVisibleBounds | undefined,
  builtinModel?: string,
  alternateAccount?: { id: string; label: string },
  resolveAlternateAccount?: (
    id: string,
  ) => { id: string; label: string } | undefined,
) {
  const listeners = new Set<(event: StreamEvent) => void>();
  let run = 0;
  const ws = createTestWebSocket({
    startRun: vi.fn((_payload, ack) =>
      ack?.({
        type: "command.ack",
        action: "agent.run",
        payload: { runId: `run-${++run}` },
      }),
    ),
    onEvent: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  });
  const showToast = vi.fn();
  const switchToBuiltin = vi.fn();
  const clearInput = vi.fn();
  const clearAttachments = vi.fn();
  const result = renderHook(
    () => {
      const [session, setSession] = useState("session");
      const sessionRef = useRef(session);
      sessionRef.current = session;
      const queue = useMessageQueue(session);
      const [connected, setConnected] = useState(true);
      const [streaming, setStreaming] = useState(true);
      const {
        handleSend: send,
        stopActiveSend,
        queueRecovery,
        pauseResumedQueue,
      } = useChatSidebarSend({
        messageQueue: queue,
        beforeSend,
        getCanvasVisibleBounds,
        streaming,
        setStreaming,
        ws: { ...ws, connected },
        accessTokenRef: { current: "token" },
        activeSessionIdRef: sessionRef,
        activeImageGenerationPreferenceRef: { current: undefined },
        activeVideoGenerationPreferenceRef: { current: undefined },
        agentModelRef: { current: builtinModel ?? null },
        alternateAccount,
        resolveAlternateAccount,
        ...(builtinModel
          ? {
              runnerRequestRef: {
                current: {
                  engine: "codex" as const,
                  model: "cli",
                  effort: "xhigh" as const,
                },
              },
              switchToBuiltin,
            }
          : {}),
        canvasId: "canvas",
        chatInputRef: {
          current: {
            clearInput,
            getInlineBlocks: () => [],
          } as unknown as ChatInputHandle,
        },
        clearComposerAttachments: clearAttachments,
        applyStreamEvent: vi.fn(),
        autoTitleSession: vi.fn(),
        showToast,
        updateSessionMessages: vi.fn(),
      });
      return {
        queue,
        streaming,
        setStreaming,
        send,
        stopActiveSend,
        queueRecovery,
        pauseResumedQueue,
        setSession,
        setConnected,
      };
    },
    { wrapper: StrictMode },
  );
  const finish = async (
    type: "run.completed" | "run.canceled" | "run.failed" = "run.completed",
    error: ZoraError = { code: "run_failed", message: "provider failed" },
  ) => {
    await act(async () => {
      const base = { runId: `run-${run}`, timestamp: new Date().toISOString() };
      const event: StreamEvent =
        type === "run.failed"
          ? {
              ...base,
              type,
              error,
            }
          : { ...base, type };
      for (const listener of listeners) listener(event);
    });
  };
  return {
    ...result,
    ws,
    finish,
    showToast,
    clearInput,
    clearAttachments,
    switchToBuiltin,
  };
}

const draft = (text: string) => ({
  text,
  contentBlocks: [{ type: "text" as const, text }],
  attachments: [],
  mentions: [],
});
beforeEach(() => saveMessage.mockReset().mockResolvedValue(undefined));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("queued sending", () => {
  it("keeps a busy session prompt available for retry without saving it twice", async () => {
    const { result, ws, finish, showToast } = setup();
    vi.mocked(ws.startRun).mockImplementationOnce((_payload, ack) =>
      ack?.({
        type: "command.ack",
        action: "agent.run",
        payload: { code: "session_busy" },
      }),
    );
    act(() => {
      result.current.queue.enqueue(draft("keep it"));
      result.current.setStreaming(false);
    });
    await waitFor(() =>
      expect(showToast).toHaveBeenCalledWith(
        "此会话已有生成任务，请在完成后重试。",
        "error",
      ),
    );
    act(() => result.current.queueRecovery.retry());
    await waitFor(() => expect(ws.startRun).toHaveBeenCalledTimes(2));
    await finish();
    expect(saveMessage).toHaveBeenCalledTimes(1);
  });

  it("samples canvas bounds when the queued message is sent", async () => {
    const first = { x: 10, y: 20, width: 800, height: 600 };
    const second = { ...first, x: 500 };
    const getCanvasVisibleBounds = vi.fn(() => first);
    const { result, ws, finish } = setup(undefined, getCanvasVisibleBounds);
    act(() => {
      result.current.queue.enqueue(draft("one"));
      result.current.queue.enqueue(draft("two"));
      result.current.setStreaming(false);
    });
    await waitFor(() => expect(ws.startRun).toHaveBeenCalledOnce());
    expect(ws.startRun).toHaveBeenCalledWith(
      expect.objectContaining({
        canvasVisibleBounds: first,
      }),
      expect.any(Function),
    );
    expect(getCanvasVisibleBounds).toHaveBeenCalledOnce();
    getCanvasVisibleBounds.mockReturnValue(second);
    await finish();
    await waitFor(() => expect(ws.startRun).toHaveBeenCalledTimes(2));
    expect(ws.startRun).toHaveBeenLastCalledWith(
      expect.objectContaining({ prompt: "two", canvasVisibleBounds: second }),
      expect.any(Function),
    );
    expect(getCanvasVisibleBounds).toHaveBeenCalledTimes(2);
    await finish();
  });

  it.each([undefined, () => undefined])(
    "omits bounds for an unavailable canvas getter %s",
    async (getter) => {
      const { result, ws, finish } = setup(undefined, getter);
      act(() => {
        result.current.queue.enqueue(draft("one"));
        result.current.setStreaming(false);
      });
      await waitFor(() => expect(ws.startRun).toHaveBeenCalledOnce());
      expect(vi.mocked(ws.startRun).mock.lastCall?.[0]).not.toHaveProperty(
        "canvasVisibleBounds",
      );
      await finish();
    },
  );
  it("stops only the active message and waits for cancellation before sending the next", async () => {
    const { result, ws, finish } = setup();
    act(() => {
      result.current.queue.enqueue(draft("one"));
      result.current.queue.enqueue(draft("two"));
      result.current.setStreaming(false);
    });
    await waitFor(() => expect(ws.startRun).toHaveBeenCalledTimes(1));
    act(() => {
      result.current.stopActiveSend();
    });
    expect(ws.cancelRun).toHaveBeenCalledExactlyOnceWith(
      "run-1",
      expect.any(Function),
    );
    expect(ws.startRun).toHaveBeenCalledTimes(1);
    await finish("run.canceled");
    await waitFor(() => expect(ws.startRun).toHaveBeenCalledTimes(2));
    expect(ws.startRun).toHaveBeenLastCalledWith(
      expect.objectContaining({ prompt: "two" }),
      expect.any(Function),
    );
    expect(result.current.queueRecovery.paused).toBe(false);
    await finish();
  });

  it("continues the queue when the canceled prompt save fails", async () => {
    let rejectSave: (error: Error) => void = () => {};
    saveMessage.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectSave = reject;
        }),
    );
    const { result, ws, finish, showToast } = setup();
    act(() => {
      result.current.queue.enqueue(draft("stopped"));
      result.current.queue.enqueue(draft("next"));
      result.current.setStreaming(false);
    });
    await waitFor(() => expect(saveMessage).toHaveBeenCalledOnce());
    await act(async () => {
      result.current.stopActiveSend();
      rejectSave(new Error("offline"));
    });
    await waitFor(() =>
      expect(ws.startRun).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ prompt: "next" }),
        expect.any(Function),
      ),
    );
    expect(result.current.queueRecovery.paused).toBe(false);
    expect(showToast).not.toHaveBeenCalled();
    await finish();
  });

  it("runs FIFO once per completion and preserves a newly typed draft", async () => {
    const { result, ws, finish, clearInput, clearAttachments } = setup();
    act(() => {
      result.current.queue.enqueue(draft("one"));
      result.current.queue.enqueue(draft("two"));
    });
    expect(ws.startRun).not.toHaveBeenCalled();
    act(() => result.current.setStreaming(false));
    await waitFor(() => expect(ws.startRun).toHaveBeenCalledTimes(1));
    expect(result.current.queue.queue[0]?.status).toBe("sending");
    expect(clearInput).not.toHaveBeenCalled();
    expect(clearAttachments).not.toHaveBeenCalled();
    await finish();
    await waitFor(() => expect(ws.startRun).toHaveBeenCalledTimes(2));
    expect(ws.startRun).toHaveBeenLastCalledWith(
      expect.objectContaining({ prompt: "two" }),
      expect.any(Function),
    );
    await finish();
    expect(result.current.queue.isEmpty).toBe(true);
    expect(result.current.streaming).toBe(false);
  });
  it("retains failed messages and pauses subsequent sends", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    saveMessage.mockRejectedValueOnce(new Error("offline"));
    const { result, ws } = setup();
    act(() => {
      result.current.queue.enqueue(draft("one"));
      result.current.queue.enqueue(draft("two"));
      result.current.setStreaming(false);
    });
    await waitFor(() =>
      expect(result.current.queue.queue[0]?.status).toBe("failed"),
    );
    expect(result.current.queue.length).toBe(2);
    expect(ws.startRun).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });
  it("retries the failed run once without saving the same user message twice", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { result, ws, finish } = setup();
    act(() => {
      result.current.queue.enqueue(draft("one"));
      result.current.queue.enqueue(draft("two"));
      result.current.setStreaming(false);
    });
    await waitFor(() => expect(ws.startRun).toHaveBeenCalledTimes(1));
    await finish("run.failed");
    expect(result.current.queueRecovery.paused).toBe(true);
    expect(result.current.queue.queue[0]?.status).toBe("failed");
    act(() => {
      result.current.queueRecovery.retry();
      result.current.queueRecovery.retry();
    });
    await waitFor(() => expect(ws.startRun).toHaveBeenCalledTimes(2));
    expect(saveMessage).toHaveBeenCalledTimes(1);
    await finish();
    await waitFor(() => expect(ws.startRun).toHaveBeenCalledTimes(3));
    expect(saveMessage).toHaveBeenCalledTimes(2);
  });

  it.each(["skip", "clear"] as const)(
    "%s resolves a paused queue",
    async (action) => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      saveMessage.mockRejectedValueOnce(new Error("offline"));
      const { result, ws } = setup();
      act(() => {
        result.current.queue.enqueue(draft("one"));
        result.current.queue.enqueue(draft("two"));
        result.current.setStreaming(false);
      });
      await waitFor(() =>
        expect(result.current.queueRecovery.paused).toBe(true),
      );
      act(() => result.current.queueRecovery[action]());
      expect(result.current.queueRecovery.paused).toBe(false);
      if (action === "skip") {
        await waitFor(() => expect(ws.startRun).toHaveBeenCalledTimes(1));
        expect(ws.startRun).toHaveBeenCalledWith(
          expect.objectContaining({ prompt: "two" }),
          expect.any(Function),
        );
      } else {
        expect(result.current.queue.isEmpty).toBe(true);
        expect(ws.startRun).not.toHaveBeenCalled();
      }
    },
  );

  it("pauses queued followups when the original direct message fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { result, ws, finish } = setup();
    act(() => result.current.setStreaming(false));
    act(() => {
      void result.current.send("original");
    });
    await waitFor(() => expect(ws.startRun).toHaveBeenCalledTimes(1));
    act(() => result.current.queue.enqueue(draft("followup")));
    await finish("run.failed");
    expect(result.current.queueRecovery.paused).toBe(true);
    expect(ws.startRun).toHaveBeenCalledTimes(1);
    act(() => result.current.queueRecovery.retry());
    await waitFor(() => expect(ws.startRun).toHaveBeenCalledTimes(2));
    expect(ws.startRun).toHaveBeenLastCalledWith(
      expect.objectContaining({ prompt: "original" }),
      expect.any(Function),
    );
    await finish();
    await waitFor(() => expect(ws.startRun).toHaveBeenCalledTimes(3));
  });
  it("discards a pending save on session change and keeps the new session usable", async () => {
    let resolveSave = () => {};
    saveMessage.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveSave = resolve;
        }),
    );
    const { result, ws } = setup();
    act(() => {
      result.current.queue.enqueue(draft("old"));
      result.current.setStreaming(false);
    });
    await waitFor(() => expect(saveMessage).toHaveBeenCalledTimes(1));
    act(() => {
      result.current.setSession("other");
      result.current.setStreaming(false);
    });
    await act(async () => resolveSave());
    expect(ws.startRun).not.toHaveBeenCalled();
    act(() => {
      void result.current.send("new");
    });
    await waitFor(() =>
      expect(ws.startRun).toHaveBeenCalledWith(
        expect.objectContaining({ sessionId: "other", prompt: "new" }),
        expect.any(Function),
      ),
    );
  });

  it("does not resend an accepted message across disconnection and replay", async () => {
    const { result, ws, finish } = setup();
    act(() => {
      result.current.queue.enqueue(draft("one"));
      result.current.queue.enqueue(draft("two"));
      result.current.setStreaming(false);
    });
    await waitFor(() => expect(ws.startRun).toHaveBeenCalledTimes(1));
    act(() => result.current.setConnected(false));
    await finish();
    expect(ws.startRun).toHaveBeenCalledTimes(1);
    act(() => result.current.setConnected(true));
    await waitFor(() => expect(ws.startRun).toHaveBeenCalledTimes(2));
    await finish();
    await finish();
    expect(ws.startRun).toHaveBeenCalledTimes(2);
    expect(result.current.queue.isEmpty).toBe(true);
  });
  it("disposes an already-persisted retry when changing session", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { result, ws, finish } = setup();
    act(() => {
      result.current.queue.enqueue(draft("one"));
      result.current.setStreaming(false);
    });
    await waitFor(() => expect(ws.startRun).toHaveBeenCalledTimes(1));
    await finish("run.failed");
    act(() => result.current.queueRecovery.retry());
    await waitFor(() => expect(ws.startRun).toHaveBeenCalledTimes(2));
    await act(async () => {
      result.current.setSession("other");
      result.current.setStreaming(false);
    });
    expect(result.current.queueRecovery.paused).toBe(false);
    expect(saveMessage).toHaveBeenCalledTimes(1);
  });
  it("pauses and retries a failed resumed run using its persisted draft", async () => {
    const { result, ws } = setup();
    act(() => {
      result.current.queue.enqueue(draft("followup"));
      result.current.pauseResumedQueue(draft("resumed prompt"));
      result.current.setStreaming(false);
    });
    expect(result.current.queueRecovery.paused).toBe(true);
    expect(ws.startRun).not.toHaveBeenCalled();
    act(() => result.current.queueRecovery.retry());
    await waitFor(() =>
      expect(ws.startRun).toHaveBeenCalledWith(
        expect.objectContaining({ prompt: "resumed prompt" }),
        expect.any(Function),
      ),
    );
    expect(saveMessage).not.toHaveBeenCalled();
  });
});

it("keeps the composer and attachments intact when saving the workflow fails before a send", async () => {
  const beforeSend = vi.fn().mockRejectedValue(new Error("画布保存失败"));
  const test = setup(beforeSend);
  await act(async () => test.result.current.setStreaming(false));
  await act(async () => test.result.current.send("keep my prompt"));
  expect(beforeSend).toHaveBeenCalledOnce();
  expect(saveMessage).not.toHaveBeenCalled();
  expect(test.clearInput).not.toHaveBeenCalled();
  expect(test.clearAttachments).not.toHaveBeenCalled();
  expect(test.ws.startRun).not.toHaveBeenCalled();
});

it.each(["agent_runner_rate_limited", "agent_runner_overloaded"] as const)(
  "resends attachments and references once after %s",
  async (code) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { result, ws, finish, switchToBuiltin } = setup(
      undefined,
      undefined,
      "builtin-model",
    );
    const attachments = [
      {
        assetId: "poster",
        source: "upload" as const,
        url: "http://127.0.0.1/poster.png",
        mimeType: "image/png",
      },
    ];
    const mention = {
      mentionType: "skill" as const,
      id: "skill-1",
      label: "Poster",
      slug: "poster",
    };
    const mentions = [mention];
    act(() => {
      result.current.setStreaming(false);
      result.current.queue.enqueue({
        ...draft("Continue poster"),
        attachments,
        mentions,
        contentBlocks: [
          { type: "text", text: "Continue poster" },
          { type: "mention", ...mention },
        ],
      });
    });
    await waitFor(() => expect(ws.startRun).toHaveBeenCalledTimes(1));
    await finish("run.failed", {
      code,
      message: "请稍后重试。今日 23:00 重置。",
    });
    expect(result.current.queueRecovery.codexFailure).toBe(
      "请稍后重试。今日 23:00 重置。",
    );
    act(() => {
      result.current.queueRecovery.continueWithBuiltin?.();
      result.current.queueRecovery.continueWithBuiltin?.();
    });
    await waitFor(() => expect(ws.startRun).toHaveBeenCalledTimes(2));
    expect(switchToBuiltin).toHaveBeenCalledOnce();
    expect(ws.startRun).toHaveBeenLastCalledWith(
      expect.objectContaining({
        agentEngine: "builtin",
        model: "builtin-model",
        prompt: "Continue poster",
        attachments,
        mentions,
      }),
      expect.any(Function),
    );
    expect(saveMessage).toHaveBeenCalledTimes(1);
    await finish();
  },
);

it("retries a rate-limited prompt with a selected alternate account only once", async () => {
  const { result, ws, finish } = setup(undefined, undefined, "builtin-model", {
    id: "acc_b",
    label: "备用",
  });
  act(() => {
    result.current.setStreaming(false);
    result.current.queue.enqueue(draft("retry on another account"));
  });
  await waitFor(() => expect(ws.startRun).toHaveBeenCalledTimes(1));
  expect(vi.mocked(ws.startRun).mock.calls[0]?.[0]).not.toHaveProperty(
    "agentAccountId",
  );
  await finish("run.failed", {
    code: "agent_runner_rate_limited",
    message: "额度不足",
  });
  act(() => {
    result.current.queueRecovery.continueWithAccount?.();
    result.current.queueRecovery.continueWithAccount?.();
  });
  await waitFor(() => expect(ws.startRun).toHaveBeenCalledTimes(2));
  expect(ws.startRun).toHaveBeenLastCalledWith(
    expect.objectContaining({
      agentEngine: "codex",
      agentAccountId: "acc_b",
      prompt: "retry on another account",
    }),
    expect.any(Function),
  );
  expect(saveMessage).toHaveBeenCalledTimes(1);
  await finish();
});

it("prefers the server recommended fallback account", async () => {
  const { result, ws, finish } = setup(
    undefined,
    undefined,
    "builtin-model",
    { id: "acc_b", label: "B" },
    (id) => (id === "acc_c" ? { id, label: "C" } : undefined),
  );
  act(() => {
    result.current.setStreaming(false);
    result.current.queue.enqueue(draft("retry"));
  });
  await waitFor(() => expect(ws.startRun).toHaveBeenCalledTimes(1));
  await finish("run.failed", {
    code: "agent_runner_rate_limited",
    message: "额度不足",
    details: { fallbackAccountId: "acc_c", fallbackAccountLabel: "C" },
  });
  expect(result.current.queueRecovery.alternateAccountLabel).toBe("C");
  act(() => result.current.queueRecovery.continueWithAccount?.());
  await waitFor(() => expect(ws.startRun).toHaveBeenCalledTimes(2));
  expect(ws.startRun).toHaveBeenLastCalledWith(
    expect.objectContaining({ agentAccountId: "acc_c" }),
    expect.any(Function),
  );
  await finish();
});
