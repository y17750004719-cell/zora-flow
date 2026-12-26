import { describe, expect, it, vi } from "vitest";
import { PendingQuestionRegistry } from "../../../apps/server/src/agent/pending-question-registry.js";

const questions = [
  {
    id: "q",
    question: "Which?",
    multiSelect: false,
    allowOther: true,
    required: true,
    options: [{ label: "A" }],
  },
];
const base = {
  userId: "user",
  canvasId: "canvas",
  sessionId: "session",
  runId: "run",
  toolCallId: "tool",
  source: "builtin" as const,
  questions,
};
const answer = { questionId: "q", selectedLabels: ["A"] };
describe("pending questions", () => {
  it("authorizes all identifiers, validates answers and deduplicates", async () => {
    const registry = new PendingQuestionRegistry();
    const { request, result } = registry.ask({
      ...base,
      signal: new AbortController().signal,
    });
    const submit = {
      ...base,
      questionId: request.questionId,
      action: "submit" as const,
      answers: [answer],
    };
    for (const field of ["userId", "sessionId", "runId"] as const)
      expect(registry.resolveAnswer({ ...submit, [field]: "other" })).toBe(
        "forbidden",
      );
    expect(registry.resolveAnswer({ ...submit, answers: [] })).toBe("invalid");
    expect(
      registry.resolveAnswer({
        ...submit,
        answers: [{ ...answer, selectedLabels: ["unknown"] }],
      }),
    ).toBe("invalid");
    expect(registry.listPendingForSession("user", "session")).toEqual([
      request,
    ]);
    expect(registry.resolveAnswer(submit)).toBe("ok");
    expect((await result).status).toBe("answered");
    expect(registry.resolveAnswer(submit)).toBe("already_resolved");
    expect(registry.resolveAnswer({ ...submit, userId: "other" })).toBe(
      "forbidden",
    );
  });
  it("cleans up abort, timeout, disposal and rejects concurrent questions", async () => {
    vi.useFakeTimers();
    try {
      const registry = new PendingQuestionRegistry();
      const controller = new AbortController();
      const first = registry.ask({ ...base, signal: controller.signal });
      expect(() =>
        registry.ask({ ...base, signal: controller.signal }),
      ).toThrow();
      controller.abort();
      expect((await first.result).status).toBe("canceled");
      const second = registry.ask({
        ...base,
        signal: new AbortController().signal,
        timeoutMs: 100,
      });
      await vi.advanceTimersByTimeAsync(100);
      expect((await second.result).status).toBe("timeout");
      const third = registry.ask({
        ...base,
        signal: new AbortController().signal,
      });
      registry.dispose();
      expect((await third.result).status).toBe("canceled");
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
