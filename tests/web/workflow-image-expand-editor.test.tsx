import type { ImageModelInfo } from "@/lib/server-api";
import { imageActionAdapters } from "@/providers/addons";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { WorkflowCanvasContent } from "@zora/shared";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  canvas,
  getApi,
  getFlow,
  hasRunningHub,
  show,
} from "./workflow-canvas.fixtures";

const api = getApi();
const model = {
  id: "relay/images:edit",
  model: "edit",
  providerId: "relay",
  connectionId: "images",
  displayName: "Fixture Expand",
  provider: "relay",
  description: "fixture",
  imageCapabilities: {
    supportsEditMask: true,
    outputFormats: ["png"],
    qualities: [],
    resolutions: ["2k", "4k"],
    inputModes: ["image-to-image"],
    maxInputImages: 2,
    maxOutputs: 1,
  },
} satisfies ImageModelInfo;
const binding = {
  type: "model",
  connectionId: "relay/images",
  modelId: "edit",
} as const;
const findPanel = () => screen.getByRole("region", { name: "扩图面板" });
const button = (name: string) => screen.getByRole("button", { name });

let dimensions: { width: number; height: number };

beforeEach(() => {
  dimensions = { width: 800, height: 400 };
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1400);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(900);
  vi.stubGlobal(
    "Image",
    class {
      naturalWidth = dimensions.width;
      naturalHeight = dimensions.height;
      onload?: (() => void) | null;
      set src(_src: string) {
        queueMicrotask(() => this.onload?.());
      }
    },
  );
});
afterEach(() => vi.restoreAllMocks());

async function open() {
  fireEvent.click(button("扩图"));
  const panel = within(findPanel());
  await waitFor(() =>
    expect(panel.getByRole("radio", { name: "原始比例" })).toBeEnabled(),
  );
  return panel;
}

function pointer(element: HTMLElement, event: string, x: number, y: number) {
  element.setPointerCapture ??= vi.fn();
  const input = new MouseEvent(event, {
    clientX: x,
    clientY: y,
    button: 0,
    bubbles: true,
  });
  Object.defineProperty(input, "pointerId", { value: 1 });
  fireEvent(element, input);
}

it.each([-40, 890])(
  "keeps the expand panel anchored near the right edge at top %i",
  async (top) => {
    const detail = canvas();
    const source = detail.content.nodes.find(({ id }) => id === "generator");
    if (!source) throw new Error("Missing generator fixture");
    source.position = { x: 980, y: top - 100 };
    show(detail, [], {
      imageActions: { expand: binding },
      imageModels: [model],
    });
    await open();

    const panel = findPanel();
    expect(panel).toHaveStyle({
      left: "1392px",
      top: `${top}px`,
      width: "300px",
    });
    expect(panel.style.maxHeight).toBe("");
    expect(panel.parentElement).toHaveClass("overflow-hidden", "z-[25]");
    expect(button("图片素材").parentElement).toHaveClass("z-30");
    expect(panel.parentElement).toHaveStyle({ right: "600px" });
  },
);

it("uses each edge at the contained image scale, and keeps an unbound editor open through settings", async () => {
  show(canvas(), [], {
    imageActions: { repaint: binding },
    imageModels: [model],
  });
  const panel = await open();
  expect(panel.getByRole("button", { name: "生成" })).toBeDisabled();
  expect(panel.getByRole("heading", { name: "扩图改比例" })).toBeVisible();
  expect(panel.getAllByRole("radio")).toHaveLength(10);
  expect(panel.getByRole("radio", { name: "原始比例" })).toBeChecked();
  const group = within(panel.getByRole("group", { name: "预设分类" }));
  fireEvent.click(group.getByRole("button", { name: "社交媒体" }));
  expect(panel.getAllByRole("radio")).toHaveLength(5);
  fireEvent.click(panel.getByRole("radio", { name: "9:16 快拍" }));
  expect(panel.getByRole("radio", { name: "9:16 快拍" })).toBeChecked();
  fireEvent.click(group.getByRole("button", { name: "通用" }));
  fireEvent.click(panel.getByRole("radio", { name: "1:1" }));
  for (const [name, x, y, expected, release] of [
    ["向上扩图", 0, -50, "width: 400px; height: 450px", "pointerup"],
    ["向下扩图", 0, 50, "width: 400px; height: 500px", "pointercancel"],
    ["向左扩图", -50, 0, "width: 450px; height: 500px", "lostpointercapture"],
    ["向右扩图", 50, 0, "width: 500px; height: 500px", "pointerup"],
  ] as const) {
    const edge = button(name);
    pointer(edge, "pointerdown", 200, 200);
    pointer(edge, "pointermove", 200 + x, 200 + y);
    pointer(edge, release, 200 + x, 200 + y);
    expect(edge.parentElement).toHaveStyle(expected);
  }
  expect(panel.queryByRole("radio", { checked: true })).toBeNull();
  const boundary = findPanel().parentElement;
  fireEvent.click(panel.getByRole("button", { name: "未绑定来源 · 去设置" }));
  const dialog = screen.getByRole("dialog");
  expect(within(dialog).getByRole("button", { name: "扩图" })).toBeVisible();
  expect(boundary).not.toContainElement(dialog);
  fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(button("向右扩图").parentElement).toHaveStyle(
    "width: 500px; height: 500px",
  );
  fireEvent.keyDown(window, { key: "Escape", keyCode: 229 });
  expect(findPanel()).toBeVisible();
  fireEvent.click(panel.getByRole("button", { name: "关闭扩图" }));
  expect(screen.queryByRole("region", { name: "扩图面板" })).toBeNull();
});

