import { ChatMessage } from "@/components/chat-message";
import { projectTurnBlocks } from "@/components/chat/turn-timeline-model";
import type { Message } from "@/hooks/use-chat-sessions";
import { useChatStream } from "@/hooks/use-chat-stream";
// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { timelineReplays } from "../fixtures/agent-timeline/replays";
describe.each(Object.entries(timelineReplays))(
  "%s synthetic replay",
  (_agent, events) => {
    it("replays one completed tool and keeps interleaved text visible", () => {
      let messages: Message[] = [
        { id: "m", role: "assistant", contentBlocks: [] },
      ];
      const hook = renderHook(() =>
        useChatStream((_session, update) => {
          messages = update(messages);
        }),
      );
      act(() => {
        for (const event of events)
          hook.result.current.applyStreamEvent(event, "m", "s");
      });
      expect(messages[0]?.contentBlocks).toMatchObject([
        { type: "text", text: "开始。" },
        {
          type: "tool",
          status: "completed",
          input: { source: "synthetic", task: "example" },
        },
        { type: "text", text: "结果。" },
      ]);
      const projection = projectTurnBlocks(
        messages[0]?.contentBlocks ?? [],
        false,
      );
      expect(projection.topology).toBe("contiguous");
      expect(projection.canAutoCollapse).toBe(true);
    });
  },
);

it("keeps silent receipts out of the trace and excludes user reference images", () => {
  const result = projectTurnBlocks(
    [
      { type: "text", text: "回答" },
      {
        type: "tool",
        toolCallId: "memory",
        toolName: "remember_fact",
        status: "completed",
      },
    ],
    false,
  );
  expect(result.hasTrace).toBe(false);
  expect(result.deliveries).toEqual([]);
});

it("waits for both clocks and does not collapse partial or canceled delivery", () => {
  const text = { type: "text" as const, text: "回复完成" };
  const pending = {
    type: "tool" as const,
    toolCallId: "image",
    toolName: "generate_image",
    status: "completed" as const,
    output: { jobId: "j", jobPending: true },
  };
  expect(projectTurnBlocks([pending, text], false).outcome).toBe(
    "pending_media",
  );
  expect(projectTurnBlocks([pending, text], false).canAutoCollapse).toBe(false);
  const done = {
    ...pending,
    output: { jobId: "j", jobPending: false },
    artifacts: [
      {
        type: "image" as const,
        url: "/synthetic.png",
        mimeType: "image/png",
        width: 10,
        height: 10,
        assetId: "a",
      },
    ],
  };
  expect(projectTurnBlocks([done, text], true).canAutoCollapse).toBe(false);
  expect(projectTurnBlocks([done, text], false).canAutoCollapse).toBe(true);
  expect(
    projectTurnBlocks(
      [
        done,
        { ...pending, toolCallId: "failed", output: { error: "failed" } },
        text,
      ],
      false,
    ).outcome,
  ).toBe("partial");
  expect(
    projectTurnBlocks([done, text], false, { status: "canceled" })
      .canAutoCollapse,
  ).toBe(false);
  expect(
    projectTurnBlocks([done, { ...done, toolCallId: "again" }, text], false)
      .deliveries,
  ).toHaveLength(1);
  const jobOnly = {
    ...done,
    artifacts: [
      {
        type: "image" as const,
        url: "/synthetic.png",
        mimeType: "image/png",
        width: 10,
        height: 10,
      },
    ],
  };
  expect(
    projectTurnBlocks(
      [jobOnly, { ...jobOnly, toolCallId: "duplicate" }, text],
      false,
    ).deliveries,
  ).toHaveLength(1);
  expect(
    projectTurnBlocks(
      [{ ...pending, toolCallId: "placeholder" }, jobOnly, text],
      false,
    ).deliveries,
  ).toHaveLength(1);
  const artifactJobOnly = {
    ...jobOnly,
    output: {},
    artifacts: [
      {
        type: "image" as const,
        url: "/synthetic.png",
        mimeType: "image/png",
        width: 10,
        height: 10,
        jobId: "j",
      },
    ],
  };
  const reconciled = projectTurnBlocks(
    [{ ...pending, toolCallId: "placeholder" }, artifactJobOnly, text],
    false,
  );
  expect(reconciled.deliveries).toHaveLength(1);
  expect(reconciled.pendingMediaCount).toBe(0);
  expect(reconciled.canAutoCollapse).toBe(true);
});

