// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ContentBlock, ToolBlock } from "@zora/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ChatMessage } from "@/components/chat-message";
import { getAssetUrl } from "@/lib/server-api";

vi.mock("@/lib/server-api", () => ({ getAssetUrl: vi.fn() }));

const userRole = "user" as const;
const assistantRole = "assistant" as const;

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe("ChatMessage inline content", () => {
  const search: ToolBlock = {
    type: "tool",
    toolCallId: "search-1",
    toolName: "web_search",
    status: "completed",
    input: { query: "DeepSeek" },
    output: { results: [] },
  };

  it("retains the question reply before subsequent assistant text on restoration", () => {
    const block: ToolBlock = {
      type: "tool",
      toolCallId: "question",
      toolName: "ask_user",
      status: "completed",
      input: {
        questions: [
          {
            id: "one",
            question: "选择风格",
            options: [],
            multiSelect: false,
            allowOther: true,
          },
        ],
      },
      output: {
        status: "answered",
        answers: [{ questionId: "one", selectedLabels: [], otherText: "手绘" }],
      },
    };
    const { container } = render(
      <ChatMessage
        role={assistantRole}
        contentBlocks={[block, { type: "text", text: "继续创作" }]}
      />,
    );
    expect(screen.getByText("手绘")).toBeInTheDocument();
    expect(screen.getByText("继续创作")).toBeInTheDocument();
    expect(container.textContent?.indexOf("手绘")).toBeLessThan(
      container.textContent?.indexOf("继续创作") ?? -1,
    );
  });

  it("keeps one Zora activity header and gives mixed thinking its own disclosure", () => {
    const thought = {
      type: "thinking",
      thinking: "正在构思",
      startedAt: Date.now() - 500,
    } as const;
    const { container, rerender } = render(
      <ChatMessage
        role={assistantRole}
        isStreaming
        contentBlocks={[thought]}
      />,
    );
    const avatar = container.querySelector("[data-assistant-avatar]");
    expect(avatar?.closest("button")).toBeNull();
    expect(avatar?.firstElementChild).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("思考过程"));
    expect(screen.getByRole("region", { name: "思考内容" })).toHaveTextContent(
      "正在构思",
    );
    expect(container.querySelectorAll("[data-assistant-avatar]")).toHaveLength(
      1,
    );
    rerender(
      <ChatMessage
        role={assistantRole}
        isStreaming
        contentBlocks={[thought, search]}
      />,
    );
    const details = screen.getByLabelText("思考过程");
    expect(details).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("region", { name: "思考内容" })).toHaveTextContent(
      "正在构思",
    );
    fireEvent.click(screen.getByRole("button", { name: "网页搜索" }));
    expect(
      screen.getByRole("button", { name: /网页搜索：DeepSeek/ }),
    ).toBeInTheDocument();
  });

  it("shows the running avatar and timer before the first step and retains the start time", () => {
    vi.useFakeTimers();
    const startTime = Date.now();
    const { container, rerender } = render(
      <ChatMessage
        role={assistantRole}
        isStreaming
        startTime={startTime}
        contentBlocks={[]}
      />,
    );
    expect(screen.getByText(/已工作 0 秒/)).toBeInTheDocument();
    expect(
      container.querySelector("[data-assistant-avatar] svg"),
    ).toBeInTheDocument();
    expect(
      container.querySelector("[data-assistant-avatar] .animate-logo-float"),
    ).not.toBeInTheDocument();
    expect(
      container.querySelector("[data-assistant-avatar] > *"),
    ).toBeInTheDocument();
    expect(
      container.querySelector("[data-assistant-avatar]")?.closest("button"),
    ).toBeNull();
    expect(container.querySelectorAll("[data-assistant-avatar]")).toHaveLength(
      1,
    );
    vi.advanceTimersByTime(2000);
    rerender(
      <ChatMessage
        role={assistantRole}
        isStreaming
        startTime={startTime}
        contentBlocks={[
          { type: "thinking", thinking: "构思", startedAt: startTime + 1500 },
        ]}
      />,
    );
    expect(screen.getByText("· 2 秒")).toBeInTheDocument();
    expect(container.querySelectorAll("[data-assistant-avatar]")).toHaveLength(
      1,
    );
    vi.useRealTimers();
  });

  it("shows one static avatar for text and image without activity", () => {
    const { container } = render(
      <ChatMessage
        role={assistantRole}
        contentBlocks={[
          { type: "text", text: "结果" },
          {
            type: "image",
            assetId: "img",
            url: "/image.png",
            mimeType: "image/png",
            source: "upload",
          },
        ]}
      />,
    );
    expect(container.querySelectorAll("[data-assistant-avatar]")).toHaveLength(
      1,
    );
    expect(screen.getByText("结果")).toBeInTheDocument();
  });

  it.each(["canceled", "failed"] as const)(
    "applies %s only to the terminal segment and includes overlapping tool time",
    (status) => {
      render(
        <ChatMessage
          role={assistantRole}
          activityMeta={{ status, durationMs: 9000 }}
          contentBlocks={[
            {
              ...search,
              toolCallId: "slow",
              startedAt: 1000,
              durationMs: 4000,
            },
            {
              ...search,
              toolCallId: "fast",
              startedAt: 2000,
              durationMs: 1000,
            },
            { type: "text", text: "中间结果" },
            { type: "thinking", thinking: "继续" },
          ]}
        />,
      );
      expect(screen.queryByText(/已工作.*4 秒/)).not.toBeInTheDocument();
      expect(
        screen.getByRole("button", {
          name: `${status === "canceled" ? "已停止" : "处理失败"} · 9 秒`,
        }),
      ).toBeInTheDocument();
    },
  );

  it("identifies a historical cancellation and limits its status to the relevant segments", () => {
    render(
      <ChatMessage
        role={assistantRole}
        contentBlocks={[
          { ...search, startedAt: 1000, durationMs: 1000 },
          { type: "text", text: "已有结果" },
          {
            ...search,
            toolCallId: "interrupted",
            outputSummary: "已停止生成。",
            startedAt: 3000,
            completedAt: 5000,
          },
          { type: "text", text: "部分回复" },
          { type: "thinking", thinking: "留下的思考" },
          { type: "text", text: "已停止生成。" },
        ]}
      />,
    );
    expect(
      screen.getByRole("button", { name: "已停止 · 4 秒" }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/已工作/)).not.toBeInTheDocument();
    expect(screen.getByText("已停止生成。")).toBeInTheDocument();
  });
  it("collapses consecutive calls, keeps failures visible in the summary and lets the keyboard open details", async () => {
    const user = userEvent.setup();
    render(
      <ChatMessage
        role={assistantRole}
        contentBlocks={[
          search,
          {
            ...search,
            toolCallId: "search-2",
            output: { error: "Connection refused" },
          },
          {
            ...search,
            toolCallId: "fetch-1",
            toolName: "web_fetch",
            input: { url: "https://example.com" },
          },
        ]}
      />,
    );
    const group = screen.getByRole("button", {
      name: /3 项操作 1 次失败/,
    });
    expect(group).toHaveAttribute("aria-expanded", "false");
    expect(
      screen.queryByRole("button", { name: /网页搜索：DeepSeek/ }),
    ).not.toBeInTheDocument();
    expect(screen.getByText("1 次失败")).toHaveClass("text-destructive");
    group.focus();
    await user.keyboard("{Enter}");
    expect(group).toHaveAttribute("aria-expanded", "true");
    const failed = screen.getByRole("button", {
      name: "网页搜索：DeepSeek，失败",
    });
    await user.click(failed);
    expect(failed).toHaveAttribute("aria-expanded", "true");
    expect(
      screen.getByRole("region", { name: "网页搜索详情" }),
    ).toHaveTextContent("Connection refused");
    await user.click(group);
    expect(
      screen.queryByRole("region", { name: "网页搜索详情" }),
    ).not.toBeInTheDocument();
    await user.click(group);
    expect(
      screen.getByRole("region", { name: "网页搜索详情" }),
    ).toHaveTextContent("Connection refused");
  });

  it("groups every tool type between text blocks and keeps media previews visible", () => {
    render(
      <ChatMessage
        role={assistantRole}
        contentBlocks={[
          search,
          {
            ...search,
            toolCallId: "fetch-1",
            toolName: "web_fetch",
            artifacts: [
              {
                type: "image",
                url: "https://example.com/page.png",
                mimeType: "image/png",
                width: 100,
                height: 100,
              },
            ],
          },
          { type: "text", text: "已经找到信息，再核对来源。" },
          { ...search, toolCallId: "search-3" },
          { ...search, toolCallId: "search-4" },
          {
            type: "tool",
            toolCallId: "image",
            toolName: "generate_image",
            status: "completed",
            artifacts: [
              {
                type: "image",
                url: "https://example.com/forest.png",
                title: "Forest",
                mimeType: "image/png",
                width: 1024,
                height: 1024,
              },
            ],
          },
          {
            ...search,
            toolCallId: "search-5",
            toolName: "web_fetch",
            input: undefined,
          },
          { type: "text", text: "最终结论" },
        ]}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /已完成/ }));
    const [firstGroup, secondGroup] = screen.getAllByRole("button", {
      name: /\d+ 项操作/,
    });
    if (!firstGroup || !secondGroup)
      throw new Error("Expected two activity segments");
    const explanation = screen.getByText("已经找到信息，再核对来源。");
    expect(
      firstGroup.compareDocumentPosition(explanation) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      explanation.compareDocumentPosition(secondGroup) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      screen.getByRole("img", { name: "Forest" }).closest("[hidden]"),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "网页抓取，已完成" }),
    ).not.toBeInTheDocument();
    expect(screen.getByText("最终结论")).toBeInTheDocument();
  });

  it("preserves open details as a single call becomes a group, new calls arrive and running calls complete", async () => {
    const user = userEvent.setup();
    const { container, rerender } = render(
      <ChatMessage role={assistantRole} isStreaming contentBlocks={[search]} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "网页搜索" }));
    fireEvent.click(
      screen.getByRole("button", { name: "网页搜索：DeepSeek，已完成" }),
    );
    const pending: ToolBlock = {
      ...search,
      toolCallId: "search-2",
      output: { jobPending: true },
    };
    const renderBlocks = (blocks: ContentBlock[]) =>
      rerender(
        <ChatMessage role={assistantRole} isStreaming contentBlocks={blocks} />,
      );
    renderBlocks([search, pending]);
    const group = screen.getByRole("button", { name: "网页搜索" });
    expect(group).toHaveAttribute("aria-expanded", "true");
    await user.click(group);
    expect(group).toHaveAttribute("aria-expanded", "false");
    await user.click(group);
    expect(
      screen.getByRole("button", { name: "网页搜索：DeepSeek，已完成" }),
    ).toHaveAttribute("aria-expanded", "true");
    renderBlocks([
      search,
      pending,
      { ...search, toolCallId: "search-3", status: "running" },
    ]);
    expect(group).toHaveAttribute("aria-expanded", "true");
    rerender(
      <ChatMessage
        role={assistantRole}
        contentBlocks={[
          search,
          { ...pending, output: {} },
          { ...search, toolCallId: "search-3" },
        ]}
      />,
    );
    expect(screen.getByRole("button", { name: "网页搜索" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    expect(container.querySelector(".lucide-loader-circle")).toBeNull();
    expect(screen.getByRole("region", { name: "网页搜索详情" })).toBeVisible();
  });

  it("expands persisted compaction counts without exposing internal context blocks", () => {
    render(
      <ChatMessage
        role={assistantRole}
        contentBlocks={[
          {
            type: "system_notice",
            noticeType: "compaction",
            message: "较早的对话已整理为摘要",
            timestamp: "2026-11-03T12:00:00Z",
            details: {
              beforeTokens: 180000,
              afterTokens: 64000,
              compactedMessageCount: 20,
              retainedMessageCount: 6,
              historyVersion: 1,
            },
          },
          {
            type: "context_status",
            status: {
              route: "private-route",
              tokens: 64000,
              source: "estimate",
              capacitySource: "unknown",
              inputBudget: 120000,
              outputReserve: 8192,
              updatedAt: "2026-11-03T12:00:00Z",
            },
          },
        ]}
      />,
    );
    expect(screen.queryByText(/private-route/)).toBeNull();
    const notice = screen.getByRole("button", {
      name: /较早的对话已整理为摘要/,
    });
    fireEvent.click(notice);
    expect(notice).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText(/180,000 → 64,000/)).toBeInTheDocument();
  });
  it("renders a persisted compaction notice as a quiet status message", () => {
    const { container } = render(
      <ChatMessage
        role={assistantRole}
        contentBlocks={[
          {
            type: "system_notice",
            noticeType: "compaction",
            message: "历史消息和图片仍可查看。",
            timestamp: "2026-11-02T12:00:00Z",
          },
        ]}
      />,
    );
    expect(container.querySelector("[data-assistant-avatar]")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent(
      "历史消息和图片仍可查看。",
    );
  });
  it.each([
    ["data:image/png;base64,aGVsbG8=", "data:image/png;base64,aGVsbG8="],
    [
      "blob:http://localhost:3000/canvas-image",
      "blob:http://localhost:3000/canvas-image",
    ],
    [
      "https://old.test/storage/v1/object/sign/project-assets/canvas.png?token=expired",
      "http://localhost:3001/api/local-files/project-assets/canvas.png",
    ],
  ])(
    "previews a sent canvas reference using its image URL: %s",
    (url, expectedUrl) => {
      render(
        <ChatMessage
          role={userRole}
          accessToken="token"
          contentBlocks={[
            {
              type: "image",
              assetId: "canvas-element-1",
              url,
              mimeType: "image/png",
              source: "canvas-ref",
              name: "Image 3",
            },
          ]}
        />,
      );

      const pill = screen.getByRole("button", { name: "Image 3" });
      const thumbnail = pill.closest("[data-state]")?.querySelector("img");
      if (!thumbnail) throw new Error("Expected a canvas image thumbnail");
      expect(thumbnail).toHaveAttribute("src", expectedUrl);
      fireEvent.mouseEnter(pill);
      const images = screen.getAllByRole("img", { name: "Image 3" });
      expect(images).toHaveLength(2);
      expect(images[1]).toHaveClass("chat-transparency-checkerboard");
      fireEvent.mouseLeave(pill);
      fireEvent.click(pill);
      const viewer = screen.getByRole("dialog", { name: "Image viewer" });
      expect(viewer.querySelector("img")).toHaveAttribute("src", expectedUrl);
      expect(viewer.querySelector("img")).toHaveClass(
        "chat-transparency-checkerboard",
      );

      fireEvent.error(thumbnail);
      expect(getAssetUrl).not.toHaveBeenCalled();
      expect(screen.getByLabelText("Image 3")).toHaveAttribute(
        "data-state",
        "error",
      );
    },
  );

  it("renders read-only attachments above the text and inline mentions", async () => {
    const { container } = render(
      <ChatMessage
        role={userRole}
        accessToken="token"
        contentBlocks={[
          { type: "text", text: "before " },
          {
            type: "mention",
            mentionType: "skill",
            id: "skill-1",
            label: "Colorize",
            slug: "colorize",
          },
          { type: "text", text: " after " },
          {
            type: "mention",
            mentionType: "brand-kit-asset",
            id: "asset-1",
            label: "Vogue Cover",
            assetType: "image",
            fileUrl: "https://example.com/brand.png",
          },
          {
            type: "image",
            assetId: "image-1",
            url: "https://example.com/upload.png",
            mimeType: "image/png",
            source: "upload",
            name: "upload.png",
          },
        ]}
      />,
    );

    expect(screen.getByText("Colorize")).toBeInTheDocument();
    const skillMention = screen.getByRole("button", { name: "Colorize" });
    await userEvent.tab();
    expect(screen.getByRole("button", { name: "upload.png" })).toHaveFocus();
    await userEvent.tab();
    expect(skillMention).toHaveFocus();
    expect(screen.getByText("Vogue Cover")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /upload\.png/ }),
    ).toBeInTheDocument();
    const bubble = container.querySelector(".bg-muted");
    expect(bubble?.textContent).toContain("before Colorize after Vogue Cover");
    expect(bubble?.querySelector('[title="Vogue Cover"]')).toBeInTheDocument();
    expect(bubble?.querySelector('[aria-label="upload.png"]')).toBeNull();
    expect(screen.getByRole("img", { name: "upload.png" })).toHaveAttribute(
      "src",
      "http://localhost:3001/api/uploads/image-1/file",
    );
  });

  it("shows an accessible image loading state until the image is ready", () => {
    const { rerender } = render(
      <ChatMessage
        role={assistantRole}
        contentBlocks={[
          {
            type: "tool",
            toolCallId: "image-loading",
            toolName: "generate_image",
            status: "running",
            input: { model: "google/nano-banana-pro", aspectRatio: "16:9" },
          },
        ]}
      />,
    );

    const status = screen.getByRole("status", { name: "图片生成中" });
    expect(status).toHaveAttribute("aria-busy", "true");
    expect(screen.getByText("图片生成中...")).toHaveClass("sr-only");
    expect(screen.getByText("Nano Banana Pro")).toBeInTheDocument();
    expect(screen.queryByRole("img")).not.toBeInTheDocument();

    rerender(
      <ChatMessage
        role={assistantRole}
        contentBlocks={[
          {
            type: "tool",
            toolCallId: "image-loading",
            toolName: "generate_image",
            status: "completed",
            artifacts: [
              {
                type: "image",
                url: "https://example.com/generated.png",
                mimeType: "image/png",
                width: 1024,
                height: 576,
              },
            ],
          },
        ]}
      />,
    );

    expect(
      screen.queryByRole("status", { name: "图片生成中" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("img", { name: "Generated image" }),
    ).toBeInTheDocument();
  });

  it("uses generated image dimensions and corrects them from the loaded image", () => {
    render(
      <ChatMessage
        role={assistantRole}
        contentBlocks={[
          {
            type: "tool",
            toolCallId: "tool-1",
            toolName: "generate_image",
            status: "completed",
            artifacts: [
              {
                type: "image",
                url: "https://example.com/generated.png",
                mimeType: "image/png",
                width: 1024,
                height: 576,
              },
            ],
          },
        ]}
      />,
    );

    const image = screen.getByRole("img", { name: "Generated image" });
    const preview = image.closest("button");
    expect(preview).toHaveStyle({ aspectRatio: "16 / 9" });
    expect(preview).toHaveClass("chat-transparency-checkerboard");
    expect(image).toHaveClass("object-contain");

    Object.defineProperty(image, "naturalWidth", {
      configurable: true,
      value: 600,
    });
    Object.defineProperty(image, "naturalHeight", {
      configurable: true,
      value: 800,
    });
    fireEvent.load(image);

    expect(preview).toHaveStyle({ aspectRatio: "3 / 4" });
  });
});

