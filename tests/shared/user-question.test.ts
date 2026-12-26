import {
  askUserToolInputSchema,
  formatUserQuestionSummary,
  streamEventSchema,
  userQuestionAnswerItemSchema,
  wsCommandSchema,
} from "@zora/shared";
import { expect, it } from "vitest";

it("enforces question, option and answer bounds and parses wire commands", () => {
  const q = { id: "q", question: "Choose", options: [{ label: "A" }] };
  const parsed = askUserToolInputSchema.parse({ questions: [q] });
  expect(
    askUserToolInputSchema.safeParse({ questions: Array(7).fill(q) }).success,
  ).toBe(false);
  expect(
    askUserToolInputSchema.safeParse({
      questions: [{ ...q, options: Array(10).fill({ label: "A" }) }],
    }).success,
  ).toBe(false);
  expect(
    userQuestionAnswerItemSchema.safeParse({
      questionId: "q",
      otherText: "a".repeat(2001),
    }).success,
  ).toBe(false);
  expect(
    formatUserQuestionSummary(parsed.questions, [
      { questionId: "q", selectedLabels: ["A"] },
    ]),
  ).toBe("Choose: A");
  expect(
    wsCommandSchema.safeParse({
      type: "command",
      action: "chat.question_answer",
      payload: {
        runId: "run",
        sessionId: "session",
        questionId: "id",
        action: "submit",
      },
    }).success,
  ).toBe(true);
  expect(
    streamEventSchema.safeParse({
      type: "user_question.resolved",
      runId: "run",
      timestamp: "2026-01-01T00:00:00Z",
      resolution: {
        questionId: "id",
        status: "canceled",
        resolvedAt: "2026-01-01T00:00:00Z",
        summary: "Canceled",
      },
    }).success,
  ).toBe(true);
});
