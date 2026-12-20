import type { ChatMessage, ContentBlock } from "@zora/shared";
import { expect, it } from "vitest";

import { mapServerMessages } from "@/hooks/use-chat-sessions";

it("settles orphaned historical tools from content blocks without losing finished results or background jobs", () => {
  const blocks: ContentBlock[] = [
    {
      type: "tool",
      toolCallId: "orphaned",
      toolName: "web_search",
      status: "running",
      input: { query: "DeepSeek" },
    },
    {
      type: "tool",
      toolCallId: "finished",
      toolName: "web_fetch",
      status: "completed",
      output: { title: "Example", content: "Body" },
    },
    {
      type: "tool",
      toolCallId: "background",
      toolName: "generate_image",
      status: "completed",
      output: { jobId: "job-1", jobPending: true },
    },
  ];
  const original = structuredClone(blocks);
  const message: ChatMessage = {
    id: "assistant",
    role: "assistant",
    content: "",
    createdAt: "2026-11-07T10:00:00Z",
    contentBlocks: blocks,
  };

  const [mapped] = mapServerMessages([message]);

  expect(mapped?.contentBlocks[0]).toMatchObject({
    status: "completed",
    input: { query: "DeepSeek" },
    outputSummary: "处理失败：历史工具调用未收到结果，请重新发起请求。",
  });
  expect(mapped?.contentBlocks.slice(1)).toEqual(blocks.slice(1));
  expect(blocks).toEqual(original);
});
