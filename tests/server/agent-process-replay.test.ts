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
    { ...base, type: "message.delta", messageId: "progress", delta: "看图。" },
    {
      ...base,
      type: "message.delta",
      messageId: "other",
      delta: "另外搜索项目。",
    },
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
        content: "准备看图。另外搜索项目。完成",
        contentBlocks: accumulator.assistantBlocks,
        createdAt: base.timestamp,
      },
    ],
  });
  expect(history.messages[0]?.contentBlocks).toEqual([
    {
      type: "text",
      text: "准备看图。",
      phase: "progress",
      sourceMessageId: "progress",
    },
    { type: "text", text: "另外搜索项目。", sourceMessageId: "other" },
    { type: "text", text: "完成", phase: "final", sourceMessageId: "final" },
  ]);
});

it("round-trips an ordered no-skill turn through persisted content blocks", async () => {
  const { messageListResponseSchema, normalizeStreamEvent } = await import(
    "@zora/shared"
  );
  const base = { runId: "run", timestamp: "2026-01-01T00:00:00.000Z" };
  const events = [
    { type: "thinking.delta", messageId: "view", delta: "判断参考图" },
    { type: "message.delta", messageId: "view", delta: "我先看看参考图。" },
    { type: "message.phase", messageId: "view", phase: "progress" },
    { type: "tool.started", toolCallId: "v", toolName: "view_images" },
    {
      type: "tool.completed",
      toolCallId: "v",
      toolName: "view_images",
      outputSummary: "Viewed 1/1 images",
    },
    { type: "thinking.delta", messageId: "generate", delta: "确定构图" },
    {
      type: "message.delta",
      messageId: "generate",
      delta: "按这个构图生成一版。",
    },
    { type: "message.phase", messageId: "generate", phase: "progress" },
    {
      type: "tool.started",
      toolCallId: "g",
      toolName: "generate_image",
      input: { prompt: "手绘招牌" },
    },
    {
      type: "tool.completed",
      toolCallId: "g",
      toolName: "generate_image",
      artifacts: [
        {
          type: "image",
          url: "/image.png",
          mimeType: "image/png",
          width: 640,
          height: 360,
        },
      ],
    },
    { type: "message.delta", messageId: "final", delta: "已经生成。" },
    { type: "message.phase", messageId: "final", phase: "final" },
  ];
  const accumulator = createAssistantBlockAccumulator();
  for (const raw of events) {
    const event = normalizeStreamEvent({ ...base, ...raw });
    if (!event) throw new Error(`Invalid event ${raw.type}`);
    accumulator.applyEvent(event);
  }
  const history = messageListResponseSchema.parse({
    messages: [
      {
        id: "reply",
        role: "assistant",
        content: accumulator.assistantText.join(""),
        contentBlocks: JSON.parse(JSON.stringify(accumulator.assistantBlocks)),
        createdAt: base.timestamp,
      },
    ],
  });
  expect(history.messages[0]?.contentBlocks).toEqual(
    accumulator.assistantBlocks,
  );
  expect(
    history.messages[0]?.contentBlocks?.map((block) => block.type),
  ).toEqual(["thinking", "text", "tool", "thinking", "text", "tool", "text"]);
});
