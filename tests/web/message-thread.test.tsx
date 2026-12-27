// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ToolBlock } from "@zora/shared";
import { afterEach, expect, it, vi } from "vitest";

import { MessageThread } from "@/components/chat/message-thread";
import type { Message } from "@/hooks/use-chat-sessions";

afterEach(cleanup);

it("groups mixed tool calls between prose across stored assistant messages and stops at a user message", async () => {
  Element.prototype.scrollIntoView = vi.fn();
  const user = userEvent.setup();
  const search: ToolBlock = {
    type: "tool",
    toolCallId: "search-1",
    toolName: "web_search",
    status: "completed",
    input: { query: "official docs" },
  };
  const messages: Message[] = [
    {
      id: "user-1",
      role: "user",
      contentBlocks: [{ type: "text", text: "查一下官方文档" }],
    },
    {
      id: "assistant-1",
      role: "assistant",
      contentBlocks: [{ type: "text", text: "先查资料" }, search],
    },
    {
      id: "assistant-2",
      role: "assistant",
      contentBlocks: [
        { ...search, toolCallId: "fetch-1", toolName: "web_fetch" },
        { ...search, toolCallId: "search-2" },
      ],
    },
    {
      id: "assistant-3",
      role: "assistant",
      contentBlocks: [
        { type: "text", text: "找到来源，再核对" },
        { ...search, toolCallId: "fetch-2", toolName: "web_fetch" },
      ],
    },
    {
      id: "assistant-4",
      role: "assistant",
      contentBlocks: [
        { ...search, toolCallId: "fetch-3", toolName: "web_fetch" },
        { type: "text", text: "核对完成" },
      ],
    },
    {
      id: "user-2",
      role: "user",
      contentBlocks: [{ type: "text", text: "再查一次" }],
    },
    {
      id: "assistant-5",
      role: "assistant",
      contentBlocks: [{ ...search, toolCallId: "search-3" }],
    },
  ];
  const props = {
    messages,
    streaming: false,
    sessionsLoading: false,
    messagesLoading: false,
    onSend: vi.fn(),
  };
  const { rerender } = render(<MessageThread {...props} />);
  const timelines = screen.getAllByRole("button", {
    name: /(?:项操作|网页搜索|网页抓取)/,
  });
  expect(timelines).toHaveLength(3);
  for (const timeline of timelines)
    expect(timeline).toHaveAttribute("aria-expanded", "false");
  expect(
    screen.queryByRole("button", { name: "网页搜索：official docs，已完成" }),
  ).toBeNull();
  const first = timelines[0];
  if (!first) throw new Error("Expected the first timeline");
  await user.click(first);
  expect(
    screen.getAllByRole("button", { name: "网页搜索：official docs，已完成" }),
  ).toHaveLength(2);
  const originalBlockCounts = messages.map(
    (message) => message.contentBlocks.length,
  );
  rerender(<MessageThread {...props} messages={[...messages]} />);
  expect(first).toHaveAttribute("aria-expanded", "true");
  expect(messages.map((message) => message.contentBlocks.length)).toEqual(
    originalBlockCounts,
  );
  expect(screen.getByText("先查资料")).toBeInTheDocument();
  expect(screen.getByText("找到来源，再核对")).toBeInTheDocument();
  expect(screen.getByText("核对完成")).toBeInTheDocument();
});

it("renders image generation and search previews beside the activity", () => {
  Element.prototype.scrollIntoView = vi.fn();
  const messages: Message[] = [
    {
      id: "assistant-media",
      role: "assistant",
      contentBlocks: [
        {
          type: "tool",
          toolCallId: "image",
          toolName: "generate_image",
          status: "running",
        },
        {
          type: "tool",
          toolCallId: "search",
          toolName: "image_search",
          status: "running",
        },
      ],
    },
  ];
  render(<MessageThread messages={messages} streaming={false} />);
  const activity = screen.getByRole("button", {
    name: /2 项操作/,
  }).parentElement;
  expect(activity).not.toHaveClass("border", "bg-muted");
  const image = screen.getByLabelText("图片生成中");
  const search = screen.getByLabelText("正在加载参考图");
  expect(activity?.contains(image)).toBe(true);
  expect(activity?.contains(search)).toBe(true);
  expect(image.closest("[hidden]")).toBeNull();
  expect(search.closest("[hidden]")).toBeNull();
});

it("keeps the clock across streaming chunks, a tool and a persisted id", () => {
  vi.useFakeTimers();
  const startTime = Date.now();
  const message: Message = {
    id: "optimistic",
    role: "assistant",
    startTime,
    contentBlocks: [],
  };
  const view = render(<MessageThread messages={[message]} streaming />);
  act(() => vi.advanceTimersByTime(2000));
  view.rerender(
    <MessageThread
      messages={[
        { ...message, contentBlocks: [{ type: "text", text: "one" }] },
      ]}
      streaming
    />,
  );
  expect(screen.getByText("已工作 2 秒")).toBeInTheDocument();
  act(() => vi.advanceTimersByTime(1000));
  view.rerender(
    <MessageThread
      messages={[
        {
          ...message,
          contentBlocks: [
            { type: "text", text: "one two" },
            {
              type: "tool",
              toolCallId: "t",
              toolName: "generate_image",
              status: "running",
            },
          ],
        },
      ]}
      streaming
    />,
  );
  expect(screen.getByText("已工作 3 秒")).toBeInTheDocument();
  act(() => vi.advanceTimersByTime(1000));
  view.rerender(
    <MessageThread
      messages={[
        {
          ...message,
          id: "persisted",
          contentBlocks: [{ type: "text", text: "one two" }],
        },
      ]}
      streaming
    />,
  );
  expect(screen.getByText("已工作 4 秒")).toBeInTheDocument();
  view.unmount();
  vi.useRealTimers();
});
