import "@testing-library/jest-dom/vitest";
import assert from "node:assert/strict";
import { TextReferencePreviewDialog } from "@/components/workflow/nodes/text-reference-preview-dialog";
import type { WorkflowNode } from "@/components/workflow/types";
import {
  getWorkflowImageItems,
  selectedWorkflowImageIds,
} from "@/components/workflow/utils/canvas-images";
import { duplicateSelection } from "@/components/workflow/utils/history";
import {
  resolveOrderedNodeReferences,
  resolveOrderedNodeTextReferences,
} from "@/components/workflow/utils/reference-order";
import { serializeGraph } from "@/components/workflow/utils/serialization";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  resolveImageCapabilitiesForProtocol,
  workflowCanvasContentSchema,
} from "@zora/shared";
import { expect, it, vi } from "vitest";
import { workflowCanvasFixture } from "./helpers/workflow-canvas-state";
import { deferred, getApi, getFlow, show } from "./workflow-canvas.fixtures";

const api = getApi();
const flow = getFlow();
const imageModel = {
  id: "relay:gpt-image-1.5",
  model: "gpt-image-1.5",
  provider: "relay",
  displayName: "Image",
  description: "",
  protocol: "openai-image",
  imageCapabilities: resolveImageCapabilitiesForProtocol(
    "gpt-image-1.5",
    "openai",
  ),
};

function detail(imageCount = 0) {
  return workflowCanvasFixture(
    {},
    {
      nodes: [
        {
          id: "a",
          type: "text",
          position: { x: 0, y: 0 },
          data: { label: "Style", text: "Precise" },
        },
        {
          id: "b",
          type: "text",
          position: { x: 0, y: 0 },
          data: { label: "Script", text: "# Sunrise\n\nFull script" },
        },
        {
          id: "empty",
          type: "text",
          position: { x: 0, y: 0 },
          data: { label: "Empty", text: "" },
        },
        {
          id: "target",
          type: "image-generator",
          position: { x: 200, y: 100 },
          data: {
            label: "Target",
            prompt: "",
            model: imageModel.id,
            referenceTextOrder: ["edge:b", "edge:a", "edge:empty"],
          },
        },
        ...Array.from({ length: imageCount }, (_, i) => ({
          id: `image-${i}`,
          type: "image-input",
          position: { x: 0, y: 0 },
          data: { label: `Image ${i}`, assetId: `asset-${i}` },
        })),
      ],
      edges: [
        ...["a", "b", "empty"].map((id) => ({
          id,
          source: id,
          target: "target",
          sourceHandle: "text",
          targetHandle: "image",
        })),
        ...Array.from({ length: imageCount }, (_, i) => ({
          id: `image-${i}`,
          source: `image-${i}`,
          target: "target",
          sourceHandle: "image",
          targetHandle: "image",
        })),
      ],
    },
  );
}

it("previews full Markdown, reorders with keyboard, removes edges and restores reference order on undo", async () => {
  show(detail(), [], { imageModels: [imageModel] });
  act(() =>
    flow.props.onNodesChange?.([
      { id: "target", type: "select", selected: true },
    ]),
  );
  const strip = screen.getByRole("list", { name: "参考文本" });
  expect(
    [...strip.children].map((item) => item.getAttribute("data-attachment-id")),
  ).toEqual(["edge:b", "edge:a", "edge:empty"]);
  expect(within(strip).getByText("空")).toBeInTheDocument();
  fireEvent.click(within(strip).getByRole("button", { name: "预览 Script" }));
  const preview = await screen.findByRole("dialog", { name: "Script" });
  expect(
    within(preview).getByRole("heading", { name: "Sunrise" }),
  ).toBeInTheDocument();
  expect(within(preview).getByText("Full script")).toBeInTheDocument();
  fireEvent.click(within(preview).getByRole("button", { name: "Close" }));
  await waitFor(() => expect(preview).not.toBeInTheDocument());
  fireEvent.keyDown(strip.children[0] as Element, {
    key: "ArrowRight",
    altKey: true,
  });
  expect(
    flow.props.nodes?.find(({ id }) => id === "target")?.data
      .referenceTextOrder,
  ).toEqual(["edge:a", "edge:b", "edge:empty"]);
  fireEvent.click(within(strip).getByRole("button", { name: "移除 Style" }));
  expect(flow.props.edges?.some(({ id }) => id === "a")).toBe(false);
  expect(
    flow.props.nodes?.find(({ id }) => id === "target")?.data
      .referenceTextOrder,
  ).toEqual(["edge:b", "edge:empty"]);
  fireEvent.keyDown(window, { key: "z", metaKey: true });
  expect(flow.props.edges?.some(({ id }) => id === "a")).toBe(true);
  expect(
    flow.props.nodes?.find(({ id }) => id === "target")?.data
      .referenceTextOrder,
  ).toEqual(["edge:b", "edge:a", "edge:empty"]);
});

