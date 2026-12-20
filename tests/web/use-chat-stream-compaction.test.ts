import type { Message } from "@/hooks/use-chat-sessions";
import { useChatStream } from "@/hooks/use-chat-stream";
import { act, renderHook } from "@testing-library/react";
import type { ContentBlock } from "@zora/shared";
import { expect, it } from "vitest";

it("stops orphaned tool spinners when a run completes without tool results", () => {
  let messages: Message[] = [
    {
      id: "assistant",
      role: "assistant",
      contentBlocks: [
        {
          type: "tool",
          toolCallId: "orphaned-call",
          toolName: "web_search",
          status: "running",
        },
        {
          type: "tool",
          toolCallId: "finished-call",
          toolName: "web_fetch",
          status: "completed",
          outputSummary: "网页抓取完成",
        },
      ],
    },
  ];
  const hook = renderHook(() =>
    useChatStream((_session, update) => {
      messages = update(messages);
    }),
  );

  act(() =>
    hook.result.current.applyStreamEvent(
      {
        type: "run.completed",
        runId: "run",
        timestamp: "2026-11-07T12:00:00Z",
      },
      "assistant",
      "session",
    ),
  );

  expect(messages[0]?.contentBlocks).toMatchObject([
    {
      type: "tool",
      toolCallId: "orphaned-call",
      status: "completed",
      outputSummary: "处理失败：Agent 已结束，但未收到工具结果。",
    },
    {
      type: "tool",
      toolCallId: "finished-call",
      status: "completed",
      outputSummary: "网页抓取完成",
    },
  ]);
  hook.unmount();
});

it("applies repeated cancellation events only once", () => {
  let messages: Message[] = [
    { id: "assistant", role: "assistant", contentBlocks: [] },
  ];
  const hook = renderHook(() =>
    useChatStream((_session, update) => {
      messages = update(messages);
    }),
  );
  const event = {
    type: "run.canceled" as const,
    runId: "run",
    timestamp: "2026-11-07T12:00:00Z",
  };
  act(() => {
    hook.result.current.applyStreamEvent(event, "assistant", "session");
    hook.result.current.applyStreamEvent(event, "assistant", "session");
  });
  expect(messages[0]?.contentBlocks).toEqual([
    { type: "text", text: "已停止生成。" },
  ]);
  hook.unmount();
});

it("adds and deduplicates compaction notices without changing historical messages", () => {
  const historical: ContentBlock[] = [{ type: "text", text: "Past message" }];
  let messages: Message[] = [
    { id: "old", role: "user", contentBlocks: historical },
    { id: "assistant", role: "assistant", contentBlocks: [] },
  ];
  const hook = renderHook(() =>
    useChatStream((_session, update) => {
      messages = update(messages);
    }),
  );
  const event = {
    type: "context.compacted" as const,
    runId: "run",
    timestamp: "2026-11-02T12:00:00Z",
    metadata: {
      beforeTokens: 180000,
      afterTokens: 64000,
      compactedMessageCount: 20,
      retainedMessageCount: 6,
      historyVersion: 1,
    },
  };
  act(() => {
    hook.result.current.applyStreamEvent(event, "assistant", "session");
    hook.result.current.applyStreamEvent(event, "assistant", "session");
  });
  expect(messages[0]?.contentBlocks).toBe(historical);
  expect(messages[1]?.contentBlocks).toHaveLength(1);
  expect(messages[1]?.contentBlocks[0]).toMatchObject({
    type: "system_notice",
    noticeType: "compaction",
  });
  hook.unmount();
});
