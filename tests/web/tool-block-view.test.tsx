// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ToolBlock } from "@zora/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ToolBlockView } from "@/components/chat/tool-block-view";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const command: ToolBlock = {
  type: "tool",
  toolCallId: "execute-1",
  toolName: "execute",
  status: "completed",
  input: { command: "pip install package" },
  outputSummary:
    "WARNING: Consider adding this directory to PATH.\n[Command succeeded with exit code 0]",
};

describe("compact tool calls", () => {
  it("renders a Codex native image artifact with its model and canvas metadata", async () => {
    render(
      <ToolBlockView
        block={{
          type: "tool",
          toolCallId: "native",
          toolName: "generate_image",
          status: "completed",
          input: { title: "Codex 原生生图" },
          outputSummary: "Codex 原生生图",
          output: {
            assetId: "asset",
            canvasNodeId: "node",
            source: "Codex CLI",
            revisedPrompt: "a cat in the garden",
            generationDetails: {
              version: 1,
              medium: "image",
              preferenceMode: "auto",
              modelSource: "agent_auto",
              model: "codex/native-image",
              modelDisplayName: "Codex 原生生图",
              submission: "submitted",
              effective: {},
              task: { inputImageCount: 0, hasInputVideo: false },
            },
          },
          artifacts: [
            {
              type: "image",
              assetId: "asset",
              canvasNodeId: "node",
              url: "http://localhost/image",
              mimeType: "image/png",
              width: 5,
              height: 3,
              title: "Codex 原生生图",
            },
          ],
        }}
      />,
    );
    expect(
      screen.getByRole("img", { name: "Codex 原生生图" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "View Codex 原生生图" }),
    ).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: /生成图片.*已完成/ }),
    );
    expect(screen.getByText("Codex CLI")).toBeInTheDocument();
    expect(screen.getByText("a cat in the garden")).toBeInTheDocument();
    expect(screen.getByText("已上画布")).toBeInTheDocument();
    expect(screen.getByText("image/png")).toBeInTheDocument();
  });
  it("shows an unconfirmed job result without a running spinner or success status", () => {
    render(
      <ToolBlockView
        block={{
          ...command,
          toolName: "generate_image",
          input: { prompt: "forest" },
          output: { jobStatus: "unconfirmed", jobPending: false },
          outputSummary:
            "暂未确认生成结果，同步已暂停，请刷新画布查看。https://fixture.invalid/signed-private-url",
        }}
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent("暂未确认生成结果");
    expect(screen.getByRole("status")).not.toHaveTextContent(
      "signed-private-url",
    );
    expect(
      screen.getByRole("button", { name: "生成图片：forest，结果待确认" }),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("图片生成中")).not.toBeInTheDocument();
  });

  it("stops the spinner on completion and uses neutral tool text for failures without status badges", () => {
    const { container, rerender } = render(
      <ToolBlockView
        block={{ ...command, toolName: "read_file", status: "running" }}
      />,
    );
    expect(screen.getByRole("button")).toHaveAttribute("aria-busy", "true");
    expect(
      container.querySelector(".animate-spin, .motion-safe\\:animate-spin"),
    ).toBeInTheDocument();
    rerender(<ToolBlockView block={{ ...command, toolName: "read_file" }} />);
    expect(screen.getByRole("button")).toHaveAttribute("aria-busy", "false");
    expect(
      container.querySelector(
        ".lucide-loader-circle, .lucide-check, .lucide-x",
      ),
    ).toBeNull();
    expect(screen.queryByText("只读")).not.toBeInTheDocument();
    expect(screen.getByRole("button")).not.toHaveClass("text-destructive");
    rerender(
      <ToolBlockView
        block={{ ...command, output: { error: "Connection refused" } }}
      />,
    );
    expect(screen.getByRole("button", { name: /失败/ })).toHaveClass(
      "text-muted-foreground",
    );
    expect(container.querySelector(".lucide-wrench")).toBeInTheDocument();
    expect(container.querySelector(".lucide-check, .lucide-x")).toBeNull();
  });
  it("hides logs by default and toggles complete details with the keyboard", async () => {
    const user = userEvent.setup();
    const longCommand = `python script.py --prompt ${"x".repeat(300)}`;
    render(
      <ToolBlockView block={{ ...command, input: { command: longCommand } }} />,
    );

    const toggle = screen.getByRole("button", {
      name: `执行命令：${longCommand}，已完成`,
    });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText(/WARNING/)).not.toBeInTheDocument();
    await user.tab();
    await user.keyboard("{Enter}");

    const details = screen.getByRole("region", { name: "执行命令详情" });
    expect(toggle).toHaveAttribute("aria-controls", details.id);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(details).toHaveTextContent(longCommand);
    expect(details.querySelector("pre")?.textContent).toBe(
      command.outputSummary,
    );
    await user.keyboard(" ");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("region")).not.toBeInTheDocument();
  });

  it.each([
    [
      "read_file",
      { file_path: "/workspace/reference.txt" },
      "读取文件：reference.txt",
    ],
    [
      "generate_image",
      { prompt: "a quiet\nforest" },
      "生成图片：a quiet forest",
    ],
    ["project_search", { query: "brand colors" }, "搜索项目：brand colors"],
    ["list_images", { query: "红色海报" }, "列出画布图片：红色海报"],
    [
      "view_images",
      { imageRefs: ["canvas:one", "asset:two"] },
      "查看图片：2 张",
    ],
    ["custom_tool", { command: { unexpected: true } }, "Custom Tool"],
  ])("summarizes %s from its input", (toolName, input, summary) => {
    render(<ToolBlockView block={{ ...command, toolName, input }} />);
    expect(
      screen.getByRole("button", { name: `${summary}，已完成` }),
    ).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText(/WARNING/)).not.toBeInTheDocument();
  });

  it.each([
    { output: { error: "Connection refused" } },
    { output: { success: false } },
    { output: { exitCode: 1 } },
    { output: { exit_code: 2 } },
    { outputSummary: "[Command failed with exit code 1]" },
    { outputSummary: "处理失败：连接已断开" },
  ])(
    "marks failed results without treating warnings as failure: %j",
    (result) => {
      render(<ToolBlockView block={{ ...command, ...result }} />);
      expect(
        screen.getByRole("button", {
          name: "执行命令：pip install package，失败",
        }),
      ).toHaveAttribute("aria-expanded", "false");
    },
  );

  it("keeps an open call expanded as its running result completes", async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <ToolBlockView
        block={{ ...command, status: "running", outputSummary: undefined }}
      />,
    );
    await user.click(
      screen.getByRole("button", {
        name: "执行命令：pip install package，运行中",
      }),
    );
    rerender(
      <ToolBlockView
        block={{
          ...command,
          output: { stdout: "Installed package", exitCode: 0 },
        }}
      />,
    );
    expect(
      screen.getByRole("button", {
        name: "执行命令：pip install package，已完成",
      }),
    ).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("region")).toHaveTextContent("Installed package");
  });

  it("allows summary-only results to expand and disables empty calls", async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <ToolBlockView block={{ ...command, input: undefined }} />,
    );
    await user.click(screen.getByRole("button", { name: "执行命令，已完成" }));
    expect(screen.getByRole("region")).toHaveTextContent(/Command succeeded/);
    rerender(
      <ToolBlockView
        block={{
          type: "tool",
          toolCallId: "empty",
          toolName: "think",
          status: "completed",
        }}
      />,
    );
    expect(screen.getByRole("button")).toBeDisabled();
    expect(screen.queryByRole("region")).not.toBeInTheDocument();
  });

  it("preserves generated images while opening their details inline", async () => {
    const user = userEvent.setup();
    render(
      <ToolBlockView
        block={{
          type: "tool",
          toolCallId: "image",
          toolName: "generate_image",
          status: "completed",
          artifacts: [
            {
              type: "image",
              url: "https://example.com/generated.png",
              title: "Forest",
              mimeType: "image/png",
              width: 2048,
              height: 2048,
            },
          ],
        }}
      />,
    );
    expect(screen.getByRole("img", { name: "Forest" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "View Forest" }));
    const panel = screen.getByRole("region", { name: "生成图片详情" });
    expect(panel.querySelector("img")).toBeNull();
    expect(screen.getByRole("img", { name: "Forest" })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Download image" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "生成图片，已完成" }),
    ).toHaveAttribute("aria-expanded", "true");
  });

  it("closes image details from the same card when rendered outside the timeline", async () => {
    const user = userEvent.setup();
    render(
      <ToolBlockView
        showSummary={false}
        block={{
          type: "tool",
          toolCallId: "image-outside-timeline",
          toolName: "generate_image",
          status: "completed",
          artifacts: [
            {
              type: "image",
              url: "https://example.com/image.png",
              mimeType: "image/png",
              width: 200,
              height: 200,
            },
          ],
        }}
      />,
    );
    const toggle = screen.getByRole("button", { name: "查看详情" });
    await user.click(toggle);
    expect(toggle).toHaveAccessibleName("收起详情");
    const region = screen.getByRole("region", { name: "生成图片详情" });
    expect(toggle).toHaveAttribute("aria-controls", region.id);
    await user.click(toggle);
    expect(toggle).toHaveAccessibleName("查看详情");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(region).not.toBeInTheDocument();
  });
});