it("resets the canvas to the original dimensions and clamps custom padding to 10:1", async () => {
  show(canvas(), [], {
    imageActions: { expand: binding },
    imageModels: [model],
  });
  const panel = await open();
  fireEvent.click(panel.getByRole("radio", { name: "1:1" }));
  fireEvent.click(panel.getByRole("radio", { name: "原始比例" }));
  expect(panel.getByText("拖动四边或选择其他比例以扩展画面。")).toBeVisible();
  expect(panel.getByRole("button", { name: "生成" })).toBeDisabled();
  const edge = button("向右扩图");
  pointer(edge, "pointerdown", 0, 0);
  pointer(edge, "pointermove", 10000, 0);
  expect(edge.parentElement).toHaveStyle("width: 2000px; height: 200px");
  expect(panel.queryByRole("alert")).toBeNull();
  expect(panel.getByRole("button", { name: "生成" })).toBeEnabled();
  fireEvent.click(panel.getByRole("button", { name: "取消" }));
  expect(screen.queryByRole("region", { name: "扩图面板" })).toBeNull();
});

it("shows social ratios before their descriptions and submits a large story preset", async () => {
  dimensions = { width: 2496, height: 1664 };
  show(canvas(), [], {
    imageActions: { expand: binding },
    imageModels: [model],
  });
  api.createImageRegionEditJob.mockResolvedValue({ job: { id: "expand-job" } });
  const panel = await open();
  fireEvent.click(panel.getByRole("button", { name: "社交媒体" }));
  expect(
    panel
      .getAllByRole("radio")
      .map((radio) => radio.closest("label")?.textContent),
  ).toEqual([
    "4:5帖子",
    "9:16快拍",
    "820:312封面照片",
    "1:1头像",
    "16:9封面图",
  ]);
  fireEvent.click(panel.getByRole("radio", { name: "9:16 快拍" }));
  expect(panel.queryByText(/2496\s*×\s*4438|4096px/)).toBeNull();
  expect(panel.queryByRole("alert")).toBeNull();
  const generate = panel.getByRole("button", { name: "生成" });
  expect(generate).toBeEnabled();
  await act(async () => fireEvent.click(generate));
  expect(api.createImageRegionEditJob).toHaveBeenCalledWith(
    "token",
    expect.objectContaining({
      expand: { left: 0, top: 1387, right: 0, bottom: 1387 },
      resolution: "2k",
    }),
  );
});