it("moves only short narration before the last working tool into one ordered trace", () => {
  const tool = {
    type: "tool" as const,
    toolCallId: "t",
    toolName: "bash",
    status: "completed" as const,
  };
  const blocks = [
    { type: "text" as const, text: "先检查一下。" },
    tool,
    { type: "text" as const, text: "再处理。" },
    { ...tool, toolCallId: "t2" },
    { type: "text" as const, text: "最终结果" },
  ];
  const result = projectTurnBlocks(blocks, false);
  const trace = result.nodes.find((node) => node.kind === "trace");
  expect(
    trace?.kind === "trace" && trace.steps.map((step) => step.type),
  ).toEqual(["text", "tool", "text", "tool"]);
  expect(
    result.nodes.filter((node) => node.kind === "persistent"),
  ).toMatchObject([{ block: { text: "最终结果" } }]);
  expect(result.canAutoCollapse).toBe(true);
});

it.each([
  "长".repeat(201),
  "```ts\nconst x = 1\n```",
  "# 标题",
  "- 列表",
  "| a | b |",
])("keeps substantial or structured text outside the trace", (text) => {
  const result = projectTurnBlocks(
    [
      { type: "text", text },
      { type: "tool", toolName: "bash", toolCallId: "t", status: "completed" },
      { type: "text", text: "结果" },
    ],
    false,
  );
  expect(
    result.nodes.some(
      (node) =>
        node.kind === "persistent" &&
        node.block.type === "text" &&
        node.block.text === text,
    ),
  ).toBe(true);
});

it("does not hide narration or auto-collapse without a final delivery", () => {
  const result = projectTurnBlocks(
    [
      { type: "text", text: "开始检查" },
      { type: "tool", toolName: "bash", toolCallId: "t", status: "completed" },
    ],
    false,
  );
  expect(result.canAutoCollapse).toBe(false);
  expect(
    result.nodes.some(
      (node) =>
        node.kind === "persistent" &&
        node.block.type === "text" &&
        node.block.text === "开始检查",
    ),
  ).toBe(true);
});

it("collapses short narration in the single header and restores it in order", () => {
  const assistantRole = "assistant" as const;
  const tool = {
    type: "tool" as const,
    toolCallId: "t",
    toolName: "bash",
    status: "completed" as const,
  };
  const view = render(
    <ChatMessage
      role={assistantRole}
      contentBlocks={[
        { type: "text", text: "先检查一下" },
        tool,
        { type: "text", text: "再次检查" },
        { ...tool, toolCallId: "t2" },
        { type: "text", text: "最终结果" },
      ]}
    />,
  );
  const header = screen.getByRole("button", { name: /已完成/ });
  expect(header.getAttribute("aria-expanded")).toBe("false");
  expect(screen.getByText("最终结果")).toBeTruthy();
  const text = screen.getByText("先检查一下");
  expect(text.closest('[aria-hidden="true"]')).toBeTruthy();
  fireEvent.click(header);
  expect(header.getAttribute("aria-expanded")).toBe("true");
  expect(text.closest('[aria-hidden="true"]')).toBeNull();
  expect(view.container.textContent?.indexOf("先检查一下")).toBeLessThan(
    view.container.textContent?.indexOf("再次检查") ?? 0,
  );
  expect(screen.queryByText(/项过程 ›/)).toBeNull();
  cleanup();
});

