// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { ChatMessage } from "@/components/chat-message";
import { MarkdownRenderer } from "@/components/chat/markdown-renderer";
import { NativeChatToolLine } from "@/components/chat/native-chat-tool-line";
import { summarizeToolRun } from "@/components/chat/native-chat-tool-summary";
import { ToolOutputRenderer } from "@/components/chat/tool-output-renderer";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ToolBlock } from "@zora/shared";
import { afterEach, expect, it } from "vitest";

afterEach(cleanup);
const search = {
  type: "tool",
  toolCallId: "one",
  toolName: "web_search",
  status: "completed",
  input: {
    actionType: "search",
    query: "weather",
    queries: ["weather", "forecast"],
    source: "Codex",
  },
  output: {
    actionType: "search",
    source: "Codex",
    results: [{ title: "Weather", url: "https://example.com" }],
  },
} as ToolBlock;

it.each([
  ["search", "Codex", "正在联网搜索：weather…"],
  ["open_page", "Antigravity", "正在浏览网页：example.com…"],
  ["find_in_page", "Claude", "正在页内查找：needle…"],
])("renders live %s with a short brand", (actionType, source, label) => {
  const block = {
    ...search,
    status: "running",
    input: {
      actionType,
      source,
      query: "weather",
      url: "https://example.com/",
      pattern: "needle",
    },
    output: undefined,
  } as ToolBlock;
  const { container } = render(
    <ChatMessage
      {...{ role: "assistant" as const }}
      contentBlocks={[block]}
      isStreaming
    />,
  );
  expect(screen.getByText(label)).toBeInTheDocument();
  expect(container.textContent).toContain(source);
  expect(container.textContent).not.toContain("原生联网常开");
  expect(container.innerHTML).not.toMatch(
    /bg-accent|text-accent|bg-primary|text-primary/,
  );
});

it.each([
  ["open_page", "浏览网页", "https://example.com/"],
  ["find_in_page", "页内查找", "needle"],
])("expands %s details", (actionType, label, expected) => {
  const block = {
    ...search,
    input: {
      actionType,
      url: "https://example.com/",
      pattern: "needle",
      source: "Codex",
    },
    output: { actionType, url: "https://example.com/", pattern: "needle" },
  } as ToolBlock;
  render(<NativeChatToolLine block={block} />);
  fireEvent.click(screen.getByRole("button"));
  expect(
    screen.getByRole("region", { name: `${label}详情` }),
  ).toHaveTextContent(expected);
});

it("restores persisted search details in a message", () => {
  const { container } = render(
    <ChatMessage
      {...{ role: "assistant" as const }}
      contentBlocks={[search]}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "网页搜索" }));
  fireEvent.click(
    screen.getByRole("button", { name: "网页搜索：weather，已完成" }),
  );
  expect(screen.getByText("forecast")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Weather" })).toBeInTheDocument();
  expect(container.innerHTML).not.toMatch(
    /bg-accent|text-accent|bg-primary|text-primary/,
  );
});

it("summarizes and expands native web results", () => {
  const open = {
    ...search,
    toolCallId: "two",
    input: {
      actionType: "open_page",
      url: "https://example.com",
      source: "Codex",
    },
    output: { actionType: "open_page", source: "Codex" },
  } as ToolBlock;
  expect(summarizeToolRun([search, open])).toMatchObject({
    label: "2 项操作",
    detail: "网页搜索 1 次、浏览网页 1 次 · 已完成",
    source: "Codex",
  });
  render(<NativeChatToolLine block={search} />);
  fireEvent.click(
    screen.getByRole("button", { name: "网页搜索：weather，已完成" }),
  );
  expect(screen.getByText("forecast")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Weather" })).toHaveAttribute(
    "href",
    "https://example.com/",
  );
});

it("retains query and shows a failure without unsafe links", () => {
  render(
    <ToolOutputRenderer
      toolName="web_search"
      input={{ actionType: "search", query: "weather", source: "Claude" }}
      output={{
        error: "联网失败",
        results: [{ title: "bad", url: "javascript:bad" }],
      }}
      failed
    />,
  );
  expect(screen.getByText("查询词：weather")).toBeInTheDocument();
  expect(screen.getByText("联网失败")).toBeInTheDocument();
  expect(screen.queryByRole("link")).not.toBeInTheDocument();
});

it("uses no referrer and links to an external image when loading fails", () => {
  const { container } = render(
    <MarkdownRenderer text="![示例](https://example.com/image.png)" />,
  );
  const image = container.querySelector("img");
  expect(image).toHaveAttribute("referrerpolicy", "no-referrer");
  fireEvent.error(image as HTMLImageElement);
  expect(screen.getByRole("link", { name: "查看原图 ↗" })).toHaveAttribute(
    "href",
    "https://example.com/image.png",
  );
});