it("shows both web-reference tools directly in assistant messages", async () => {
  const preview = {
    url: "https://gallery.example/",
    kind: "webpage",
    title: "Gallery",
  };
  const blocks: ToolBlock[] = ["image_search", "link_preview"].map(
    (toolName, index) => ({
      type: "tool",
      toolCallId: toolName,
      toolName,
      status: "completed",
      output: {
        ...(index ? preview : { query: "coast" }),
        summary: "Reference",
        images: [
          {
            id: toolName,
            title: toolName,
            imageUrl: "https://gallery.example/coast.png",
            proxyToken: toolName,
          },
        ],
      },
    }),
  );
  render(<ChatMessage role={assistantRole} contentBlocks={blocks} />);
  for (const { toolName } of blocks)
    await waitFor(() => expect(screen.getByAltText(toolName)).toBeVisible());
});

it.each(["user", "assistant"] as const)(
  "offers a remember preference action on %s messages",
  (role) => {
    render(
      <ChatMessage
        role={role}
        contentBlocks={[{ type: "text", text: "喜欢留白" }]}
      />,
    );
    expect(
      screen.getByRole("button", { name: "记住这条偏好" }),
    ).toBeInTheDocument();
  },
);

it("shows the live stage and removes it after the turn", () => {
  const { rerender, container } = render(
    <ChatMessage role={assistantRole} isStreaming contentBlocks={[]} />,
  );
  expect(container.querySelector("[data-turn-activity]")).toHaveTextContent(
    "正在思考",
  );
  expect(
    container
      .querySelector("[data-turn-activity]")
      ?.querySelector(".motion-safe\\:animate-spin"),
  ).toBeTruthy();
  rerender(
    <ChatMessage
      role={assistantRole}
      isStreaming
      contentBlocks={[
        {
          type: "tool",
          toolCallId: "1",
          toolName: "generate_video",
          status: "running",
        },
      ]}
    />,
  );
  expect(container.querySelector("[data-turn-activity]")).toHaveTextContent(
    "正在生成视频",
  );
  rerender(
    <ChatMessage
      role={assistantRole}
      isStreaming
      contentBlocks={[
        {
          type: "tool",
          toolCallId: "native",
          toolName: "generate_image",
          status: "running",
          input: { title: "Codex 原生生图" },
        },
      ]}
    />,
  );
  expect(container.querySelector("[data-turn-activity]")).toHaveTextContent(
    "正在使用 Codex 原生生图",
  );
  rerender(
    <ChatMessage
      role={assistantRole}
      isStreaming
      contentBlocks={[{ type: "text", text: "答案" }]}
    />,
  );
  expect(container.querySelector("[data-turn-activity]")).toHaveTextContent(
    "正在输出回复",
  );
  rerender(
    <ChatMessage
      role={assistantRole}
      contentBlocks={[{ type: "text", text: "答案" }]}
    />,
  );
  expect(
    container.querySelector("[data-turn-activity]"),
  ).not.toBeInTheDocument();
});

it("uses Chinese activity labels for plans and collaboration", () => {
  const { container, rerender } = render(
    <ChatMessage
      role={assistantRole}
      isStreaming
      contentBlocks={[
        {
          type: "tool",
          toolCallId: "plan",
          toolName: "step_progress",
          status: "completed",
          output: { steps: [] },
        },
      ]}
    />,
  );
  expect(container.querySelector("[data-turn-activity]")).toHaveTextContent(
    "正在规划步骤",
  );
  rerender(
    <ChatMessage
      role={assistantRole}
      isStreaming
      contentBlocks={[
        {
          type: "tool",
          toolCallId: "child",
          toolName: "collab_agent",
          status: "running",
          input: { action: "wait" },
        },
      ]}
    />,
  );
  expect(container.querySelector("[data-turn-activity]")).toHaveTextContent(
    "正在等待子代理",
  );
  rerender(
    <ChatMessage
      role={assistantRole}
      isStreaming
      contentBlocks={[
        {
          type: "tool",
          toolCallId: "child",
          toolName: "collab_agent",
          status: "running",
          input: { action: "spawnAgent" },
        },
      ]}
    />,
  );
  expect(container.querySelector("[data-turn-activity]")).toHaveTextContent(
    "正在协同子代理",
  );
});