it("submits an empty downstream prompt from ordered text without treating it as an image", async () => {
  api.createImageGenerationJob.mockResolvedValue({
    job: { id: "job", status: "queued" },
  });
  show(detail(), [], { imageModels: [imageModel] });
  act(() =>
    flow.props.onNodesChange?.([
      { id: "target", type: "select", selected: true },
    ]),
  );
  const generate = screen.getByRole("button", { name: "生成图片" });
  expect(generate).toBeEnabled();
  fireEvent.click(generate);
  await waitFor(() =>
    expect(api.createImageGenerationJob).toHaveBeenCalledOnce(),
  );
  expect(api.createImageGenerationJob.mock.calls[0]?.[1]).toMatchObject({
    prompt: "# Sunrise\n\nFull script\n\nPrecise",
    node_id: "target",
  });
  expect(api.createImageGenerationJob.mock.calls[0]?.[1]).not.toHaveProperty(
    "input_images",
  );
  expect(flow.props.nodes?.find(({ id }) => id === "target")?.data.prompt).toBe(
    "",
  );
});

it("uploads to a two-image model with three existing text edges, including a legacy handle", async () => {
  const canvas = detail();
  const legacy = canvas.content.edges.find(({ id }) => id === "a");
  assert(legacy);
  legacy.sourceHandle = "image";
  show(canvas, [], {
    imageModels: [
      {
        ...imageModel,
        imageCapabilities: {
          ...imageModel.imageCapabilities,
          maxInputImages: 2,
        },
      },
    ],
  });
  const input = document.querySelector(
    '[data-generator-composer="image"] input[type="file"]',
  );
  assert(input);
  for (const id of ["new-1", "new-2"]) {
    expect(screen.getByRole("button", { name: "上传参考图" })).toBeEnabled();
    api.uploadFile.mockResolvedValueOnce({ asset: { id } });
    await act(async () =>
      fireEvent.change(input, {
        target: {
          files: [new File(["image"], `${id}.png`, { type: "image/png" })],
        },
      }),
    );
  }
  expect(screen.getByRole("list", { name: "参考文本" }).children).toHaveLength(
    3,
  );
  expect(screen.getByRole("list", { name: "参考图片" }).children).toHaveLength(
    2,
  );
  expect(flow.props.edges).toHaveLength(5);
  expect(screen.getByRole("button", { name: "上传参考图" })).toBeDisabled();
  fireEvent.change(input, {
    target: {
      files: [new File(["image"], "extra.png", { type: "image/png" })],
    },
  });
  expect(api.uploadFile).toHaveBeenCalledTimes(2);
});

it("builds the effective image prompt from the edited text and edge set after persistence waits", async () => {
  api.createImageGenerationJob.mockResolvedValue({
    job: { id: "job", status: "queued" },
  });
  const save = deferred<{ version: number }>();
  api.saveWorkflowCanvas.mockReturnValueOnce(save.promise);
  show(detail(), [], { imageModels: [imageModel] });
  fireEvent.click(screen.getByRole("button", { name: "生成图片" }));
  await waitFor(() => expect(api.saveWorkflowCanvas).toHaveBeenCalledOnce());
  expect(api.createImageGenerationJob).not.toHaveBeenCalled();
  const body = screen
    .getByRole("region", { name: "a" })
    .querySelector("[data-text-node-content]");
  assert(body);
  fireEvent.doubleClick(body);
  const edit = screen.getByRole("textbox", { name: "编辑 Markdown 正文" });
  fireEvent.change(edit, { target: { value: "Updated style" } });
  fireEvent.blur(edit);
  act(() => flow.props.onEdgesChange?.([{ id: "b", type: "remove" }]));
  await act(async () => save.resolve({ version: 2 }));
  await waitFor(() =>
    expect(api.createImageGenerationJob).toHaveBeenCalledOnce(),
  );
  expect(api.createImageGenerationJob.mock.calls[0]?.[1]).toMatchObject({
    node_id: "target",
    prompt: "Updated style",
  });
  expect(api.createImageGenerationJob.mock.calls[0]?.[1]).not.toHaveProperty(
    "input_images",
  );
});