it("shows safe historical media details and does not infer missing preferences", async () => {
  localStorage.setItem(
    "zora:image-model-preference",
    JSON.stringify({
      mode: "manual",
      models: ["other-global-model"],
      params: { aspectRatio: "9:16" },
    }),
  );
  const user = userEvent.setup();
  const legacy: ToolBlock = {
    ...command,
    toolName: "generate_image",
    input: {
      title: "A title",
      prompt: "Cloud\nView https://redact.test/p?token=secret-value",
      inputImages: ["data:image/png;base64,REFERENCE"],
      quality: "high",
      apiKey: "secret-value",
      connectionId: "private-connection",
    },
    output: {
      jobId: "private-job",
      imageUrl: "https://redact.test/signed",
      providerMetadata: { secret: "secret-value" },
    },
  };
  const { rerender } = render(<ToolBlockView block={legacy} />);
  await user.click(screen.getByRole("button"));
  const panel = screen.getByRole("region");
  expect(panel).toHaveTextContent("任务输入");
  expect(panel).toHaveTextContent("参考图：1 张");
  expect(panel).toHaveTextContent("偏好模式未记录模型未记录");
  expect(panel).toHaveTextContent("质量高");
  expect(panel).not.toHaveTextContent(
    /9:16|other-global-model|token|secret|private-|data:image|https:\/\/|REFERENCE|providerMetadata|jobId/,
  );
  rerender(
    <ToolBlockView
      block={{
        ...legacy,
        output: {
          ...legacy.output,
          generationDetails: {
            version: 1,
            medium: "image",
            preferenceMode: "manual",
            modelSource: "manual_preference",
            model: "nano",
            submission: "not_submitted",
            selected: { outputFormat: "gif" },
            effective: {},
            task: { inputImageCount: 1, hasInputVideo: false },
          },
        },
      }}
    />,
  );
  expect(panel).toHaveTextContent("输出格式未提交（偏好选择：GIF）");
  expect(panel).not.toHaveTextContent("质量高");
  localStorage.clear();
});

