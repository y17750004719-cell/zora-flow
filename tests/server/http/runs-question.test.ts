import Fastify from "fastify";
import { expect, it } from "vitest";
import { PendingQuestionRegistry } from "../../../apps/server/src/agent/pending-question-registry.js";
import { ThreadServiceError } from "../../../apps/server/src/features/chat/thread-service.js";
import { registerRunRoutes } from "../../../apps/server/src/http/runs.js";

it("authenticates HTTP pending and answer requests", async () => {
  const app = Fastify();
  const pendingQuestions = new PendingQuestionRegistry();
  const auth = {
    authenticate: async (request: { headers: { authorization?: string } }) =>
      request.headers.authorization === "Bearer owner"
        ? { id: "owner", accessToken: "owner" }
        : null,
  };
  await registerRunRoutes(app, {} as never, {
    auth: auth as never,
    pendingQuestions,
    threadService: {
      resolveOwnedSessionThread: async (_user: unknown, sessionId: string) => {
        if (sessionId !== "session")
          throw new ThreadServiceError("not found", 404);
        return { canvasId: "canvas" };
      },
    } as never,
  });
  const { request, result } = pendingQuestions.ask({
    userId: "owner",
    canvasId: "canvas",
    runId: "run",
    sessionId: "session",
    toolCallId: "tool",
    source: "mcp",
    questions: [
      {
        id: "q",
        question: "Which?",
        multiSelect: false,
        allowOther: true,
        options: [],
      },
    ],
    signal: new AbortController().signal,
  });
  try {
    const sessionUrl = "/api/sessions/session/questions/pending";
    expect(
      (await app.inject({ method: "GET", url: sessionUrl })).statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: "GET",
          url: sessionUrl,
          headers: { authorization: "Bearer owner" },
        })
      ).json().pendingQuestions,
    ).toEqual([request]);
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/sessions/other/questions/pending",
          headers: { authorization: "Bearer owner" },
        })
      ).statusCode,
    ).toBe(404);
    const url = "/api/agent/runs/run/questions/pending";
    expect((await app.inject({ method: "GET", url })).statusCode).toBe(401);
    expect(
      (
        await app.inject({
          method: "GET",
          url,
          headers: { authorization: "Bearer owner" },
        })
      ).json().pendingQuestions,
    ).toEqual([request]);
    const response = await app.inject({
      method: "POST",
      url: `/api/agent/runs/run/questions/${request.questionId}/answer`,
      headers: { authorization: "Bearer owner" },
      payload: { sessionId: "session", action: "cancel" },
    });
    expect(response.json()).toEqual({ status: "accepted" });
    expect((await result).status).toBe("canceled");
  } finally {
    pendingQuestions.dispose();
    await app.close();
  }
});
