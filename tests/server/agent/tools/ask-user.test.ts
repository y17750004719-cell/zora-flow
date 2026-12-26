import { expect, it, vi } from "vitest";
import { PendingQuestionRegistry } from "../../../../apps/server/src/agent/pending-question-registry.js";
import { createAskUserTool } from "../../../../apps/server/src/agent/tools/ask-user.js";

it("suspends the tool until the bound user answers", async () => {
  const registry = new PendingQuestionRegistry();
  const controller = new AbortController();
  const tool = createAskUserTool(registry);
  const pending = tool.invoke(
    { questions: [{ id: "q", question: "Which?", options: [{ label: "A" }] }] },
    {
      signal: controller.signal,
      configurable: {
        user_id: "user",
        session_id: "session",
        canvas_id: "canvas",
        run_id: "run",
      },
    },
  );
  await new Promise((resolve) => setTimeout(resolve, 10));
  const request = registry.listPendingForSession("user", "session")[0];
  expect(request).toBeDefined();
  expect(
    registry.resolveAnswer({
      userId: "user",
      sessionId: "session",
      runId: "run",
      questionId: request?.questionId ?? "",
      action: "submit",
      answers: [{ questionId: "q", selectedLabels: ["A"] }],
    }),
  ).toBe("ok");
  expect(await pending).toMatchObject({ status: "answered" });
  registry.dispose();
});

it("emits a recoverable request with the same tool call identity as the stream", async () => {
  const { adaptDeepAgentStream } = await import(
    "../../../../apps/server/src/agent/stream-adapter.js"
  );
  const registry = new PendingQuestionRegistry();
  const controller = new AbortController();
  const stream = createAskUserTool(registry).streamEvents(
    { questions: [{ id: "q", question: "Which?" }] },
    {
      version: "v2",
      signal: controller.signal,
      configurable: {
        user_id: "user",
        session_id: "session",
        canvas_id: "canvas",
        run_id: "run",
      },
    },
  );
  const events: import("@zora/shared").StreamEvent[] = [];
  const collect = (async () => {
    for await (const event of adaptDeepAgentStream({
      stream,
      runId: "run",
      sessionId: "session",
      conversationId: "conversation",
    }))
      events.push(event);
  })();
  await vi.waitFor(() =>
    expect(registry.listPendingForSession("user", "session")).toHaveLength(1),
  );
  const request = registry.listPendingForSession("user", "session")[0];
  expect(
    registry.resolveAnswer({
      userId: "user",
      sessionId: "session",
      runId: "run",
      questionId: request?.questionId ?? "",
      action: "cancel",
    }),
  ).toBe("ok");
  await collect;
  const started = events.find((event) => event.type === "tool.started");
  const asked = events.find(
    (event) => event.type === "user_question.requested",
  );
  expect(
    asked?.type === "user_question.requested" &&
      started?.type === "tool.started" &&
      asked.request.toolCallId,
  ).toBe(started?.type === "tool.started" && started.toolCallId);
  expect(events.map((event) => event.type)).toContain("user_question.resolved");
  registry.dispose();
});
