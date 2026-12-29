import { describe, expect, it } from "vitest";
import { createAssistantBlockAccumulator } from "../../apps/server/src/ws/stream-accumulator.js";
import { timelineReplays } from "../fixtures/agent-timeline/replays.js";
describe.each(Object.entries(timelineReplays))(
  "%s synthetic replay",
  (_agent, events) => {
    it("preserves text and one terminal tool despite duplicate and late events", () => {
      const accumulator = createAssistantBlockAccumulator();
      for (const event of events) accumulator.applyEvent(event);
      expect(accumulator.assistantBlocks).toMatchObject([
        { type: "text", text: "开始。" },
        {
          type: "tool",
          status: "completed",
          input: { source: "synthetic", task: "example" },
        },
        { type: "text", text: "结果。" },
      ]);
    });
  },
);

it("preserves phase boundaries and message identity through history parsing", async () => {
  const { messageListResponseSchema, normalizeStreamEvent } = await import(
    "@zora/shared"
  );
  const base = { runId: "run", timestamp: "2026-01-01T00:00:00.000Z" };
  const events = [
    { ...base, type: "message.delta", messageId: "progress", delta: "准备" },
    {
      ...base,
      type: "message.phase",
      messageId: "progress",
      phase: "progress",
    },
    {
      ...base,
      type: "message.delta",
      messageId: "final",
      delta: "完成",
      phase: "final",
    },
  ];
  const accumulator = createAssistantBlockAccumulator();
  for (const event of events) {
    const parsed = normalizeStreamEvent(event);
    expect(parsed).not.toBeNull();
    if (parsed) accumulator.applyEvent(parsed);
  }
  const history = messageListResponseSchema.parse({
    messages: [
      {
        id: "reply",
        role: "assistant",
        content: "准备完成",
        contentBlocks: accumulator.assistantBlocks,
        createdAt: base.timestamp,
      },
    ],
  });
  expect(history.messages[0]?.contentBlocks).toEqual([
    {
      type: "text",
      text: "准备",
      phase: "progress",
      sourceMessageId: "progress",
    },
    { type: "text", text: "完成", phase: "final", sourceMessageId: "final" },
  ]);
});