it("waits for the media clock and preserves a manual reopening", () => {
  const role = "assistant" as const;
  const pending = {
    type: "tool" as const,
    toolCallId: "media",
    toolName: "generate_image",
    status: "completed" as const,
    output: { jobId: "job", jobPending: true },
  };
  const final = { type: "text" as const, text: "已提交" };
  const done = {
    ...pending,
    output: { jobId: "job", jobPending: false },
    artifacts: [
      {
        type: "image" as const,
        assetId: "asset",
        url: "/image.png",
        mimeType: "image/png",
        width: 10,
        height: 10,
      },
    ],
  };
  const view = render(
    <ChatMessage role={role} contentBlocks={[pending, final]} />,
  );
  expect(
    screen
      .getByRole("button", { name: /回复已完成/ })
      .getAttribute("aria-expanded"),
  ).toBe("true");
  view.rerender(<ChatMessage role={role} contentBlocks={[done, final]} />);
  const header = screen.getByRole("button", { name: /已完成/ });
  expect(header.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(header);
  view.rerender(
    <ChatMessage role={role} contentBlocks={[done, { ...final }]} />,
  );
  expect(header.getAttribute("aria-expanded")).toBe("true");
  cleanup();
});

it("keeps nested details open when the turn is closed and reopened", () => {
  const role = "assistant" as const;
  const blocks = [
    {
      type: "tool" as const,
      toolCallId: "t",
      toolName: "web_search",
      status: "completed" as const,
      input: { query: "example" },
      output: { results: [] },
    },
    { type: "text" as const, text: "结果" },
  ];
  render(<ChatMessage role={role} contentBlocks={blocks} isStreaming />);
  const header = screen.getByRole("button", { name: /任务响应中/ });
  const line = screen.getByRole("button", { name: /网页搜索：example/ });
  fireEvent.click(line);
  expect(line.getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(header);
  fireEvent.click(header);
  expect(line.getAttribute("aria-expanded")).toBe("true");
  cleanup();
});

it("shows a non-destructive message when an artifact canvas node is missing", async () => {
  const { ChatCanvasActionsProvider } = await import(
    "@/components/chat/chat-canvas-actions-context"
  );
  const { ImageArtifactCard } = await import(
    "@/components/chat/tool-media-preview"
  );
  const { vi } = await import("vitest");
  const focus = vi.fn(() => false);
  render(
    <ChatCanvasActionsProvider
      value={{
        sessionId: "s",
        toolMessageIds: new Map(),
        onFocusCanvasNode: focus,
      }}
    >
      <ImageArtifactCard
        artifact={{
          type: "image",
          url: "/image.png",
          mimeType: "image/png",
          width: 10,
          height: 10,
          canvasNodeId: "missing",
        }}
        cardTitle="作品"
        aspectRatio="1:1"
        hasDetails={false}
        expanded={false}
        detailsId="details"
        onOpenPanel={() => {}}
      />
    </ChatCanvasActionsProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "定位到画布" }));
  expect(focus).toHaveBeenCalledWith("missing");
  expect(screen.getByText("当前画布未找到该作品节点")).toBeTruthy();
  cleanup();
});

it("keeps failed tools open and redacts a persistent error", () => {
  const role = "assistant" as const;
  const { container } = render(
    <ChatMessage
      role={role}
      contentBlocks={[
        {
          type: "tool",
          toolCallId: "t",
          toolName: "unknown_tool",
          status: "completed",
          output: { error: "Bearer private-token /Users/example/secret" },
        },
        { type: "text", text: "<img src=x onerror=alert(1)>" },
      ]}
    />,
  );
  expect(
    screen
      .getByRole("button", { name: /部分完成/ })
      .getAttribute("aria-expanded"),
  ).toBe("true");
  expect(container.textContent).not.toContain("private-token");
  expect(container.textContent).not.toContain("/Users/example/secret");
  expect(container.querySelector('img[src="x"]')).toBeNull();
  cleanup();
});

it("does not treat an artifact-free finished generation as successful", () => {
  const result = projectTurnBlocks(
    [
      {
        type: "tool",
        toolCallId: "t",
        toolName: "generate_image",
        status: "completed",
        output: { jobPending: false },
      },
      { type: "text", text: "已提交" },
    ],
    false,
  );
  expect(result.outcome).toBe("partial");
  expect(result.canAutoCollapse).toBe(false);
});