it.each(["model", "workflow", "app"] as const)(
  "creates a pre-sized non-destructive placeholder for %s",
  async (variant) => {
    const adapter = imageActionAdapters.find(
      ({ sourceType }) => sourceType === "runninghub",
    );
    if (variant !== "model" && !hasRunningHub)
      throw new Error("RunningHub fixture is unavailable");
    const submit = vi.fn().mockResolvedValue("expand-job");
    if (variant !== "model" && adapter)
      vi.spyOn(adapter, "prepare").mockResolvedValue({
        label: "Fixture Expand",
        submit,
      });
    api.createImageRegionEditJob.mockResolvedValue({
      job: { id: "expand-job" },
    });
    api.fetchJob.mockResolvedValue({
      job: {
        id: "expand-job",
        status: "queued",
        job_type: variant === "model" ? "image_generation" : "workflow_run",
      },
    });
    const detail = canvas();
    const original = detail.content.nodes[0];
    show(detail, [], {
      imageModels: [model],
      imageActions: {
        expand: variant === "model" ? binding : { type: "runninghub", variant },
      },
    });
    const panel = await open();
    await panel.findByText("Fixture Expand");
    if (variant === "model") {
      const clarity = within(panel.getByRole("group", { name: "扩图清晰度" }));
      expect(clarity.getByRole("button", { name: "2K" })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      fireEvent.click(clarity.getByRole("button", { name: "4K" }));
    } else {
      expect(
        panel.queryByRole("group", { name: "扩图清晰度" }),
      ).not.toBeInTheDocument();
    }
    fireEvent.click(panel.getByRole("radio", { name: "1:1" }));
    const note = panel.getByRole("textbox", { name: "提示词（选填）" });
    expect(note).toHaveAttribute("maxlength", "2000");
    if (variant !== "workflow")
      fireEvent.change(note, { target: { value: "  延伸海边  " } });
    fireEvent.keyDown(note, { key: "Enter", isComposing: true });
    fireEvent.keyDown(note, { key: "Enter", shiftKey: true });
    expect(panel.getByRole("button", { name: "生成" })).toBeEnabled();
    fireEvent.keyDown(note, { key: "Enter" });
    await waitFor(() =>
      expect(screen.queryByRole("region", { name: "扩图面板" })).toBeNull(),
    );
    const expand = { top: 200, bottom: 200, left: 0, right: 0 };
    const request = {
      imageAssetId: "asset-two",
      expand,
      note: variant === "workflow" ? "" : "延伸海边",
    };
    const result = getFlow().props.nodes?.find(
      ({ data }) => data.imageAction?.kind === "expand",
    );
    expect(result?.position.x).toBeGreaterThan(original?.position.x ?? 0);
    expect(result?.data).toMatchObject({
      aspectRatio: "800:800",
      status: "queued",
      imageAction: {
        ...request,
        resolution: variant === "model" ? "4k" : "2k",
      },
    });
    expect(getFlow().props.nodes?.[0]?.data).toMatchObject(
      original?.data ?? {},
    );
    if (variant === "model") {
      await waitFor(() =>
        expect(api.createImageRegionEditJob).toHaveBeenCalledWith(
          "token",
          expect.objectContaining({
            ...request,
            nodeId: result?.id,
            binding: {
              connectionId: binding.connectionId,
              modelId: binding.modelId,
            },
            operation: "expand",
            resolution: "4k",
            requestId: expect.any(String),
          }),
        ),
      );
    } else {
      await waitFor(() =>
        expect(submit).toHaveBeenCalledWith(
          expect.objectContaining({
            ...request,
            nodeId: result?.id,
            idempotencyKey: expect.any(String),
          }),
        ),
      );
    }
    expect(api.saveWorkflowCanvas.mock.calls[0]?.[2].nodes).toContainEqual(
      expect.objectContaining({ id: result?.id }),
    );
    expect(api.uploadFile).not.toHaveBeenCalled();
  },
);

it("keeps the padding and note when the global expand source changes", async () => {
  const { WorkflowCanvasView } = await import(
    "@/components/workflow/workflow-canvas"
  );
  const detail = canvas();
  const nextModel = {
    ...model,
    id: "relay/images:next",
    model: "next",
    displayName: "Next Expand",
    imageCapabilities: { ...model.imageCapabilities, resolutions: ["2k"] },
  };
  const nextBinding = { ...binding, modelId: nextModel.model };
  const imageModels = [model, nextModel];
  const view = show(detail, [], {
    imageModels,
    imageActions: { expand: binding },
  });
  const panel = await open();
  const clarity = within(panel.getByRole("group", { name: "扩图清晰度" }));
  fireEvent.click(clarity.getByRole("button", { name: "4K" }));
  expect(clarity.getByRole("button", { name: "4K" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  const note = panel.getByRole("textbox", { name: "提示词（选填）" });
  const edge = button("向右扩图");
  pointer(edge, "pointerdown", 200, 200);
  pointer(edge, "pointermove", 250, 200);
  pointer(edge, "pointerup", 250, 200);
  fireEvent.change(note, { target: { value: "保留扩图草稿" } });
  view.rerender(
    <WorkflowCanvasView
      canvas={detail}
      accessToken="token"
      projectName="Workflow"
      imageModels={imageModels}
      videoModels={[]}
      imageActions={{ expand: nextBinding }}
    />,
  );
  expect(await panel.findByText("Next Expand")).toBeVisible();
  expect(clarity.getByRole("button", { name: "2K" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(clarity.getByRole("button", { name: "4K" })).toBeDisabled();
  expect(clarity.getByRole("button", { name: "4K" })).toHaveAttribute(
    "title",
    "当前模型不支持 4K",
  );
  expect(edge.parentElement).toHaveStyle("width: 450px; height: 200px");
  expect(note).toHaveValue("保留扩图草稿");
  api.createImageRegionEditJob.mockResolvedValue({ job: { id: "expand-job" } });
  await act(async () =>
    fireEvent.click(panel.getByRole("button", { name: "生成" })),
  );
  expect(api.createImageRegionEditJob).toHaveBeenCalledWith(
    "token",
    expect.objectContaining({
      binding: {
        connectionId: nextBinding.connectionId,
        modelId: nextBinding.modelId,
      },
      expand: { left: 0, right: 100, top: 0, bottom: 0 },
      note: "保留扩图草稿",
      resolution: "2k",
    }),
  );
});

it.each([
  [400, "model"],
  [503, "model"],
  [400, "runninghub"],
  [503, "runninghub"],
] as const)(
  "applies the expand retry policy for HTTP %i on %s",
  async (status, sourceType) => {
    const isModel = sourceType === "model";
    const source = isModel
      ? binding
      : { type: "runninghub", variant: "workflow" };
    const key = isModel ? "requestId" : "runKey";
    const submit = vi.fn();
    const adapter = imageActionAdapters.find(
      (item) => item.sourceType === sourceType,
    );
    if (!isModel) {
      if (!adapter) throw new Error("RunningHub fixture is unavailable");
      vi.spyOn(adapter, "prepare").mockResolvedValue({
        label: "Fixture Expand",
        submit,
      });
    }
    const request = isModel ? api.createImageRegionEditJob : submit;
    request.mockRejectedValueOnce(
      Object.assign(new Error("请求失败"), { status }),
    );
    request.mockResolvedValue(
      isModel ? { job: { id: "expand-job" } } : "expand-job",
    );
    show(canvas(), [], {
      imageModels: [model],
      imageActions: { expand: source },
    });
    const panel = await open();
    await panel.findByText("Fixture Expand");
    if (isModel) fireEvent.click(panel.getByRole("button", { name: "4K" }));
    fireEvent.click(panel.getByRole("radio", { name: "1:1" }));
    // Do not advance the 1.5s autosave debounce when checking the immediate write.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await act(async () =>
      fireEvent.click(panel.getByRole("button", { name: "生成" })),
    );
    const queued: WorkflowCanvasContent =
      api.saveWorkflowCanvas.mock.calls[0]?.[2];
    const firstRun = queued.nodes.find(
      ({ data }) => data.imageAction?.kind === "expand",
    );
    const firstKey = firstRun?.data.imageAction?.[key];
    expect(firstKey).toEqual(expect.any(String));
    const failed = getFlow().props.nodes?.find(({ id }) => id === firstRun?.id);
    expect(failed?.data.status).toBe("failed");
    if (status === 400) {
      expect(failed?.data.imageAction).not.toHaveProperty(key);
      expect(failed?.data.imageAction).not.toHaveProperty("source");
      expect(api.saveWorkflowCanvas).toHaveBeenCalledTimes(2);
      const saved: WorkflowCanvasContent =
        api.saveWorkflowCanvas.mock.calls[1]?.[2];
      const savedFailure = saved.nodes.find(({ id }) => id === firstRun?.id);
      expect(savedFailure?.data.status).toBe("failed");
      expect(savedFailure?.data.imageAction).not.toHaveProperty(key);
      expect(savedFailure?.data.imageAction).not.toHaveProperty("source");
    } else {
      expect(failed?.data.imageAction).toMatchObject({
        [key]: firstKey,
        source,
      });
      expect(api.saveWorkflowCanvas).toHaveBeenCalledTimes(1);
    }
    await act(async () => fireEvent.click(button("重试")));
    expect(request).toHaveBeenCalledTimes(2);
    if (isModel) {
      expect(request).toHaveBeenNthCalledWith(
        1,
        "token",
        expect.objectContaining({ resolution: "4k" }),
      );
      expect(request).toHaveBeenNthCalledWith(
        2,
        "token",
        expect.objectContaining({ resolution: "4k" }),
      );
    }
    const results = getFlow().props.nodes?.filter(
      ({ data }) => data.imageAction?.kind === "expand",
    );
    expect(results).toHaveLength(1);
    expect(results?.[0]).toMatchObject({
      id: firstRun?.id,
      data: { jobId: "expand-job" },
    });
    const retryKey = results?.[0]?.data.imageAction?.[key];
    expect(retryKey).toEqual(expect.any(String));
    if (status === 400) expect(retryKey).not.toBe(firstKey);
    else expect(retryKey).toBe(firstKey);
  },
);
