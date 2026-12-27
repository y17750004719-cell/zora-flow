import { expect, it } from "vitest";
import { createAssistantBlockAccumulator } from "../../../apps/server/src/ws/stream-accumulator.js";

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