it("retains a late result and labels it after cancellation", () => {
  const role = "assistant" as const;
  render(
    <ChatMessage
      role={role}
      activityMeta={{ status: "canceled" }}
      contentBlocks={[
        {
          type: "tool",
          toolCallId: "late",
          toolName: "generate_image",
          status: "completed",
          output: { jobStatus: "succeeded", jobPending: false },
          outputSummary: "生成完成（取消后到达）",
          artifacts: [
            {
              type: "image",
              url: "/late.png",
              mimeType: "image/png",
              width: 10,
              height: 10,
            },
          ],
        },
        { type: "text", text: "已停止生成。" },
      ]}
    />,
  );
  expect(
    screen
      .getByRole("button", { name: /已停止/ })
      .getAttribute("aria-expanded"),
  ).toBe("true");
  expect(screen.getByText("取消后到达")).toBeTruthy();
  expect(screen.getByRole("img", { name: "Generated image" })).toBeTruthy();
  cleanup();
});

it("keeps an explicitly final short text outside the trace", () => {
  const finalText = {
    type: "text" as const,
    text: "确认结果",
    phase: "final" as const,
  };
  const result = projectTurnBlocks(
    [
      finalText,
      { type: "tool", toolName: "bash", toolCallId: "t", status: "completed" },
      { type: "text", text: "完成" },
    ],
    false,
  );
  expect(
    result.nodes.some(
      (node) => node.kind === "persistent" && node.block === finalText,
    ),
  ).toBe(true);
});

it("keeps reasoning disclosures distinct and stable when narration moves into the trace", () => {
  const role = "assistant" as const;
  const blocks = [
    { type: "text" as const, text: "先检查" },
    { type: "thinking" as const, thinking: "第一段", startedAt: 1000 },
    {
      type: "tool" as const,
      toolName: "bash",
      toolCallId: "t",
      status: "completed" as const,
    },
    { type: "thinking" as const, thinking: "第二段", startedAt: 1000 },
    {
      type: "tool" as const,
      toolName: "bash",
      toolCallId: "t2",
      status: "completed" as const,
    },
  ];
  const view = render(
    <ChatMessage role={role} isStreaming contentBlocks={blocks} />,
  );
  const reasoning = screen.getAllByRole("button", { name: "思考过程" });
  fireEvent.click(reasoning[1] as HTMLElement);
  expect(reasoning[0]?.getAttribute("aria-expanded")).toBe("false");
  expect(reasoning[1]?.getAttribute("aria-expanded")).toBe("true");
  view.rerender(
    <ChatMessage
      role={role}
      contentBlocks={[...blocks, { type: "text", text: "最终答复" }]}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /已完成/ }));
  const restored = screen.getAllByRole("button", { name: "思考过程" });
  expect(restored[0]?.getAttribute("aria-expanded")).toBe("false");
  expect(restored[1]?.getAttribute("aria-expanded")).toBe("true");
  cleanup();
});

it("keeps phased streaming and reloaded history projections aligned", async () => {
  const { messageListResponseSchema, normalizeStreamEvent } = await import(
    "@zora/shared"
  );
  let messages: Message[] = [{ id: "m", role: "assistant", contentBlocks: [] }];
  const hook = renderHook(() =>
    useChatStream((_session, update) => {
      messages = update(messages);
    }),
  );
  const base = { runId: "run", timestamp: "2026-01-01T00:00:00.000Z" };
  act(() => {
    for (const input of [
      { ...base, type: "message.delta", messageId: "progress", delta: "准备" },
      {
        ...base,
        type: "message.phase",
        messageId: "progress",
        phase: "progress",
      },
      {
        ...base,
        type: "message.delta",
        messageId: "final",
        delta: "完成",
        phase: "final",
      },
    ]) {
      const event = normalizeStreamEvent(input);
      if (event) hook.result.current.applyStreamEvent(event, "m", "s");
    }
  });
  const blocks = messages[0]?.contentBlocks ?? [];
  const history = messageListResponseSchema.parse({
    messages: [
      {
        id: "m",
        role: "assistant",
        content: "准备完成",
        contentBlocks: blocks,
        createdAt: base.timestamp,
      },
    ],
  });
  expect(blocks).toEqual([
    {
      type: "text",
      text: "准备",
      phase: "progress",
      sourceMessageId: "progress",
    },
    { type: "text", text: "完成", phase: "final", sourceMessageId: "final" },
  ]);
  expect(
    projectTurnBlocks(history.messages[0]?.contentBlocks ?? [], false),
  ).toEqual(projectTurnBlocks(blocks, false));
  expect(
    projectTurnBlocks(
      [
        { type: "text", text: "准备" },
        { type: "text", text: "完成" },
      ],
      false,
    ).nodes,
  ).toHaveLength(2);
});