it("connects text to video, fills both image slots and submits ordered text plus the first and last frames", async () => {
  const canvas = detail();
  const target = canvas.content.nodes.find(({ id }) => id === "target");
  assert(target);
  target.type = "video-generator";
  target.data.model = "video-model";
  canvas.content.nodes.push({
    id: "extra",
    type: "image-input",
    position: { x: 0, y: 0 },
    data: { label: "Extra frame", assetId: "extra-asset" },
  });
  const initialEdges = canvas.content.edges;
  canvas.content.edges = [];
  api.createVideoGenerationJob.mockResolvedValue({
    job: { id: "video-job", status: "queued" },
  });
  show(canvas, [
    {
      id: "video-model",
      displayName: "Video",
      description: "",
      provider: "test",
      capabilities: {
        textToVideo: true,
        imageToVideo: true,
        videoToVideo: false,
        audio: false,
      },
      limits: {
        maxDuration: 4,
        allowedDurations: [4],
        defaultDuration: 4,
        maxResolution: "720p",
        maxInputImages: 2,
      },
    },
  ]);
  for (const id of ["b", "a", "empty"]) {
    const connection = initialEdges.find(({ source }) => source === id);
    assert(connection);
    const link = { ...connection, sourceHandle: "text", targetHandle: "image" };
    expect(flow.props.isValidConnection?.(link)).toBe(true);
    act(() => flow.props.onConnect?.(link));
  }
  const composer = document.querySelector('[data-generator-composer="video"]');
  assert(composer instanceof HTMLElement);
  for (const [slotLabel, assetId] of [
    ["首帧", "first"],
    ["尾帧", "last"],
  ] as const) {
    const button = within(composer).getByRole("button", { name: slotLabel });
    expect(button).toBeEnabled();
    const input = button.previousElementSibling;
    assert(input instanceof HTMLInputElement);
    api.uploadFile.mockResolvedValueOnce({ asset: { id: assetId } });
    await act(async () =>
      fireEvent.change(input, {
        target: {
          files: [new File(["frame"], `${assetId}.png`, { type: "image/png" })],
        },
      }),
    );
  }
  expect(
    within(composer).getByRole("list", { name: "参考文本" }).children,
  ).toHaveLength(3);
  act(() =>
    flow.props.onConnect?.({
      source: "extra",
      target: "target",
      sourceHandle: "image",
      targetHandle: "image",
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: "生成视频" }));
  await waitFor(() =>
    expect(
      screen
        .getAllByRole("alert")
        .some((alert) =>
          alert.textContent?.includes("当前模型最多支持 2 张参考图片"),
        ),
    ).toBe(true),
  );
  expect(api.createVideoGenerationJob).not.toHaveBeenCalled();
  const extraEdge = flow.props.edges?.find(({ source }) => source === "extra");
  assert(extraEdge);
  act(() => flow.props.onEdgesChange?.([{ id: extraEdge.id, type: "remove" }]));
  const loadedImages = ["first", "last"].map(
    (assetId) =>
      `data:image/png;base64,${btoa(`http://localhost:3001/assets/${assetId}`)}`,
  );
  fireEvent.click(screen.getByRole("button", { name: "生成视频" }));
  await waitFor(() =>
    expect(api.createVideoGenerationJob).toHaveBeenCalledWith(
      "token",
      expect.objectContaining({
        node_id: "target",
        model: "video-model",
        prompt: "# Sunrise\n\nFull script\n\nPrecise",
        input_images: loadedImages,
        duration: 4,
      }),
    ),
  );
  expect(api.getAssetUrl.mock.calls).toEqual([
    ["token", "first"],
    ["token", "last"],
  ]);
});

it("resets copy feedback after the latest click and clears timers on content change and unmount", async () => {
  vi.useFakeTimers();
  const writes = vi.fn().mockResolvedValue(undefined);
  const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: writes },
  });
  const reference = {
    key: "edge:a",
    edgeId: "a",
    nodeId: "a",
    label: "Script",
    text: "Old",
    summary: "Old",
  };
  const renderDialog = (text: string) => (
    <TextReferencePreviewDialog
      reference={{ ...reference, text }}
      onClose={() => {}}
    />
  );
  const view = render(renderDialog("Old"));
  try {
    const copy = async (name: string) => {
      await act(async () =>
        fireEvent.click(screen.getByRole("button", { name })),
      );
    };
    const tick = (ms: number) => act(() => vi.advanceTimersByTime(ms));
    await copy("复制全文");
    tick(1000);
    await copy("已复制");
    tick(500);
    expect(screen.getByRole("button", { name: "已复制" })).toBeInTheDocument();
    tick(1000);
    expect(
      screen.getByRole("button", { name: "复制全文" }),
    ).toBeInTheDocument();
    const delayed = deferred<void>();
    writes.mockReturnValueOnce(delayed.promise);
    await copy("复制全文");
    view.rerender(renderDialog("Updated"));
    await act(async () => delayed.resolve());
    expect(
      screen.getByRole("button", { name: "复制全文" }),
    ).toBeInTheDocument();
    const clear = vi.spyOn(window, "clearTimeout");
    try {
      await copy("复制全文");
      expect(writes.mock.calls.map(([text]) => text)).toEqual([
        "Old",
        "Old",
        "Old",
        "Updated",
      ]);
      const clearCount = clear.mock.calls.length;
      view.unmount();
      expect(clear.mock.calls.slice(clearCount)).toContainEqual([
        expect.anything(),
      ]);
      tick(1500);
    } finally {
      clear.mockRestore();
    }
  } finally {
    if (original) Object.defineProperty(navigator, "clipboard", original);
    else Reflect.deleteProperty(navigator, "clipboard");
  }
});

