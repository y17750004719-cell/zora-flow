import { expect, it } from "vitest";
import { createAcpEventMapper } from "../../../../apps/server/src/agent/runners/acp/event-mapper.js";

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
