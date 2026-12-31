// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ToolBlock } from "@zora/shared";
import { afterEach, expect, it, vi } from "vitest";

import { MessageThread } from "@/components/chat/message-thread";
import type { Message } from "@/hooks/use-chat-sessions";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("groups adjacent same-category tools across stored assistant messages and stops at a user message", async () => {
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
        {
          ...search,
          toolCallId: "project-1",
          toolName: "project_search",
          input: { query: "release notes" },
        },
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
  const { container, rerender } = render(<MessageThread {...props} />);
  const [firstTurn, secondTurn] = container.querySelectorAll<HTMLElement>(
    '[data-message-role="assistant"]',
  );
  if (!firstTurn || !secondTurn)
    throw new Error("Expected two assistant turns");
  const first = within(firstTurn);
  const second = within(secondTurn);
  const toggle = first.getByRole("button", { name: /^已完成/ });
  const searchName = "网页搜索：official docs，已完成";
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  expect(first.queryByRole("button", { name: searchName })).toBeNull();
  expect(second.getByRole("button", { name: searchName })).toBeInTheDocument();
  await user.click(toggle);
  const webGroup = first.getByRole("button", { name: "3 项操作" });
  const fetchGroup = first.getByRole("button", { name: "网页抓取 × 2" });
  const project = first.getByRole("button", {
    name: "搜索项目 · release notes",
  });
  expect(
    webGroup.compareDocumentPosition(project) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(
    project.compareDocumentPosition(fetchGroup) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(first.queryByRole("button", { name: searchName })).toBeNull();
  await user.click(webGroup);
  expect(first.getAllByRole("button", { name: searchName })).toHaveLength(2);
  expect(fetchGroup).toHaveAttribute("aria-expanded", "false");
  const originalBlockCounts = messages.map(
    (message) => message.contentBlocks.length,
  );
  rerender(<MessageThread {...props} messages={[...messages]} />);
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  expect(messages.map((message) => message.contentBlocks.length)).toEqual(
    originalBlockCounts,
  );
  expect(screen.getByText("先查资料")).toBeInTheDocument();
  expect(screen.getByText("找到来源，再核对")).toBeInTheDocument();
  expect(screen.getByText("核对完成")).toBeInTheDocument();
});

it("keeps image generation and search separate and shows one loading card when the trace toggles", async () => {
  const user = userEvent.setup();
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
  const toggle = screen.getByRole("button", { name: /仍有 2 项生成中/ });
  expect(screen.getByText("(0/1) 图片生成中…")).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "正在搜索参考图…" }),
  ).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "2 项操作" })).toBeNull();
  const image = screen.getByRole("status", { name: "图片生成中" });
  const search = screen.getByLabelText("正在加载参考图");
  expect(image.closest("[data-turn-trace]")).not.toBeNull();
  expect(search.closest("[data-turn-trace]")).toBeNull();
  expect(image).toHaveAttribute("aria-busy", "true");
  await user.click(toggle);
  expect(screen.getAllByLabelText("图片生成中")).toHaveLength(1);
  expect(
    screen.getByLabelText("图片生成中").closest("[data-turn-trace]"),
  ).toBeNull();
  expect(search).toBeInTheDocument();
});

it("keeps the start time across streaming chunks and a persisted id with a minimal tool header", () => {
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
  expect(
    screen.getByRole("button", { name: "任务响应中…" }),
  ).toBeInTheDocument();
  expect(screen.queryByText(/(?:已工作|·) 3 秒/)).toBeNull();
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
