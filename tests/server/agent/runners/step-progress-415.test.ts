import { expect, it } from "vitest";
import { createAcpEventMapper } from "../../../../apps/server/src/agent/runners/acp/event-mapper.js";
import { createCodexEventMapper } from "../../../../apps/server/src/agent/runners/codex/event-mapper.js";
import { CodexRateLimits } from "../../../../apps/server/src/agent/runners/codex/rate-limits.js";
import { adaptDeepAgentStream } from "../../../../apps/server/src/agent/stream-adapter.js";
import { createAssistantBlockAccumulator } from "../../../../apps/server/src/ws/stream-accumulator.js";

it("replaces Codex and ACP plan snapshots and persists them", () => {
  const codex = createCodexEventMapper("run", new CodexRateLimits());
  const acp = createAcpEventMapper("run", "agent", "message");
  const accumulator = createAssistantBlockAccumulator();
  const first = codex("turn/plan/updated", {
    plan: [{ step: "one", status: "inProgress" }],
  });
  const second = acp({
    sessionUpdate: "plan",
    entries: [
      { content: "one", status: "completed", priority: "high" },
      { content: "two", status: "pending", priority: "low" },
    ],
  });
  expect(first).toBeDefined();
  expect(second).toBeDefined();
  if (first && second) {
    accumulator.applyEvent(first);
    accumulator.applyEvent(second);
  }
  accumulator.finalize(undefined, Date.now());
  expect(accumulator.assistantBlocks).toMatchObject([
    {
      type: "tool",
      toolName: "step_progress",
      output: {
        steps: [
          { content: "one", status: "completed" },
          { content: "two", status: "pending" },
        ],
      },
    },
  ]);
});

it("maps every Codex collaboration action and sanitizes details", () => {
  const map = createCodexEventMapper("run", new CodexRateLimits());
  for (const tool of [
    "spawnAgent",
    "sendInput",
    "resumeAgent",
    "wait",
    "closeAgent",
    "sendMessage",
    "followupTask",
    "interruptAgent",
    "listAgents",
  ]) {
    const item = {
      id: tool,
      type: "collabAgentToolCall",
      tool,
      status: "inProgress",
      prompt: "password=secret do work",
      receiverThreadIds: ["agent"],
      agentsStates: { agent: { status: "running", message: "Bearer secret" } },
      privateKey: "never",
    };
    expect(map("item/started", { item })).toMatchObject({
      type: "tool.started",
      toolName: "collab_agent",
      input: { action: tool },
    });
    const done = map("item/completed", {
      item: { ...item, status: "interrupted" },
    });
    expect(done).toMatchObject({
      type: "tool.completed",
      output: { status: "interrupted" },
    });
    expect(JSON.stringify(done)).not.toMatch(
      /password=secret|Bearer secret|privateKey|never/,
    );
  }
});

it("normalizes built-in write_todos snapshots", async () => {
  async function* stream() {
    yield {
      event: "on_tool_start",
      name: "write_todos",
      run_id: "one",
      data: { input: { todos: [{ content: "A", status: "in_progress" }] } },
    };
    yield {
      event: "on_tool_end",
      name: "write_todos",
      run_id: "one",
      data: { output: "ok" },
    };
  }
  const events = [];
  for await (const event of adaptDeepAgentStream({
    runId: "run",
    conversationId: "conversation",
    sessionId: "session",
    stream: stream(),
  }))
    events.push(event);
  expect(
    events.filter((event) => event.type === "tool.completed"),
  ).toMatchObject([
    {
      toolCallId: "turn-plan",
      output: { steps: [{ content: "A", status: "in_progress" }] },
    },
  ]);
});

it("settles an unfinished collaboration call on cancellation and survives serialization", () => {
  const map = createCodexEventMapper("run", new CodexRateLimits());
  const acc = createAssistantBlockAccumulator();
  const started = map("item/started", {
    item: {
      id: "child",
      type: "collabAgentToolCall",
      tool: "wait",
      status: "inProgress",
      receiverThreadIds: ["agent"],
    },
  });
  expect(started).toBeDefined();
  if (started) acc.applyEvent(started);
  acc.finalize(
    { type: "run.canceled", runId: "run", timestamp: new Date().toISOString() },
    Date.now(),
  );
  expect(JSON.parse(JSON.stringify(acc.assistantBlocks))[0]).toMatchObject({
    type: "tool",
    status: "completed",
    outputSummary: "已停止生成。",
  });
});

it.each([
  { input: { todos: [{ content: "one", status: "pending" }] } },
  {
    input: {
      tool_call: { args: { todos: [{ content: "one", status: "pending" }] } },
    },
  },
  { input: JSON.stringify({ todos: [{ content: "one", status: "pending" }] }) },
  { output: { update: { todos: [{ content: "one", status: "pending" }] } } },
])("reads supported todo envelopes", async ({ input, output }) => {
  async function* stream() {
    yield {
      event: "on_tool_start",
      name: "write_todos",
      run_id: "same",
      data: { input },
    };
    yield {
      event: "on_tool_end",
      name: "write_todos",
      run_id: "same",
      data: { output },
    };
  }
  const events = [];
  for await (const event of adaptDeepAgentStream({
    runId: "run",
    conversationId: "conversation",
    sessionId: "session",
    stream: stream(),
  }))
    events.push(event);
  expect(
    events.filter((event) => event.type === "tool.completed"),
  ).toMatchObject([
    { output: { steps: [{ content: "one", status: "pending" }] } },
  ]);
});

it("redacts plan entries and explanations", () => {
  const map = createCodexEventMapper("run", new CodexRateLimits());
  const result = map("turn/plan/updated", {
    explanation: "--password secret /Users/test/private",
    plan: [{ step: "--token secret /tmp/file", status: "pending" }],
  });
  expect(JSON.stringify(result)).not.toMatch(
    /secret|\/Users\/test|\/tmp\/file/,
  );
  expect(result).toMatchObject({
    input: { explanation: expect.stringContaining("已隐藏") },
  });
});

it("deduplicates start and end using a tool call id when run id is absent", async () => {
  async function* stream() {
    yield {
      event: "on_tool_start",
      name: "write_todos",
      data: {
        input: {
          tool_call: {
            id: "call-one",
            args: { todos: [{ content: "a", status: "pending" }] },
          },
        },
      },
    };
    yield {
      event: "on_tool_end",
      name: "write_todos",
      data: {
        output: {
          tool_call_id: "call-one",
          update: { todos: [{ content: "a", status: "completed" }] },
        },
      },
    };
  }
  const events = [];
  for await (const event of adaptDeepAgentStream({
    runId: "run",
    conversationId: "conversation",
    sessionId: "session",
    stream: stream(),
  }))
    events.push(event);
  expect(
    events.filter((event) => event.type === "tool.completed"),
  ).toHaveLength(1);
});
