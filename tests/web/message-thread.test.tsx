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
  const first = screen.getAllByRole("button", { name: /已完成/ })[0];
  if (!first) throw new Error("Expected the first turn toggle");
  expect(first).toHaveAttribute("aria-expanded", "false");
  expect(
    screen.queryByRole("button", { name: "网页搜索：official docs，已完成" }),
  ).toBeNull();
  await user.click(first);
  const timelines = screen.getAllByRole("button", {
    name: /(?:项操作|网页搜索|网页抓取)/,
  });
  await user.click(timelines[0] as HTMLElement);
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
  expect(activity?.contains(image)).toBe(false);
  expect(activity?.contains(search)).toBe(false);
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
  expect(screen.getByText("· 3 秒")).toBeInTheDocument();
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

it("keeps the turn disclosure when the optimistic id is replaced", async () => {
  const user = userEvent.setup();
  const message: Message = {
    id: "optimistic",
    clientKey: "optimistic",
    role: "assistant",
    contentBlocks: [
      { type: "tool", toolCallId: "t", toolName: "bash", status: "running" },
      { type: "text", text: "最终内容" },
    ],
  };
  const view = render(<MessageThread messages={[message]} streaming />);
  const header = screen.getByRole("button", { name: /任务响应中/ });
  await user.click(header);
  expect(header).toHaveAttribute("aria-expanded", "false");
  view.rerender(
    <MessageThread
      messages={[
        {
          ...message,
          id: "saved",
          contentBlocks: [
            {
              type: "tool",
              toolCallId: "t",
              toolName: "bash",
              status: "completed",
            },
            { type: "text", text: "最终内容" },
          ],
        },
      ]}
      streaming={false}
    />,
  );
  expect(screen.getByRole("button", { name: /已完成/ })).toBe(header);
  expect(header).toHaveAttribute("aria-expanded", "false");
});

it("does not surface older suggestions from grouped assistant messages", () => {
  const messages: Message[] = [
    {
      id: "one",
      role: "assistant",
      contentBlocks: [
        {
          type: "tool",
          toolName: "generate_image",
          toolCallId: "image",
          status: "completed",
          artifacts: [
            {
              type: "image",
              url: "/image.png",
              mimeType: "image/png",
              width: 20,
              height: 20,
              assetId: "a",
            },
          ],
        },
        {
          type: "tool",
          toolName: "suggest_next_steps",
          toolCallId: "old",
          status: "completed",
          output: {
            suggestions: [
              { id: "old", label: "旧建议", prompt: "这是旧建议内容" },
            ],
          },
        },
      ],
    },
    {
      id: "two",
      role: "assistant",
      contentBlocks: [{ type: "text", text: "继续完成" }],
    },
  ];
  render(
    <MessageThread
      messages={messages}
      streaming={false}
      onApplySuggestion={vi.fn()}
    />,
  );
  expect(screen.queryByRole("button", { name: "旧建议" })).toBeNull();
});
