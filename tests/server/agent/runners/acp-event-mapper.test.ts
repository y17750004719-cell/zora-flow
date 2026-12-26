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
  ).toMatchObject({ toolName: "tool" });
});
