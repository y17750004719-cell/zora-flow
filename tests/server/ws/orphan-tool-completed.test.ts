import { expect, it } from "vitest";
import { createAssistantBlockAccumulator } from "../../../apps/server/src/ws/stream-accumulator.js";

it("merges live tool updates without duplicating or reopening a tool", () => {
  const accumulator = createAssistantBlockAccumulator();
  const common = {
    runId: "run",
    timestamp: "2026-12-27T00:00:00.000Z",
    toolCallId: "call",
    toolName: "web_search",
  };
  accumulator.applyEvent({
    ...common,
    type: "tool.updated",
    input: { query: "orphan" },
  });
  expect(accumulator.assistantBlocks).toHaveLength(0);
  accumulator.applyEvent({
    ...common,
    type: "tool.started",
    input: { source: "Antigravity" },
  });
  accumulator.applyEvent({
    ...common,
    type: "tool.updated",
    input: { query: "news" },
  });
  expect(accumulator.assistantBlocks).toMatchObject([
    { status: "running", input: { source: "Antigravity", query: "news" } },
  ]);
  accumulator.applyEvent({ ...common, type: "tool.completed" });
  accumulator.applyEvent({
    ...common,
    type: "tool.updated",
    input: { query: "late" },
  });
  expect(accumulator.assistantBlocks).toMatchObject([
    { status: "completed", input: { source: "Antigravity", query: "news" } },
  ]);
});

it("persists an orphan completion with its details", () => {
  const accumulator = createAssistantBlockAccumulator();
  accumulator.applyEvent({
    type: "tool.completed",
    runId: "run",
    timestamp: "2026-12-27T00:00:00.000Z",
    toolCallId: "call",
    toolName: "tool",
    input: { title: "Read" },
    output: { result: "ok" },
    outputSummary: "done",
    durationMs: 42,
  });
  expect(accumulator.assistantBlocks).toMatchObject([
    {
      type: "tool",
      status: "completed",
      input: { title: "Read" },
      output: { result: "ok" },
      outputSummary: "done",
      durationMs: 42,
    },
  ]);
});
