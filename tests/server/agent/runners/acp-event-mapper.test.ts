import { expect, it } from "vitest";
import { createAcpEventMapper } from "../../../../apps/server/src/agent/runners/acp/event-mapper.js";

it("emits sanitized mid-call web input and retains it at completion", () => {
  const map = createAcpEventMapper("run", "antigravity-acp", "message");
  expect(
    map({ sessionUpdate: "tool_call", toolCallId: "web", name: "search_web" }),
  ).toMatchObject({ type: "tool.started" });
  const update = map({
    sessionUpdate: "tool_call_update",
    toolCallId: "web",
    status: "in_progress",
    rawInput: { Query: "最新趋势", token: "secret" },
  });
  expect(update).toMatchObject({
    type: "tool.updated",
    toolCallId: "web",
    toolName: "web_search",
    input: { query: "最新趋势", source: "Antigravity" },
  });
  expect(JSON.stringify(update)).not.toContain("secret");
  expect(
    map({
      sessionUpdate: "tool_call_update",
      toolCallId: "web",
      status: "completed",
    }),
  ).toMatchObject({ type: "tool.completed", input: { query: "最新趋势" } });
  expect(
    map({
      sessionUpdate: "tool_call_update",
      toolCallId: "web",
      rawInput: { Query: "late" },
    }),
  ).toBeUndefined();
});

it("retains safe ACP web input across frames", () => {
  const map = createAcpEventMapper("run", "antigravity-acp", "message");
  expect(
    map({
      sessionUpdate: "tool_call",
      toolCallId: "web",
      name: "search_web",
      rawInput: { Query: "news", token: "secret" },
    }),
  ).toMatchObject({
    type: "tool.started",
    toolName: "web_search",
    input: { query: "news", source: "Antigravity" },
  });
  const done = map({
    sessionUpdate: "tool_call_update",
    toolCallId: "web",
    status: "completed",
    rawOutput: { results: [{ title: "Example", url: "https://example.com" }] },
  });
  expect(done).toMatchObject({
    type: "tool.completed",
    input: { query: "news" },
    output: { results: [{ title: "Example" }] },
  });
  expect(JSON.stringify(done)).not.toContain("secret");
  map({
    sessionUpdate: "tool_call",
    toolCallId: "content",
    name: "WebSearch",
    rawInput: { query: "news" },
  });
  expect(
    map({
      sessionUpdate: "tool_call_update",
      toolCallId: "content",
      status: "completed",
      content: [
        {
          content: {
            type: "text",
            text: JSON.stringify({
              results: [{ title: "News", url: "https://example.org" }],
            }),
          },
        },
      ],
    }),
  ).toMatchObject({
    output: { results: [{ title: "News", url: "https://example.org/" }] },
  });
});

it("maps streamed text, context usage and tool lifecycle", () => {
  const map = createAcpEventMapper("run", "gemini", "message");
  expect(
    map({
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "hello" },
    }),
  ).toMatchObject({ type: "message.delta", delta: "hello" });
  expect(
    map({ sessionUpdate: "usage_update", used: 100, size: 1000 }),
  ).toMatchObject({
    type: "context.updated",
    status: { tokens: 100, capacity: 1000 },
  });
  expect(
    map({
      sessionUpdate: "tool_call",
      toolCallId: "call",
      name: "read",
      title: "Read",
      rawInput: { token: "secret" },
    }),
  ).toMatchObject({ type: "tool.started", toolName: "read" });
  const complete = map({
    sessionUpdate: "tool_call_update",
    toolCallId: "call",
    status: "completed",
    rawOutput: "secret",
  });
  expect(complete).toMatchObject({ type: "tool.completed", toolName: "read" });
  expect(JSON.stringify(complete)).not.toContain("secret");
  expect(
    map({
      sessionUpdate: "tool_call_update",
      toolCallId: "call",
      status: "completed",
    }),
  ).toBeUndefined();
  expect(
    map({ sessionUpdate: "usage_update", used: -1, size: 100 }),
  ).toBeUndefined();
});

it("suppresses canvas MCP duplicates and reports failures not seen by the bridge", () => {
  const map = createAcpEventMapper("run", "gemini", "message", () => false);
  expect(
    map({
      sessionUpdate: "tool_call",
      toolCallId: "canvas",
      name: "mcp__zora_canvas__inspect_canvas",
    }),
  ).toBeUndefined();
  expect(
    map({
      sessionUpdate: "tool_call_update",
      toolCallId: "canvas",
      status: "failed",
    }),
  ).toMatchObject({ type: "tool.completed", toolName: "inspect_canvas" });
  expect(
    map({
      sessionUpdate: "tool_call",
      toolCallId: "other",
      title: "secret /Users/example/file",
    }),
  ).toMatchObject({ toolName: "secret [已隐藏]" });
});

it("keeps AGY native image suppression across updates without names or raw input", () => {
  const map = createAcpEventMapper("run", "antigravity-acp", "message");
  expect(
    map({
      sessionUpdate: "tool_call",
      toolCallId: "image",
      name: "invoke_subagent",
      title: "image-generator",
      rawInput: { prompt: "draw a red kite" },
    }),
  ).toBeUndefined();
  expect(
    map({
      sessionUpdate: "tool_call_update",
      toolCallId: "image",
      status: "completed",
    }),
  ).toBeUndefined();
});

it("retains a completed first frame and suppresses slash canvas names", () => {
  const map = createAcpEventMapper("run", "agent", "message");
  expect(
    map({
      sessionUpdate: "tool_call",
      toolCallId: "one",
      title: "Read file",
      kind: "read",
      status: "completed",
      content: [{ type: "content", content: { type: "text", text: "done" } }],
    }),
  ).toMatchObject({
    type: "tool.completed",
    input: { kind: "read" },
    output: { summary: "done" },
  });
  expect(
    map({
      sessionUpdate: "tool_call",
      toolCallId: "two",
      name: "zora_canvas/inspect_canvas",
    }),
  ).toBeUndefined();
});