it("shows suggestions only on the latest settled delivered message", () => {
  const blocks: Message["contentBlocks"] = [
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
    { type: "text", text: "完成" },
    {
      type: "tool",
      toolName: "suggest_next_steps",
      toolCallId: "suggest",
      status: "completed",
      output: {
        suggestions: [
          { id: "sug-1", label: "调整光线", prompt: "请调整画面光线" },
        ],
      },
    },
  ];
  const apply = vi.fn();
  const role = "assistant" as const;
  const view = render(
    <ChatMessage
      role={role}
      contentBlocks={blocks}
      isLatest
      onApplySuggestion={apply}
    />,
  );
  for (const status of ["canceled", "failed"] as const) {
    view.rerender(
      <ChatMessage
        role={role}
        contentBlocks={blocks}
        isLatest
        activityMeta={{ status }}
        onApplySuggestion={apply}
      />,
    );
    expect(screen.queryByRole("button", { name: "调整光线" })).toBeNull();
  }
  view.rerender(
    <ChatMessage
      role={role}
      contentBlocks={blocks}
      isLatest
      onApplySuggestion={apply}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "调整光线" }));
  expect(apply).toHaveBeenCalledWith("请调整画面光线");
  expect(view.container.textContent).not.toContain('"suggestions"');
  view.rerender(
    <ChatMessage
      role={role}
      contentBlocks={blocks}
      onApplySuggestion={apply}
    />,
  );
  expect(screen.queryByRole("button", { name: "调整光线" })).toBeNull();
  cleanup();
});

it("preserves substantial prose and tool order when the trace is interleaved", () => {
  const result = projectTurnBlocks(
    [
      { type: "text", text: "# 正文一" },
      {
        type: "tool",
        toolName: "bash",
        toolCallId: "one",
        status: "completed",
      },
      { type: "text", text: "# 正文二" },
      {
        type: "tool",
        toolName: "bash",
        toolCallId: "two",
        status: "completed",
      },
      { type: "text", text: "结果" },
    ],
    false,
  );
  expect(result.topology).toBe("interleaved");
  expect(
    result.nodes.map((node) =>
      node.kind === "persistent" && node.block.type === "text"
        ? node.block.text
        : node.kind === "trace"
          ? (node.steps[0] as { toolCallId: string }).toolCallId
          : "error",
    ),
  ).toEqual(["# 正文一", "one", "# 正文二", "two", "结果"]);
});

it("recognizes reference images as delivery but does not collapse empty search results", () => {
  const search = {
    type: "tool" as const,
    toolName: "image_search",
    toolCallId: "search",
    status: "completed" as const,
    output: {
      query: "font",
      summary: "results",
      images: [
        {
          id: "one",
          title: "Reference",
          imageUrl: "https://example.test/image.png",
          proxyToken: "token",
        },
      ],
    },
  };
  const text = { type: "text" as const, text: "先搜索参考图" };
  const withImages = projectTurnBlocks([text, search], false);
  expect(withImages.canAutoCollapse).toBe(true);
  const empty = projectTurnBlocks(
    [text, { ...search, output: { ...search.output, images: [] } }],
    false,
  );
  expect(empty.canAutoCollapse).toBe(false);
  expect(
    empty.nodes.some(
      (node) =>
        node.kind === "persistent" &&
        node.block.type === "text" &&
        node.block.text === text.text,
    ),
  ).toBe(true);
});

it.each([
  ["completed", "已完成 · 9 秒"],
  ["canceled", "已停止 · 9 秒"],
  ["failed", "处理失败 · 9 秒"],
] as const)("renders one status and duration for %s", (status, label) => {
  const role = "assistant" as const;
  render(
    <ChatMessage
      role={role}
      activityMeta={{ status, durationMs: 9000 }}
      contentBlocks={[
        {
          type: "tool",
          toolName: "bash",
          toolCallId: "t",
          status: "completed",
        },
        { type: "text", text: "完成" },
      ]}
    />,
  );
  expect(screen.getByRole("button", { name: label })).toBeTruthy();
  cleanup();
});