it("keeps fourteen images and text references in independent quotas at the real connection entry point", () => {
  const content = detail(14);
  content.content.nodes.push({
    id: "new",
    type: "text",
    position: { x: 0, y: 0 },
    data: { label: "New", text: "" },
  });
  content.content.nodes.push({
    id: "extra",
    type: "image-input",
    position: { x: 0, y: 0 },
    data: { label: "Extra", assetId: "extra" },
  });
  show(content, [], { imageModels: [imageModel] });
  act(() =>
    flow.props.onNodesChange?.([
      { id: "target", type: "select", selected: true },
    ]),
  );
  expect(screen.getByRole("list", { name: "参考图片" }).children).toHaveLength(
    14,
  );
  expect(screen.getByRole("list", { name: "参考文本" }).children).toHaveLength(
    3,
  );
  const valid = flow.props.isValidConnection;
  assert(valid);
  expect(
    valid({
      source: "new",
      target: "target",
      sourceHandle: "text",
      targetHandle: "image",
    }),
  ).toBe(true);
  expect(
    valid({
      source: "extra",
      target: "target",
      sourceHandle: "image",
      targetHandle: "image",
    }),
  ).toBe(false);
  expect(
    valid({
      source: "new",
      target: "a",
      sourceHandle: "text",
      targetHandle: "input",
    }),
  ).toBe(true);
  expect(
    valid({
      source: "a",
      target: "target",
      sourceHandle: "text",
      targetHandle: "image",
    }),
  ).toBe(false);
  const node = flow.props.nodes?.find(({ id }) => id === "target");
  assert(node);
  expect(
    resolveOrderedNodeReferences(
      node,
      flow.props.nodes ?? [],
      flow.props.edges ?? [],
    ),
  ).toHaveLength(14);
  expect(
    resolveOrderedNodeTextReferences(
      "target",
      flow.props.nodes ?? [],
      flow.props.edges ?? [],
    ),
  ).toHaveLength(3);
});

it("duplicates both reference orders, preserves handles in serialization and cleans deleted upstream text references", async () => {
  const canvas = detail(1);
  const graph = {
    nodes: canvas.content.nodes.map((node) => ({
      ...node,
      selected: true,
    })) as WorkflowNode[],
    edges: canvas.content.edges.map((edge) => ({
      ...edge,
      sourceHandle: edge.sourceHandle ?? null,
      targetHandle: edge.targetHandle ?? null,
    })),
  };
  const target = graph.nodes.find(({ id }) => id === "target");
  assert(target);
  target.data.referenceImageOrder = ["edge:image-0"];
  const cloned = duplicateSelection(graph);
  const clone = cloned.nodes.find(
    (node) => node.id !== "target" && node.type === "image-generator",
  );
  assert(clone);
  expect(
    resolveOrderedNodeTextReferences(clone.id, cloned.nodes, cloned.edges).map(
      ({ text }) => text,
    ),
  ).toEqual(["# Sunrise\n\nFull script", "Precise", ""]);
  expect(clone.data.referenceImageOrder).toHaveLength(1);
  expect(clone.data.referenceImageOrder).not.toEqual(
    target.data.referenceImageOrder,
  );
  const serialized = serializeGraph(cloned.nodes, cloned.edges, {
    x: 0,
    y: 0,
    zoom: 1,
  });
  expect(workflowCanvasContentSchema.parse(serialized)).toMatchObject(
    serialized,
  );
  expect(
    serialized.edges.filter(({ sourceHandle }) => sourceHandle === "text"),
  ).toHaveLength(6);
  expect(
    getWorkflowImageItems(graph.nodes.filter(({ type }) => type === "text")),
  ).toEqual([]);
  expect(
    selectedWorkflowImageIds(
      graph.nodes.filter(({ type }) => type === "text"),
      graph.edges,
    ),
  ).toEqual([]);
  show(canvas, [], { imageModels: [imageModel] });
  act(() => flow.props.onNodesChange?.([{ type: "remove", id: "b" }]));
  expect(flow.props.edges?.some(({ source }) => source === "b")).toBe(false);
  expect(
    flow.props.nodes?.find(({ id }) => id === "target")?.data
      .referenceTextOrder,
  ).toEqual(["edge:a", "edge:empty"]);
});