it.each([
  {
    selected: "auto",
    effective: "1:1",
    submission: "submitted",
    label: "1:1（偏好选择：自动）",
  },
  {
    selected: "auto",
    effective: "16:9",
    submission: "submitted",
    label: "16:9（偏好选择：自动）",
  },
  { selected: "2:3", effective: "2:3", submission: "submitted", label: "2:3" },
  {
    selected: "auto",
    effective: "auto",
    submission: "queued",
    label: "自动 · 供应商最终值未知",
  },
  {
    selected: undefined,
    effective: "auto",
    submission: "submitted",
    label: "自动 · 供应商最终值未知",
  },
  {
    selected: "auto",
    effective: undefined,
    submission: "not_submitted",
    label: "未提交（偏好选择：自动）",
  },
  {
    selected: "auto",
    effective: undefined,
    submission: "submitted",
    label: "不适用或未生效（偏好选择：自动）",
  },
])(
  "renders the historical ratio $label independently of current preferences",
  async ({ selected, effective, submission, label }) => {
    const key = "zora:image-model-preference";
    const savedBlock: ToolBlock = {
      ...imageBlock,
      input: { title: "Study", prompt: "Keep the original framing" },
      output: {
        generationDetails: {
          version: 1,
          medium: "image",
          preferenceMode: selected ? "manual" : "auto",
          modelSource: selected ? "manual_preference" : "agent_auto",
          model: "image-model",
          submission,
          ...(selected ? { selected: { aspectRatio: selected } } : {}),
          effective: effective ? { aspectRatio: effective } : {},
          task: { inputImageCount: 1, hasInputVideo: false },
        },
      },
    };
    const user = userEvent.setup();
    for (const aspectRatio of ["auto", "9:16"]) {
      localStorage.setItem(
        key,
        JSON.stringify({
          mode: "manual",
          models: ["image-model"],
          params: { aspectRatio },
        }),
      );
      const view = render(
        <ToolBlockView block={JSON.parse(JSON.stringify(savedBlock))} />,
      );
      await user.click(screen.getByRole("button"));
      const panel = screen.getByRole("region");
      expect(panel).toHaveTextContent(`宽高比${label}`);
      if (selected === effective)
        expect(panel).not.toHaveTextContent("偏好选择：");
      expect(panel).not.toHaveTextContent("9:16");
      view.unmount();
    }
    localStorage.removeItem(key);
  },
);

