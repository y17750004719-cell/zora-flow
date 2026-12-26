import { usePendingQuestion } from "@/hooks/use-pending-question";
import type { WebSocketHandle } from "@/hooks/use-websocket";
import {
  listPendingQuestionsHttp,
  listSessionPendingQuestionsHttp,
  submitQuestionAnswerHttp,
} from "@/lib/server-api";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { UserQuestionRequest } from "@zora/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/server-api", () => ({
  listPendingQuestionsHttp: vi.fn(),
  listSessionPendingQuestionsHttp: vi.fn().mockResolvedValue([]),
  submitQuestionAnswerHttp: vi.fn(),
}));
const request: UserQuestionRequest = {
  questionId: "q",
  runId: "run",
  sessionId: "session",
  toolCallId: "tool",
  source: "builtin",
  createdAt: "2026-01-01T00:00:00.000Z",
  expiresAt: "2026-01-01T00:10:00.000Z",
  questions: [
    {
      id: "one",
      question: "选择",
      multiSelect: false,
      allowOther: true,
      options: [{ label: "甲" }],
    },
  ],
};
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  vi.useRealTimers();
});
beforeEach(() => {
  vi.mocked(listSessionPendingQuestionsHttp).mockResolvedValue([]);
});
describe("pending questions", () => {
  it("restores the session snapshot without waiting for a websocket resume and ignores stale snapshots", async () => {
    let resolve!: (value: UserQuestionRequest[]) => void;
    vi.mocked(listSessionPendingQuestionsHttp).mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const ws = { connected: false } as WebSocketHandle;
    const { result } = renderHook(() =>
      usePendingQuestion("session", "token", ws),
    );
    await act(async () => {
      resolve([request]);
    });
    expect(result.current.question).toEqual(request);
    let stale!: (value: UserQuestionRequest[]) => void;
    vi.mocked(listSessionPendingQuestionsHttp).mockReturnValueOnce(
      new Promise((done) => {
        stale = done;
      }),
    );
    const second = renderHook(() => usePendingQuestion("session", "token", ws));
    act(() => second.result.current.sync([request], undefined, "session"));
    act(() =>
      second.result.current.handleEvent({
        type: "user_question.resolved",
        runId: "run",
        timestamp: request.createdAt,
        resolution: {
          questionId: "q",
          status: "canceled",
          answers: [],
          summary: "已取消",
          resolvedAt: request.createdAt,
        },
      }),
    );
    await act(async () => {
      stale([request]);
    });
    expect(second.result.current.question).toBeNull();
  });
  it("receives WS events, submits with ACK and isolates sessions", async () => {
    const ws = {
      connected: true,
      answerQuestion: vi.fn((_payload, ack) => {
        ack({
          type: "command.ack",
          action: "chat.question_answer",
          payload: { status: "accepted" },
        });
        return true;
      }),
    } as unknown as WebSocketHandle;
    const { result, rerender } = renderHook(
      ({ session }) => usePendingQuestion(session, "token", ws),
      { initialProps: { session: "session" } },
    );
    act(() =>
      result.current.handleEvent({
        type: "user_question.requested",
        runId: "run",
        timestamp: request.createdAt,
        request,
      }),
    );
    expect(result.current.question).toEqual(request);
    await act(() =>
      result.current.answer("submit", [
        { questionId: "one", selectedLabels: ["甲"] },
      ]),
    );
    expect(ws.answerQuestion).toHaveBeenCalledOnce();
    expect(result.current.question).toBeNull();
    act(() => result.current.sync([request], undefined, "session"));
    expect(result.current.question).toEqual(request);
    rerender({ session: "other" });
    expect(result.current.question).toBeNull();
  });
  it("recovers with HTTP and falls back after a disconnected submit", async () => {
    vi.mocked(listPendingQuestionsHttp).mockResolvedValue([request]);
    vi.mocked(submitQuestionAnswerHttp).mockResolvedValue({
      status: "accepted",
    });
    const ws = {
      connected: false,
      onEvent: () => () => {},
    } as unknown as WebSocketHandle;
    const { result } = renderHook(() =>
      usePendingQuestion("session", "token", ws),
    );
    act(() => result.current.sync(undefined, "run", "session"));
    await waitFor(() => expect(result.current.question).toEqual(request));
    await act(() => result.current.answer("cancel"));
    expect(submitQuestionAnswerHttp).toHaveBeenCalledWith(
      "token",
      expect.objectContaining({ questionId: "q", action: "cancel" }),
    );
    expect(result.current.question).toBeNull();
  });
  it("falls back after a missing WS acknowledgement", async () => {
    vi.useFakeTimers();
    vi.mocked(submitQuestionAnswerHttp).mockResolvedValue({
      status: "accepted",
    });
    const ws = {
      connected: true,
      answerQuestion: vi.fn(() => true),
    } as unknown as WebSocketHandle;
    const { result } = renderHook(() =>
      usePendingQuestion("session", "token", ws),
    );
    act(() => result.current.sync([request], undefined, "session"));
    let submitted: Promise<void>;
    act(() => {
      submitted = result.current.answer("cancel");
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
      await submitted;
    });
    expect(submitQuestionAnswerHttp).toHaveBeenCalledOnce();
    expect(result.current.question).toBeNull();
  });
  it("retries a network failure and stops retrying after a session switch", async () => {
    vi.useFakeTimers();
    vi.mocked(submitQuestionAnswerHttp)
      .mockRejectedValueOnce(new TypeError("network offline"))
      .mockResolvedValueOnce({ status: "accepted" });
    const ws = { connected: false } as WebSocketHandle;
    const { result, rerender } = renderHook(
      ({ session }) => usePendingQuestion(session, "token", ws),
      { initialProps: { session: "session" } },
    );
    act(() => result.current.sync([request], undefined, "session"));
    let promise!: Promise<void>;
    act(() => {
      promise = result.current.answer("cancel");
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
      await promise;
    });
    expect(submitQuestionAnswerHttp).toHaveBeenCalledTimes(2);
    expect(result.current.question).toBeNull();

    vi.mocked(submitQuestionAnswerHttp).mockRejectedValue(
      new TypeError("offline"),
    );
    act(() => result.current.sync([request], undefined, "session"));
    let rejected!: Promise<string>;
    act(() => {
      rejected = result.current.answer("cancel").then(
        () => "unexpected success",
        (error: Error) => error.message,
      );
    });
    await act(async () => {
      await Promise.resolve();
    });
    rerender({ session: "other" });
    expect(await rejected).toBe("提问已关闭");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
    });
    expect(submitQuestionAnswerHttp).toHaveBeenCalledTimes(3);
  });
  it("does not restore a question from an older HTTP response after resolution", async () => {
    let resolve!: (value: UserQuestionRequest[]) => void;
    vi.mocked(listPendingQuestionsHttp).mockReturnValue(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const ws = { connected: true } as WebSocketHandle;
    const { result } = renderHook(() =>
      usePendingQuestion("session", "token", ws),
    );
    act(() => result.current.sync([request], "run", "session"));
    act(() =>
      result.current.handleEvent({
        type: "user_question.resolved",
        runId: "run",
        timestamp: request.createdAt,
        resolution: {
          questionId: "q",
          status: "canceled",
          answers: [],
          summary: "已取消",
          resolvedAt: request.createdAt,
        },
      }),
    );
    await act(async () => {
      resolve([request]);
    });
    expect(result.current.question).toBeNull();
  });
});
