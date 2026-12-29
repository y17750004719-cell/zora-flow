// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ToolOutputRenderer } from "@/components/chat/tool-output-renderer";
import { DeepSeekWebToolsSettings } from "@/providers/deepseek/deepseek-web-tools-settings";

afterEach(cleanup);

describe("DeepSeek web tool output rendering", () => {
  it("renders ranked search results with safe links, icons, and authority", () => {
    const { container } = render(
      <ToolOutputRenderer
        toolName="web_search"
        output={{
          result_count: 1,
          summary: "Found 1 result for DeepSeek.",
          results: [
            {
              title: "DeepSeek docs",
              url: "https://example.com/docs",
              site_icon: "https://example.com/icon.png",
              snippet: "Documentation snippet",
              summary: "Official documentation",
              rerank_score: 2.8,
              authority: 3,
              site_name: "Example",
            },
          ],
        }}
      />,
    );

    expect(
      screen.getByText("Found 1 result for DeepSeek."),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "DeepSeek docs" })).toHaveAttribute(
      "href",
      "https://example.com/docs",
    );
    expect(screen.getByText("权威")).toBeInTheDocument();
    expect(screen.getByText("质量评分: 2.8")).toBeInTheDocument();
    expect(container.querySelector("img")).toHaveAttribute(
      "referrerpolicy",
      "no-referrer",
    );
  });

  it("does not render unsafe search links or icons", () => {
    const { container } = render(
      <ToolOutputRenderer
        toolName="web_search"
        output={{
          result_count: 1,
          summary: "One result.",
          results: [
            {
              title: "Unsafe source",
              url: "javascript:alert(1)",
              site_icon: "javascript:alert(1)",
              snippet: "",
              summary: "",
              rerank_score: 0,
              authority: 0,
              site_name: "Unsafe",
            },
          ],
        }}
      />,
    );

    expect(screen.getByText("Unsafe source")).toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(container.querySelector("img")).toBeNull();
  });

  it("shows a short Fetch preview and expands the Markdown content", async () => {
    const user = userEvent.setup();
    render(
      <ToolOutputRenderer
        toolName="web_fetch"
        output={{
          title: "Example page",
          url: "https://example.com/page",
          content: `# Full page\n${"Details. ".repeat(80)}`,
          content_length: 700,
        }}
      />,
    );

    expect(screen.getByText("Example page")).toBeInTheDocument();
    expect(screen.getByText("展开全文")).toBeInTheDocument();
    await user.click(screen.getByText("展开全文"));
    expect(
      screen.getByRole("heading", { name: "Full page" }),
    ).toBeInTheDocument();
  });

  it("requires fee confirmation before enabling Search and Fetch", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <DeepSeekWebToolsSettings
        enabled={false}
        canEnable
        onChange={onChange}
      />,
    );

    await user.click(
      screen.getByRole("switch", { name: "启用联网搜索与网页抓取" }),
    );

    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "确认启用" }));
    expect(onChange).toHaveBeenCalledWith(true);
  });
});

it.each([
  {
    toolName: "image_search",
    metadata: { query: "coast", provider: "tavily", cached: true },
    expected: "tavily 缓存结果",
  },
  {
    toolName: "link_preview",
    metadata: {
      url: "https://gallery.example/",
      kind: "webpage",
      title: "Original gallery",
      degraded: true,
    },
    expected: "已降级",
  },
])(
  "renders $toolName details without loading source images",
  ({ toolName, metadata, expected }) => {
    render(
      <ToolOutputRenderer
        toolName={toolName}
        output={{
          ...metadata,
          summary: "Reference search",
          images: [
            {
              id: "one",
              title: "Coast",
              imageUrl: "https://gallery.example/coast.png",
              sourceUrl: "https://gallery.example/coast",
              proxyToken: "token",
            },
            {
              id: "two",
              title: "Unsafe",
              imageUrl: "https://gallery.example/unsafe.png",
              sourceUrl: "javascript:void(0)",
              proxyToken: "token2",
            },
          ],
        }}
      />,
    );
    expect(screen.getByText(expected)).toBeVisible();
    expect(screen.getByRole("link", { name: "Coast" })).toHaveAttribute(
      "rel",
      "noopener noreferrer",
    );
    expect(screen.queryByRole("link", { name: "Unsafe" })).toBeNull();
    expect(screen.queryByRole("img")).toBeNull();
  },
);

it("redacts credentials and local paths in expanded tool output", () => {
  const { container } = render(
    <ToolOutputRenderer
      toolName="unknown_tool"
      output={{
        error: "Bearer private-token sk-abcdef123456 /Users/example/private",
        nested: { apiKey: "private-value" },
      }}
    />,
  );
  expect(container.textContent).not.toContain("private-token");
  expect(container.textContent).not.toContain("sk-abcdef123456");
  expect(container.textContent).not.toContain("/Users/example/private");
  expect(container.textContent).not.toContain("private-value");
  expect(container.textContent).toContain("已隐藏");
});
