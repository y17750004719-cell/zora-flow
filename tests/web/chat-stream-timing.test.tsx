import type { Message } from "@/hooks/use-chat-sessions";
import { useChatStream } from "@/hooks/use-chat-stream";
// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { expect, it } from "vitest";

it("merges streamed web input while running and ignores late updates", () => {
  let messages: Message[] = [{ id: "m", role: "assistant", contentBlocks: [] }];
  const hook = renderHook(() =>
    useChatStream((_session, update) => {
      messages = update(messages);
    }),
  );
  const common = {
    runId: "r",
    toolCallId: "t",
    toolName: "web_search",
    timestamp: "2026-12-27T14:53:02.000Z",
  };
  act(() => {
    const send = hook.result.current.applyStreamEvent;
    send(
      { ...common, type: "tool.updated", input: { query: "orphan" } },
      "m",
      "s",
    );
    send(
      { ...common, type: "tool.started", input: { source: "Claude" } },
      "m",
      "s",
    );
    send(
      { ...common, type: "tool.updated", input: { query: "news" } },
      "m",
      "s",
    );
  });
  expect(messages[0]?.contentBlocks).toMatchObject([
    { status: "running", input: { source: "Claude", query: "news" } },
  ]);
  act(() => {
    const send = hook.result.current.applyStreamEvent;
    send({ ...common, type: "tool.completed" }, "m", "s");
    send(
      { ...common, type: "tool.updated", input: { query: "late" } },
      "m",
      "s",
    );
  });
  expect(messages[0]?.contentBlocks).toMatchObject([
    { status: "completed", input: { source: "Claude", query: "news" } },
  ]);
});

it("keeps the run start through deltas, tools and persisted ID reconciliation", () => {
  const start = "2026-12-27T14:53:00.000Z";
  const later = "2026-12-27T14:53:02.000Z";
  let messages: Message[] = [
    {
      id: "optimistic",
      role: "assistant",
      contentBlocks: [],
      startTime: Date.parse(start),
    },
  ];
  const hook = renderHook(() =>
    useChatStream((_session, update) => {
      messages = update(messages);
    }),
  );
  act(() => {
    const send = hook.result.current.applyStreamEvent;
    send(
      {
        type: "run.started",
        runId: "r",
        sessionId: "s",
        conversationId: "c",
        timestamp: later,
      },
      "optimistic",
      "s",
    );
    send(
      {
        type: "message.delta",
        runId: "r",
        messageId: "m",
        delta: "one",
        timestamp: later,
      },
      "optimistic",
      "s",
    );
    send(
      {
        type: "tool.started",
        runId: "r",
        toolCallId: "t",
        toolName: "generate_image",
        timestamp: later,
      },
      "optimistic",
      "s",
    );
    send(
      {
        type: "message.delta",
        runId: "r",
        messageId: "m",
        delta: "two",
        timestamp: later,
      },
      "optimistic",
      "s",
    );
    messages.push({ id: "saved", role: "assistant", contentBlocks: [] });
    send(
      {
        type: "run.completed",
        runId: "r",
        assistantMessageId: "saved",
        timestamp: "2026-12-27T14:53:05.000Z",
      },
      "optimistic",
      "s",
    );
  });
  expect(messages).toHaveLength(1);
  expect(messages[0]).toMatchObject({
    id: "saved",
    startTime: Date.parse(start),
    activityMeta: { durationMs: 5000 },
  });
});

it("inserts orphan completed tool events with input and result", () => {
  let messages: Message[] = [{ id: "m", role: "assistant", contentBlocks: [] }];
  const hook = renderHook(() =>
    useChatStream((_session, update) => {
      messages = update(messages);
    }),
  );
  act(() =>
    hook.result.current.applyStreamEvent(
      {
        type: "tool.completed",
        runId: "r",
        toolCallId: "t",
        toolName: "read_file",
        input: { title: "Read" },
        output: { summary: "ok" },
        durationMs: 9,
        timestamp: "2026-12-27T14:53:02.000Z",
      },
      "m",
      "s",
    ),
  );
  expect(messages[0]?.contentBlocks).toMatchObject([
    {
      type: "tool",
      status: "completed",
      input: { title: "Read" },
      output: { summary: "ok" },
      durationMs: 9,
    },
  ]);
});

it("preserves plan steps and merges explanation across partial completions", () => {
  let messages: Message[] = [{ id: "m", role: "assistant", contentBlocks: [] }];
  const hook = renderHook(() =>
    useChatStream((_session, update) => {
      messages = update(messages);
    }),
  );
  const base = {
    type: "tool.completed" as const,
    runId: "r",
    toolCallId: "turn-plan",
    toolName: "step_progress",
    timestamp: "2026-12-27T14:53:02.000Z",
  };
  act(() => {
    hook.result.current.applyStreamEvent(
      {
        ...base,
        output: { steps: [{ content: "one", status: "pending" }] },
        outputSummary: "saved",
        input: { previous: "value" },
      },
      "m",
      "s",
    );
    hook.result.current.applyStreamEvent(
      { ...base, input: { explanation: "plan" } },
      "m",
      "s",
    );
  });
  expect(messages[0]?.contentBlocks).toMatchObject([
    {
      output: { steps: [{ content: "one", status: "pending" }] },
      outputSummary: "saved",
      input: { previous: "value", explanation: "plan" },
    },
  ]);
});