const imageBlock: ToolBlock = {
  type: "tool",
  toolCallId: "image-details",
  toolName: "generate_image",
  status: "completed",
};
const longPrompt = `First line\n${"Fine brushwork. ".repeat(600)}\nLast line.`;

it.each(["flat", "legacy-json", "legacy-object"])(
  "shows the complete %s image prompt, task inputs and safe output",
  async (shape) => {
    const input = {
      title: "[Study] River painting\nEvening edition",
      prompt: longPrompt,
      inputImages: ["asset:private-ref"],
      quality: "high",
      apiKey: "private-key",
    };
    render(
      <ToolBlockView
        showPreview={false}
        block={{
          ...imageBlock,
          input:
            shape === "flat"
              ? input
              : {
                  input:
                    shape === "legacy-json" ? JSON.stringify(input) : input,
                },
          outputSummary: "Image ready.",
          output: {
            summary: "Image ready.",
            canvasInsertError: "Canvas unavailable: canvas:private-node",
            width: 800,
            height: 1200,
            assetId: "private-asset",
            providerMetadata: { secret: "private-meta" },
          },
        }}
      />,
    );
    await userEvent.setup().click(screen.getByRole("button"));
    const panel = screen.getByRole("region");
    expect(within(panel).getByText(/First line/).textContent).toBe(longPrompt);
    expect(within(panel).getByText(/River painting/).textContent).toBe(
      input.title,
    );
    expect(panel).toHaveTextContent("参考图：1 张");
    expect(panel).toHaveTextContent("质量高");
    expect(within(panel).getAllByText("Image ready.")).toHaveLength(1);
    expect(panel).toHaveTextContent("Canvas unavailable: [已隐藏]");
    expect(panel).toHaveTextContent("800 × 1200");
    expect(panel).not.toHaveTextContent(/private-|providerMetadata/);
  },
);

