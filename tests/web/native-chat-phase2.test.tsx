import { AssistantActivity } from "@/components/chat/assistant-activity";
import { formatNativeChatDuration } from "@/components/chat/native-chat-duration";
import { NativeChatReasoningRow } from "@/components/chat/native-chat-reasoning-row";
import { summarizeToolRun } from "@/components/chat/native-chat-tool-summary";
import { NativeChatTurnStatus } from "@/components/chat/native-chat-turn-status";
import { getToolConfig, getToolSummary } from "@/components/chat/utils";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("@/components/chat/tool-block-view", () => ({
  ToolBlockView: ({
    block,
    showPreview = true,
  }: {
    block: { toolName: string };
    showPreview?: boolean;
  }) =>
    showPreview ? (
      <div data-testid={`media-${block.toolName}`}>+加入画布</div>
    ) : null,
}));

afterEach(cleanup);

describe("native chat phase 2", () => {
  it("formats durations at sub-second, seconds, and minutes", () => {
    expect(formatNativeChatDuration(0)).toBe("不足 1 秒");
    expect(formatNativeChatDuration(6000)).toBe("6 秒");
    expect(formatNativeChatDuration(75_000)).toBe("1 分 15 秒");
  });
  it("renders running and stopped turn status", () => {
    const { rerender } = render(
      <NativeChatTurnStatus startedAt={Date.now() - 2000} status="running" />,
    );
    expect(screen.getByText(/已工作/)).toBeTruthy();
    rerender(<NativeChatTurnStatus durationMs={6000} status="done" />);
    expect(screen.getByText("工作了 6 秒")).toBeTruthy();
    rerender(
      <NativeChatTurnStatus
        durationMs={6000}
        status="done"
        showPrefix={false}
      />,
    );
    expect(screen.getByText("· 6 秒")).toBeTruthy();
    rerender(
      <NativeChatTurnStatus startedAt={Date.now() - 2000} status="canceled" />,
    );
    expect(screen.getByText(/已停止/)).toBeTruthy();
  });
  it("provides a collapsible reasoning disclosure", () => {
    render(
      <NativeChatReasoningRow text="internal reasoning" durationMs={6000} />,
    );
    const disclosure = screen.getByRole("button", { name: "思考过程" });
    expect(disclosure.textContent).toBe("思考完成 · 6 秒");
    expect(disclosure.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(disclosure);
    expect(disclosure.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("internal reasoning")).toBeTruthy();
  });
  it("summarizes tool count and failures", () => {
    const steps = [
      { toolName: "generate_image", status: "completed", output: {} },
      {
        toolName: "image_search",
        status: "completed",
        output: { error: "failed" },
      },
    ] as never[];
    expect(summarizeToolRun(steps)).toMatchObject({
      label: "2 项操作",
      failures: 1,
    });
  });
  it("labels all OpenPencil tools and groups consecutive design edits", () => {
    const names = [
      "list_documents",
      "create_document",
      "duplicate_document",
      "get_page_tree",
      "get_node",
      "find_nodes",
      "get_jsx",
      "render",
      "create_shape",
      "import_svg",
      "set_text",
      "set_font",
      "set_fill",
      "set_image_fill",
      "set_stroke",
      "set_radius",
      "set_effects",
      "set_layout",
      "update_node",
      "batch_update",
      "clone_nodes",
      "reparent_node",
      "delete_nodes",
      "boolean",
      "analyze_overlaps",
      "export_image",
    ];
    for (const name of names) {
      const config = getToolConfig(`design_${name}`);
      expect(config.label).toMatch(/^[\u3400-\u9fff]+$/);
      expect(config.icon).toBe("tool");
    }
    expect(getToolSummary("design_set_text", { text: "新海报\n第二行" })).toBe(
      "修改文案：新海报 第二行",
    );
    const steps = ["design_set_text", "design_set_fill"].map((toolName) => ({
      type: "tool" as const,
      status: "completed" as const,
      toolCallId: toolName,
      toolName,
      output: {},
    }));
    render(<AssistantActivity steps={steps} running={false} />);
    const group = screen.getByRole("button", { name: "编辑设计稿 × 2" });
    expect(group.textContent).not.toContain("design_");
  });
  it("keeps all media previews outside the activity disclosure", () => {
    const tools = [
      "generate_image",
      "generate_video",
      "image_search",
      "link_preview",
    ].map((toolName, index) => ({
      type: "tool" as const,
      toolCallId: toolName + index,
      toolName,
      status: "completed",
      output: {},
      input: {},
    }));
    render(<AssistantActivity steps={tools as never} running={false} />);
    expect(screen.queryByRole("button", { name: /4 项操作/ })).toBeNull();
    expect(
      screen.getByRole("button", { name: "(0/1) 图片生成结果待确认" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "(0/1) 视频生成结果待确认" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "搜索参考图 × 2" })).toBeTruthy();
    for (const name of tools.map((tool) => tool.toolName)) {
      const previews = screen.getAllByTestId(`media-${name}`);
      expect(previews).toHaveLength(1);
      expect(previews[0]?.closest("details")).toBeNull();
      expect(previews[0]?.closest("[hidden]")).toBeNull();
    }
  });
  it("keeps reasoning and separate tool groups in stream order", () => {
    const tool = (toolName: string, toolCallId: string) => ({
      type: "tool" as const,
      toolName,
      toolCallId,
      status: "completed",
      input: {},
      output: {},
      outputSummary: "已完成",
    });
    render(
      <AssistantActivity
        running={false}
        steps={
          [
            tool("web_search", "one"),
            { type: "thinking", thinking: "middle thought", durationMs: 1000 },
            tool("web_fetch", "two"),
          ] as never
        }
      />,
    );
    const first = screen.getByRole("button", { name: "网页搜索，已完成" });
    const thought = screen.getByLabelText("思考过程");
    const second = screen.getByRole("button", { name: "网页抓取，已完成" });
    expect(
      first.compareDocumentPosition(thought) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      thought.compareDocumentPosition(second) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    fireEvent.click(first);
    expect(first.getAttribute("aria-expanded")).toBe("true");
    expect(second.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(thought);
    expect(screen.getByText("middle thought")).toBeTruthy();
  });
  it("keeps reasoning content available with reduced motion", () => {
    const original = window.matchMedia;
    window.matchMedia = (() => ({
      matches: true,
      media: "(prefers-reduced-motion: reduce)",
      onchange: null,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() {
        return false;
      },
    })) as typeof window.matchMedia;
    render(
      <NativeChatReasoningRow
        text="reduced motion reasoning"
        durationMs={1000}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "思考过程" }) as HTMLElement,
    );
    expect(screen.getByText("reduced motion reasoning")).toBeTruthy();
    window.matchMedia = original;
  });
});
