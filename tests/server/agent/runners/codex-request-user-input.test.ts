import { expect, it } from "vitest";
import {
  codexUserInputResponse,
  parseCodexUserInput,
} from "../../../../apps/server/src/agent/runners/codex/request-user-input.js";

it("maps native questions and refuses secrets", () => {
  const params = {
    questions: [
      {
        id: "q",
        header: "Choose",
        question: "Which?",
        isOther: true,
        isSecret: false,
        options: [{ label: "A", description: "First" }],
      },
    ],
  };
  expect(parseCodexUserInput(params)).toMatchObject([
    { id: "q", allowOther: true, options: [{ label: "A" }] },
  ]);
  expect(() =>
    parseCodexUserInput({
      questions: [{ ...params.questions[0], isSecret: true }],
    }),
  ).toThrow("Secret");
  expect(
    codexUserInputResponse({
      questionId: "id",
      status: "answered",
      answers: [{ questionId: "q", selectedLabels: ["A"], otherText: "Extra" }],
      summary: "ok",
      resolvedAt: "2026-01-01T00:00:00Z",
    }),
  ).toEqual({ answers: { q: { answers: ["A", "Extra"] } } });
});

it("bridges native Codex requests into events and returns the user answer", async () => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { vi } = await import("vitest");
  const { writeMockCodex } = await import("./mock-codex.js");
  const { createCodexRunner } = await import(
    "../../../../apps/server/src/agent/runners/codex/index.js"
  );
  const { PendingQuestionRegistry } = await import(
    "../../../../apps/server/src/agent/pending-question-registry.js"
  );
  const { ActiveProcessRegistry } = await import(
    "../../../../apps/server/src/agent/process-registry.js"
  );
  const root = await mkdtemp(join(tmpdir(), "codex-question-"));
  const binary = await writeMockCodex(
    root,
    `
    if (request.method === "initialize") reply({});
    if (request.method === "thread/start") reply({ thread: { id: "thread" } });
    if (request.method === "turn/start") { reply({ turn: { id: "turn" } }); send({ id: "ask", method: "item/tool/requestUserInput", params: { questions: [{ id: "q", header: "Pick", question: "Which?", isOther: true, isSecret: false, options: [{ label: "A", description: "First" }] }] } }); }
    if (request.id === "ask") { if (request.result?.answers?.q?.answers?.[0] !== "A") process.exit(19); notify("turn/completed", { turn: { status: "completed" } }); }
  `,
  );
  const pendingQuestions = new PendingQuestionRegistry();
  const runner = createCodexRunner(root);
  const controller = new AbortController();
  const events: import("@zora/shared").StreamEvent[] = [];
  try {
    const stream = runner.run({
      runId: "run",
      userId: "user",
      canvasId: "canvas",
      pendingQuestions,
      request: {
        sessionId: "session",
        conversationId: "conversation",
        prompt: "test",
      },
      config: {
        binaryPath: binary,
        enabled: true,
        permissionMode: "safe",
        defaultReasoningEffort: "default",
      },
      reasoningEffort: "default",
      signal: controller.signal,
      managedAccountHome: root,
      handoffSummary: "",
      attachments: [],
      processes: new ActiveProcessRegistry(),
      setSessionBinding: () => {},
    });
    let failure: unknown;
    const done = (async () => {
      for await (const event of stream) events.push(event);
    })().catch((error) => {
      failure = error;
    });
    await vi.waitFor(
      () => {
        if (failure) throw failure;
        expect(
          pendingQuestions.listPendingForSession("user", "session"),
        ).toHaveLength(1);
      },
      { timeout: 5000 },
    );
    const question = pendingQuestions.listPendingForSession(
      "user",
      "session",
    )[0];
    expect(
      pendingQuestions.resolveAnswer({
        userId: "user",
        sessionId: "session",
        runId: "run",
        questionId: question?.questionId ?? "",
        action: "submit",
        answers: [{ questionId: "q", selectedLabels: ["A"] }],
      }),
    ).toBe("ok");
    await done;
    if (failure) throw failure;
    expect(events.map((event) => event.type)).toEqual([
      "run.started",
      "tool.started",
      "user_question.requested",
      "user_question.resolved",
      "tool.completed",
      "run.completed",
    ]);
  } finally {
    controller.abort();
    pendingQuestions.dispose();
    runner.dispose();
    await rm(root, { recursive: true, force: true });
  }
});