it.each([
  {
    status: "running" as const,
    output: { jobStatus: "running" },
    label: "运行中",
  },
  {
    status: "completed" as const,
    output: { error: "Image failed: Bearer synthetic-credential" },
    label: "失败",
  },
])(
  "keeps readable image details while $label",
  async ({ status, output, label }) => {
    render(
      <ToolBlockView
        block={{
          ...imageBlock,
          status,
          input: { title: "Synthetic task", prompt: "Paint the river." },
          output,
          outputSummary:
            "Processing image: https://fixture.invalid/signed-private-url",
        }}
      />,
    );
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: new RegExp(label) }));
    const panel = screen.getByRole("region");
    expect(panel).toHaveTextContent("Paint the river.");
    expect(panel).toHaveTextContent("Processing image: [已隐藏]");
    if (status === "completed")
      expect(panel).toHaveTextContent("Image failed: [已隐藏]");
    expect(document.body).not.toHaveTextContent(
      /signed-private-url|synthetic-credential/,
    );
  },
);

it("uses a saved title without inventing an absent prompt or showing raw output", async () => {
  render(
    <ToolBlockView
      block={{
        ...imageBlock,
        input: { input: "{invalid JSON" },
        output: { title: "Recovered title", prompt: "not-a-recorded-prompt" },
        outputSummary: '{"providerMetadata":"private-raw-output"}',
      }}
    />,
  );
  await userEvent.setup().click(screen.getByRole("button"));
  const panel = screen.getByRole("region");
  expect(panel).toHaveTextContent("Recovered title");
  expect(panel).not.toHaveTextContent(
    /invalid JSON|recorded-prompt|private-raw-output|输出结果/,
  );
});

it.each(["view_images", "generate_video"])(
  "keeps the inner image preview for %s",
  async (toolName) => {
    render(
      <ToolBlockView
        block={{
          ...imageBlock,
          toolName,
          artifacts: [
            {
              type: "image",
              url: "/fixture.png",
              mimeType: "image/png",
              width: 2,
              height: 3,
              title: "Other tool image",
            },
          ],
        }}
      />,
    );
    await userEvent.setup().click(screen.getByRole("button"));
    expect(
      within(screen.getByRole("region")).getByRole("button", {
        name: "Other tool image",
      }),
    ).toBeInTheDocument();
  },
);

it.each([
  {
    toolName: "image_search",
    input: { query: "coast" },
    output: { query: "coast" },
    summary: "搜索参考图：coast",
  },
  {
    toolName: "link_preview",
    input: { url: "https://gallery.example/" },
    output: {
      url: "https://gallery.example/",
      kind: "webpage",
      title: "Gallery",
    },
    summary: "链接预览：https://gallery.example/",
  },
])(
  "shows a compact $toolName skeleton and replaces it with the reference strip",
  ({ toolName, input, output, summary }) => {
    const block = { ...command, toolName, input };
    const { rerender } = render(
      <ToolBlockView block={{ ...block, status: "running" }} />,
    );
    expect(screen.getByLabelText("正在加载参考图")).toBeVisible();
    expect(
      screen.getByRole("button", { name: `${summary}，运行中` }),
    ).toBeVisible();
    rerender(
      <ToolBlockView
        block={{
          ...block,
          output: {
            ...output,
            summary: "Reference found",
            images: [
              {
                id: "image",
                title: "Coast",
                imageUrl: "https://gallery.example/coast.png",
                proxyToken: "signed",
              },
            ],
          },
        }}
      />,
    );
    expect(screen.queryByLabelText("正在加载参考图")).toBeNull();
    expect(screen.getByAltText("Coast")).toHaveAttribute(
      "src",
      expect.stringContaining(
        "/api/web-images/proxy?token=signed&variant=thumb",
      ),
    );
  },
);

it("shows generated video controls and a download link", () => {
  const { container } = render(
    <ToolBlockView
      block={{
        type: "tool",
        toolCallId: "video",
        toolName: "generate_video",
        status: "completed",
        artifacts: [
          {
            type: "video",
            url: "https://example.com/video.mp4",
            mimeType: "video/mp4",
            width: 1280,
            height: 720,
            title: "作品",
          },
        ],
      }}
    />,
  );
  expect(container.querySelector("video")).toHaveAttribute("controls");
  expect(container.querySelector("video")).toHaveAttribute("playsinline");
  expect(screen.getByText("作品")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "下载视频" })).toBeInTheDocument();
});