it("renders the running status without a second timer", () => {
  const role = "assistant" as const;
  render(
    <ChatMessage
      role={role}
      isStreaming
      startTime={Date.now() - 5000}
      contentBlocks={[
        { type: "tool", toolName: "bash", toolCallId: "t", status: "running" },
      ]}
    />,
  );
  expect(screen.getByRole("button", { name: "任务响应中…" })).toBeTruthy();
  cleanup();
});

const reference: Message["contentBlocks"][number] = {
  type: "tool",
  toolCallId: "reference",
  toolName: "view_images",
  status: "completed",
  outputSummary: "Viewed 2/2 images",
};
const task = {
  type: "tool",
  toolCallId: "media",
  toolName: "generate_image",
  input: { prompt: "米白底蓝字与红色手绘点缀" },
} as const;
const image = {
  type: "image",
  url: "/result.png",
  mimeType: "image/png",
  width: 640,
  height: 360,
} as const;

it("keeps the running trace open until delivery and replays the media disclosure independently", () => {
  const role = "assistant" as const;
  const thinking = {
    type: "thinking",
    thinking: "查看手写笔触",
    startedAt: 0,
  } as const;
  const view = render(
    <ChatMessage role={role} isStreaming contentBlocks={[thinking]} />,
  );
  const active = screen.getByRole("button", { name: "任务响应中…" });
  expect(screen.getByLabelText("思考过程").textContent).toBe("思考中…");
  const steps: Message["contentBlocks"] = [
    { ...thinking, durationMs: 2300 },
    { type: "text", phase: "progress", text: "我先看一下参考图。" },
    reference,
    {
      type: "tool",
      toolCallId: "search-1",
      toolName: "project_search",
      status: "completed",
      input: { query: "草图" },
    },
    {
      type: "tool",
      toolCallId: "search-2",
      toolName: "glob",
      status: "completed",
      input: { pattern: "*.png" },
    },
    { type: "text", phase: "progress", text: "我会沿用这套配色生成一版。" },
  ];
  view.rerender(
    <ChatMessage
      role={role}
      isStreaming
      contentBlocks={[...steps, { ...task, status: "running" }]}
    />,
  );
  expect(active.getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByLabelText("思考过程").textContent).toBe("思考完成 · 2 秒");
  expect(
    screen.getByRole("button", { name: "已查看参考图 · 2 张" }),
  ).toBeTruthy();
  const searchGroup = screen.getByRole("button", { name: "搜索项目 × 2" });
  fireEvent.click(searchGroup);
  expect(screen.getByText(/草图/)).toBeTruthy();
  expect(screen.getByText(/\*\.png/)).toBeTruthy();
  const waiting = view.container.querySelectorAll("[data-media-trace-pending]");
  expect(waiting).toHaveLength(1);
  expect(waiting[0]?.textContent).not.toContain("%");
  expect(screen.getAllByText(/正在生成图片/)).toHaveLength(2); // trace placeholder and stage text

  const delivered: Message["contentBlocks"] = [
    ...steps,
    { ...task, status: "completed", artifacts: [image] },
    { type: "text", text: "图已生成。", phase: "final" },
  ];
  view.rerender(
    <ChatMessage role={role} isStreaming contentBlocks={delivered} />,
  );
  expect(active.getAttribute("aria-expanded")).toBe("true");
  expect(
    screen
      .getByRole("button", { name: "(1/1) 图片生成完成" })
      .getAttribute("aria-expanded"),
  ).toBe("false");
  view.rerender(<ChatMessage role={role} contentBlocks={delivered} />);
  const header = screen.getByRole("button", { name: /^已完成/ });
  expect(header.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(header);
  const media = screen.getByRole("button", { name: "(1/1) 图片生成完成" });
  expect(view.container.querySelector("[data-media-trace-card]")).toBeNull();
  fireEvent.click(media);
  expect(screen.getByText("将生成以下图片（1）")).toBeTruthy();
  fireEvent.click(header);
  fireEvent.click(header);
  expect(media.getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByText("将生成以下图片（1）")).toBeTruthy();
  expect(screen.queryByText(/已加载技能/)).toBeNull();
  cleanup();
});

it("preserves the first media failure and objective tool labels during a retry without narration", () => {
  const role = "assistant" as const;
  const failed: Message["contentBlocks"] = [
    reference,
    {
      ...task,
      toolCallId: "first-attempt",
      status: "completed",
      output: { error: "上游超时" },
    },
  ];
  const view = render(
    <ChatMessage
      role={role}
      isStreaming
      contentBlocks={[...failed, { ...task, status: "running" }]}
    />,
  );
  expect(
    screen.getByRole("button", { name: "已查看参考图 · 2 张" }),
  ).toBeTruthy();
  const first = screen.getByRole("button", { name: "(0/1) 图片生成失败" });
  fireEvent.click(first);
  expect(screen.getAllByText("上游超时").length).toBeGreaterThan(0);
  expect(
    view.container.querySelectorAll("[data-media-trace-pending]"),
  ).toHaveLength(1);
  view.rerender(
    <ChatMessage
      role={role}
      contentBlocks={[
        ...failed,
        { ...task, status: "completed", artifacts: [image] },
        { type: "text", phase: "final", text: "第二次生成成功。" },
      ]}
    />,
  );
  expect(
    screen
      .getByRole("button", { name: /^部分完成/ })
      .getAttribute("aria-expanded"),
  ).toBe("true");
  expect(first.getAttribute("aria-expanded")).toBe("true");
  expect(
    screen
      .getByRole("button", { name: "(1/1) 图片生成完成" })
      .getAttribute("aria-expanded"),
  ).toBe("false");
  cleanup();
});

it("shows one thumbnail and prompt per delivered image in a consecutive generation group", () => {
  const view = render(
    <ChatMessage
      role={"assistant" as const}
      contentBlocks={[
        { ...task, status: "completed", artifacts: [image] },
        {
          ...task,
          toolCallId: "second-image",
          status: "completed",
          input: { prompt: "改为上下错落构图" },
          artifacts: [{ ...image, url: "/second.png" }],
        },
        { type: "text", phase: "final", text: "两张图已生成。" },
      ]}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /^已完成/ }));
  fireEvent.click(screen.getByRole("button", { name: "(2/2) 图片生成完成" }));
  const card = view.container.querySelector("[data-media-trace-card]");
  expect(card?.querySelectorAll("img")).toHaveLength(2);
  expect(card?.querySelectorAll("summary")).toHaveLength(2);
  expect(card?.textContent).toContain("米白底蓝字与红色手绘点缀");
  expect(card?.textContent).toContain("改为上下错落构图");
  cleanup();
});

it("preserves adjacent unphased live text from different model responses", () => {
  let messages: Message[] = [{ id: "m", role: "assistant", contentBlocks: [] }];
  const hook = renderHook(() =>
    useChatStream((_session, update) => {
      messages = update(messages);
    }),
  );
  const base = { runId: "run", timestamp: "2026-01-01T00:00:00.000Z" };
  act(() => {
    hook.result.current.applyStreamEvent(
      { ...base, type: "message.delta", messageId: "a", delta: "先" },
      "m",
      "s",
    );
    hook.result.current.applyStreamEvent(
      { ...base, type: "message.delta", messageId: "a", delta: "看图。" },
      "m",
      "s",
    );
    hook.result.current.applyStreamEvent(
      { ...base, type: "message.delta", messageId: "b", delta: "再生图。" },
      "m",
      "s",
    );
    hook.result.current.applyStreamEvent(
      { ...base, type: "message.phase", messageId: "a", phase: "progress" },
      "m",
      "s",
    );
  });
  expect(messages[0]?.contentBlocks).toEqual([
    { type: "text", sourceMessageId: "a", text: "先看图。", phase: "progress" },
    { type: "text", sourceMessageId: "b", text: "再生图。" },
  ]);
  cleanup();
});
