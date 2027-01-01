import { useImageAction } from "@/components/workflow/hooks/use-image-action";
import type { WorkflowGraph } from "@/components/workflow/hooks/use-workflow-graph";
import { useWorkflowRecovery } from "@/components/workflow/hooks/use-workflow-recovery";
import { LayerDecompositionPanel } from "@/components/workflow/layer-frame/layer-decomposition-panel";
import { containsCenter } from "@/components/workflow/layer-frame/layer-frame-geometry";
import { LayerFrameNode } from "@/components/workflow/layer-frame/layer-frame-node";
import { useLayerDecomposition } from "@/components/workflow/layer-frame/use-layer-decomposition";
import { useLayerFrameComposite } from "@/components/workflow/layer-frame/use-layer-frame-composite";
import { useLayerFrameDnd } from "@/components/workflow/layer-frame/use-layer-frame-dnd";
import { ImageRegionEditor } from "@/components/workflow/nodes/image-region-editor";
import type {
  WorkflowCanvasContextValue,
  WorkflowCanvasProps,
} from "@/components/workflow/types";
import type { WorkflowNode } from "@/components/workflow/types";
import { SelectedGenerationComposer } from "@/components/workflow/utils/node-registry";
import { useSelectionTools } from "@/components/workflow/utils/selection-tools";
import { WorkflowCanvasContext } from "@/components/workflow/workflow-context";
import { type ImageModelInfo, compositeLayerFrameApi } from "@/lib/server-api";
import {
  act,
  fireEvent,
  render,
  renderHook,
  waitFor,
  within,
} from "@testing-library/react";
import { ReactFlowProvider } from "@xyflow/react";
import {
  type LayerDecompositionOptions,
  computeLayerCompositionSignature,
  resolveImageCapabilitiesForProtocol,
} from "@zora/shared";
import { useState } from "react";
import { expect, it, vi } from "vitest";

it.each([
  [0, 20],
  [20, 0],
])(
  "rejects a loaded SVG with dimensions %s × %s",
  (naturalWidth, naturalHeight) => {
    const onSave = vi.fn();
    const view = render(
      <ImageRegionEditor
        assetId="vector.svg"
        onClose={vi.fn()}
        onSave={onSave}
      />,
    );
    try {
      const image = view.getByAltText("裁剪预览");
      Object.defineProperties(image, {
        naturalWidth: { value: naturalWidth },
        naturalHeight: { value: naturalHeight },
      });
      fireEvent.load(image);
      expect(view.getByRole("alert").textContent).toContain("原图尺寸无效");
      const save = view.getByRole("button", { name: "保存裁剪" });
      expect(save).toHaveProperty("disabled", true);
      fireEvent.click(save);
      expect(onSave).not.toHaveBeenCalled();
      expect(view.queryByRole("spinbutton")).toBeNull();
    } finally {
      view.unmount();
    }
  },
);

vi.mock("@/lib/server-api", async (original) => {
  const { mockServerApi } = await import("./helpers/mock-server-api");
  return mockServerApi(original, { compositeLayerFrameApi: vi.fn() });
});
vi.mock("@/lib/env", () => ({
  getServerBaseUrl: () => "http://localhost:3001",
}));

it("migrates the toolbar once and respects unpinning", () => {
  const key = "zora:selection-toolbar-preference";
  localStorage.setItem(
    key,
    JSON.stringify({
      pinned: ["cutout", "download"],
      seen: ["cutout", "download", "expand", "crop", "repaint", "erase"],
    }),
  );
  try {
    const first = renderHook(useSelectionTools);
    expect(first.result.current.preference.pinned).toEqual([
      "cutout",
      "upscale",
      "decompose",
      "markers",
      "download",
    ]);
    act(() =>
      first.result.current.setPreference({
        pinned: ["cutout", "download"],
        showNames: false,
      }),
    );
    first.unmount();
    const second = renderHook(useSelectionTools);
    expect(second.result.current.preference.pinned).toEqual([
      "cutout",
      "download",
    ]);
  } finally {
    localStorage.removeItem(key);
  }
});

it("uses the center for detach and absorb", () => {
  const bounds = { x: 0, y: 0, width: 100, height: 100 };
  expect(containsCenter(bounds, { x: 89, y: 0, width: 20, height: 20 })).toBe(
    true,
  );
  expect(containsCenter(bounds, { x: 90, y: 0, width: 20, height: 20 })).toBe(
    false,
  );
});

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

function sampleFrame(): WorkflowNode {
  return {
    id: "frame",
    type: "layer-frame",
    position: { x: 0, y: 0 },
    data: {
      label: "拆图层结果",
      status: "succeeded",
      canvasWidth: 100,
      canvasHeight: 100,
      layers: [
        {
          id: "one",
          assetId: "4927d2e5-639e-421a-8cee-76d90305e373",
          name: "One",
          x: 2,
          y: 0,
          width: 10,
          height: 10,
          naturalWidth: 10,
          naturalHeight: 10,
          zIndex: 0,
          visible: true,
          locked: false,
        },
      ],
      assetId: "old",
    },
  };
}

it("refreshes before consumption, shares in-flight work and refuses hidden frames", async () => {
  const frame = sampleFrame();
  const nodesRef = { current: [frame] };
  const graph = {
    nodes: [frame],
    edges: [],
    nodesRef,
    updateNodeData: vi.fn((_, patch) => {
      Object.assign(frame.data, patch);
    }),
  } as unknown as WorkflowGraph;
  vi.mocked(compositeLayerFrameApi).mockResolvedValue({
    assetId: "new",
    signature: computeLayerCompositionSignature(frame.data),
    width: 100,
    height: 100,
    mimeType: "image/png",
  });
  const { result } = renderHook(() => useLayerFrameComposite("token", graph));
  await expect(
    Promise.all([
      result.current.ensureFresh(frame.id),
      result.current.ensureFresh(frame.id),
    ]),
  ).resolves.toEqual(["new", "new"]);
  expect(compositeLayerFrameApi).toHaveBeenCalledOnce();
  for (const layer of frame.data.layers ?? []) layer.visible = false;
  await expect(result.current.ensureFresh(frame.id)).rejects.toThrow(
    "没有可见图层",
  );
});

it("offers only supported API models for decomposition", async () => {
  const { ImageActionSettings } = await import(
    "@/components/workflow/nodes/image-action-settings"
  );
  const model = (id: string) => ({
    id: `relay/images:${id}`,
    model: id,
    displayName: id,
    description: "",
    provider: "relay/images",
    providerId: "relay",
    connectionId: "images",
    protocol: "openai-image",
    imageCapabilities: resolveImageCapabilitiesForProtocol(id, "openai"),
  });
  const relay = model("seedream-v5.5/layer-decomposition");
  const geminiAlias = {
    ...model("gemini-layer-alias"),
    protocol: "gemini",
    capabilityModel: "nano-banana-3",
    imageCapabilities: resolveImageCapabilitiesForProtocol(
      "nano-banana-3",
      "gemini",
    ),
  };
  const view = render(
    <ImageActionSettings
      action="decompose"
      token="token"
      saved={undefined}
      imageModels={[
        relay,
        model("seedream-v5.5"),
        model("doubao-seedream-5-5"),
        geminiAlias,
        {
          ...model("seedream-v5-pro/layer-decomposition"),
          protocol: "responses",
          imageCapabilities: {
            outputFormats: ["png"],
            qualities: [],
            resolutions: [],
            maxOutputs: 1,
            inputModes: ["text-to-image"],
          },
        },
      ]}
      onSave={vi.fn()}
    />,
  );
  const source = view.getByRole("combobox", { name: /^来源/ });
  expect(
    Array.from((source as HTMLSelectElement).options).map(({ value }) => value),
  ).toEqual(["", "model"]);
  fireEvent.change(source, { target: { value: "model" } });
  const models = view.getByRole("combobox", {
    name: /^模型/,
  }) as HTMLSelectElement;
  expect(Array.from(models.options).map(({ value }) => value)).toEqual([
    "",
    relay.id,
    "relay/images:doubao-seedream-5-5",
    geminiAlias.id,
  ]);
});

it("anchors the layer list beside a frame near the right and top edges", () => {
  const frame = {
    ...sampleFrame(),
    selected: true,
    position: { x: 580, y: -20 },
  };
  const boundary = document.createElement("div");
  Object.defineProperties(boundary, {
    clientWidth: { value: 1000 },
    clientHeight: { value: 800 },
  });
  const context = {
    composerBoundaryRef: { current: boundary },
    layerFrames: { editingFrameId: frame.id },
  } as unknown as WorkflowCanvasContextValue;
  render(
    <ReactFlowProvider initialNodes={[frame]}>
      <WorkflowCanvasContext.Provider value={context}>
        <SelectedGenerationComposer />
      </WorkflowCanvasContext.Provider>
    </ReactFlowProvider>,
  );

  const panel = within(boundary).getByRole("complementary", {
    name: "图层列表",
  });
  expect(panel.style.left).toBe("992px");
  expect(panel.style.top).toBe("-20px");
});

it("selects covered layers from the panel and confirms deletion inside the app", async () => {
  const { LayerFramePanel } = await import(
    "@/components/workflow/layer-frame/layer-frame-panel"
  );
  const layer = {
    id: "back",
    name: "背景",
    assetId: "4927d2e5-639e-421a-8cee-76d90305e373",
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    naturalWidth: 100,
    naturalHeight: 100,
    zIndex: 0,
    visible: true,
    locked: false,
  };
  const front = { ...layer, id: "front", name: "前景", zIndex: 1 };
  const onChange = vi.fn();
  const onSelect = vi.fn();
  const view = render(
    <LayerFramePanel
      layers={[layer, front]}
      onChange={onChange}
      onSelect={onSelect}
      selected={undefined}
      left={0}
      top={0}
    />,
  );
  const rename = view.getByRole("textbox", { name: "重命名 背景" });
  expect(rename.getAttribute("title")).toBe("背景");
  expect(rename.classList.contains("truncate")).toBe(true);
  fireEvent.click(view.getByRole("button", { name: "选中 背景" }));
  expect(onSelect).toHaveBeenCalledWith("back");
  const [hide] = view.getAllByRole("button", { name: "隐藏图层" });
  const [lock] = view.getAllByRole("button", { name: "锁定图层" });
  const [remove] = view.getAllByRole("button", { name: "删除图层" });
  if (!hide || !lock || !remove) throw new Error("Missing panel controls");
  fireEvent.click(hide);
  expect(onChange).toHaveBeenLastCalledWith([
    layer,
    { ...front, visible: false },
  ]);
  fireEvent.click(lock);
  expect(onChange).toHaveBeenLastCalledWith([
    layer,
    { ...front, locked: true },
  ]);
  view.rerender(
    <LayerFramePanel
      layers={[layer, { ...front, locked: true }]}
      onChange={onChange}
      onSelect={onSelect}
      selected={undefined}
      left={0}
      top={0}
    />,
  );
  expect((remove as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(remove);
  expect(view.queryByRole("dialog")).toBeNull();
  view.rerender(
    <LayerFramePanel
      layers={[layer, front]}
      onChange={onChange}
      onSelect={onSelect}
      selected={undefined}
      left={0}
      top={0}
    />,
  );
  fireEvent.click(remove);
  expect(view.getByRole("dialog", { name: "删除图层" })).toBeTruthy();
  await act(async () =>
    fireEvent.click(view.getByRole("button", { name: /^删除$/ })),
  );
  expect(onChange).toHaveBeenLastCalledWith([layer]);
});

it("opens the refreshed original and keeps layer controls independent of canvas selection", async () => {
  const frame = sampleFrame();
  const layer = frame.data.layers?.[0];
  if (!layer) throw new Error("Missing starter layer");
  layer.zIndex = 42;
  const enterEdit = vi.fn();
  const finishLayerDrag = vi.fn();
  const persistNow = vi.fn().mockResolvedValue(undefined);
  const ensureFresh = vi.fn(async () => {
    if (computeLayerCompositionSignature(frame.data) === "empty")
      throw new Error("当前图层画板没有可见图层。");
    frame.data.assetId = "fresh-composite";
    frame.data.compositeSignature = computeLayerCompositionSignature(
      frame.data,
    );
    return frame.data.assetId;
  });
  const layerFrames = {
    ensureFresh,
    enterEdit,
    finishLayerDrag,
    commit: vi.fn(),
    selectLayer: vi.fn(),
    dropTargetFrameId: frame.id,
    selectedLayer: { frameNodeId: frame.id, layerId: "one" },
  };
  const content = (editingFrameId: string | null) => (
    <ReactFlowProvider>
      <WorkflowCanvasContext.Provider
        value={
          {
            layerFrames: { ...layerFrames, editingFrameId },
            nodesRef: { current: [frame] },
            persistNow,
          } as unknown as WorkflowCanvasContextValue
        }
      >
        <LayerFrameNode
          id={frame.id}
          data={frame.data}
          type="layer-frame"
          selected={!editingFrameId}
          width={100}
          height={100}
          draggable
          deletable
          selectable
          dragging={false}
          zIndex={0}
          isConnectable
          positionAbsoluteX={0}
          positionAbsoluteY={0}
        />
      </WorkflowCanvasContext.Provider>
    </ReactFlowProvider>
  );
  const view = render(content(null));
  const stage = view.container.querySelector<HTMLElement>(".layer-frame-stage");
  const root = stage?.parentElement;
  const overlay = view.container.querySelector(
    ".layer-frame-drag-overlay.z-10",
  );
  if (!stage || !root || !overlay) throw new Error("Missing frame");
  root.setPointerCapture = vi.fn();
  expect(stage.classList.contains("nodrag")).toBe(false);
  expect(view.queryByRole("button", { name: "One" })).toBeNull();
  const title = view.getByRole("button", { name: "图层 1" });
  expect(title.classList.contains("nodrag")).toBe(false);
  fireEvent.click(title);
  expect(layerFrames.selectLayer).not.toHaveBeenCalled();
  const original = view.getByRole("button", { name: "查看原图" });
  expect(original.parentElement?.classList.contains("bottom-3")).toBe(true);
  fireEvent.doubleClick(original);
  expect(enterEdit).not.toHaveBeenCalled();
  const showModal = vi.fn(function (this: HTMLDialogElement) {
    this.open = true;
  });
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: { configurable: true, value: showModal },
    close: {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = false;
      },
    },
  });
  try {
    fireEvent.click(original);
    const lightbox = await view.findByRole("dialog", { name: "Image viewer" });
    expect(lightbox.querySelector('img[src*="fresh-composite"]')).toBeTruthy();
    expect(ensureFresh).toHaveBeenCalledWith(frame.id);
    expect(persistNow).toHaveBeenCalledOnce();
  } finally {
    view.rerender(content(frame.id));
    view.rerender(content(null));
    Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
    Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
  }
  layer.visible = false;
  fireEvent.click(view.getByRole("button", { name: "查看原图" }));
  expect(await view.findByText("当前图层画板没有可见图层。")).toBeTruthy();
  expect(document.querySelector('img[src*="fresh-composite"]')).toBeNull();
  layer.visible = true;
  fireEvent.doubleClick(stage);
  expect(enterEdit).toHaveBeenCalledWith(frame.id);

  view.rerender(content(frame.id));
  expect(view.queryByRole("button", { name: "查看原图" })).toBeNull();
  const editingLabel = view.getByRole("button", { name: "图层 1" });
  expect(editingLabel.classList.contains("nodrag")).toBe(true);
  expect(editingLabel.classList.contains("nopan")).toBe(true);
  fireEvent.click(editingLabel);
  expect(layerFrames.selectLayer).toHaveBeenLastCalledWith(null);
  expect(
    stage.matches(".isolate.z-0.nodrag.overflow-hidden.ring-primary"),
  ).toBe(true);
  expect(view.container.querySelector(".layer-frame > .z-20")).toBeTruthy();
  const button = within(stage).getByRole("button", { name: "One" });
  fireEvent(
    button,
    new MouseEvent("pointerdown", { bubbles: true, clientX: 10 }),
  );
  fireEvent(
    root,
    new MouseEvent("pointermove", { bubbles: true, clientX: 110 }),
  );
  expect(button.style.zIndex).toBe("42");
  expect(button.style.left).toBe("102%");
  expect(button.querySelector("img")).toBeTruthy();
  expect(overlay.querySelector("img")).toBeNull();
  expect(view.getByText("松手移出画板")).toBeTruthy();
  fireEvent(root, new MouseEvent("pointerup", { bubbles: true, clientX: 110 }));
  expect(finishLayerDrag).toHaveBeenCalledWith(
    frame.id,
    expect.objectContaining({ x: 102, zIndex: 42 }),
    true,
  );
});

it.each(["queued", "running"] as const)(
  "enters editing only on a transition from %s to succeeded",
  (status) => {
    const historical = { ...sampleFrame(), id: "historical", selected: true };
    const pending = sampleFrame();
    pending.data.status = status;
    const nodesRef = { current: [historical, pending] as WorkflowNode[] };
    const commit = vi.fn();
    const notify = vi.fn();
    const view = renderHook(() => {
      const [nodes, setNodes] = useState(nodesRef.current);
      nodesRef.current = nodes;
      const graph = { nodes, nodesRef, setNodes } as WorkflowGraph;
      return { dnd: useLayerFrameDnd(graph, commit, notify), setNodes };
    });
    expect(view.result.current.dnd.editingFrameId).toBeNull();
    act(() =>
      view.result.current.setNodes([
        historical,
        { ...pending, data: { ...pending.data, status: "succeeded" } },
      ]),
    );
    expect(view.result.current.dnd.editingFrameId).toBe(pending.id);
    expect(
      nodesRef.current.filter(({ selected }) => selected).map(({ id }) => id),
    ).toEqual([pending.id]);
    act(() =>
      view.result.current.dnd.selectLayer({
        frameNodeId: pending.id,
        layerId: "one",
      }),
    );
    act(() =>
      view.result.current.setNodes(
        nodesRef.current.map((node) => ({ ...node, selected: false })),
      ),
    );
    expect(view.result.current.dnd.editingFrameId).toBe(pending.id);
    expect(view.result.current.dnd.selectedLayer?.layerId).toBe("one");
    act(() => view.result.current.setNodes([historical]));
    expect(view.result.current.dnd.editingFrameId).toBeNull();
    expect(view.result.current.dnd.selectedLayer).toBeNull();
  },
);

it("absorbs raster images, clears their edges and detaches a layer back to an image", () => {
  const frame = { ...sampleFrame(), width: 100, height: 100 };
  const source: WorkflowNode = {
    id: "source",
    type: "image-input",
    position: { x: 10, y: 10 },
    width: 20,
    height: 20,
    data: {
      label: " ",
      fileName: "  ",
      assetId: "raster",
      mimeType: "image/png",
    },
  };
  const nodesRef = { current: [frame, source] };
  const edgesRef = {
    current: [{ id: "edge", source: source.id, target: "preview" }],
  };
  const graph = {
    nodes: nodesRef.current,
    nodesRef,
    edgesRef,
    setNodes: vi.fn(),
    setEdges: vi.fn(),
  } as unknown as WorkflowGraph;
  const commit = vi.fn();
  const notify = vi.fn();
  const { result } = renderHook(() =>
    useLayerFrameDnd({ ...graph, nodes: nodesRef.current }, commit, notify),
  );
  const svg = {
    ...source,
    data: { ...source.data, mimeType: "image/svg+xml" },
  };
  act(() => result.current.highlight(svg));
  expect(result.current.dropTargetFrameId).toBeUndefined();
  act(() => result.current.absorb(svg));
  expect(nodesRef.current).toHaveLength(2);
  const starter = frame.data.layers?.[0];
  if (!starter) throw new Error("Missing starter layer");
  frame.data.layers = Array.from({ length: 50 }, (_, i) => ({
    ...starter,
    id: String(i),
  }));
  act(() => result.current.absorb(source));
  expect(notify).toHaveBeenLastCalledWith("图层画板最多容纳 50 个图层。");
  expect(nodesRef.current).toHaveLength(2);
  frame.data.layers = [starter];
  act(() => result.current.highlight(source));
  expect(result.current.dropTargetFrameId).toBe(frame.id);
  act(() => result.current.absorb(source));
  expect(edgesRef.current).toEqual([]);
  expect(notify).toHaveBeenLastCalledWith("已移除原图连线。");
  const absorbed = nodesRef.current[0]?.data.layers?.[1];
  if (!absorbed) throw new Error("Missing absorbed layer");
  expect(result.current.editingFrameId).toBe(frame.id);
  expect(result.current.selectedLayer?.layerId).toBe(absorbed.id);
  expect(absorbed).toMatchObject({ name: "图片", assetId: "raster" });
  expect(nodesRef.current).toHaveLength(1);
  act(() =>
    result.current.finishLayerDrag(frame.id, { ...absorbed, x: 120 }, true),
  );
  expect(nodesRef.current[0]?.data.layers).toEqual([starter]);
  expect(nodesRef.current[1]).toMatchObject({
    type: "image-input",
    data: { assetId: "raster" },
  });
  expect(commit).toHaveBeenCalledTimes(2);
});

it.each(["image-generator", "runninghub-workflow", "image-preview"])(
  "copies the raster from %s and preserves the original position, outputs and edges",
  (type) => {
    const frame = { ...sampleFrame(), width: 100, height: 100 };
    const output = {
      id: "chosen",
      assetId: "chosen-image",
      width: 800,
      height: 400,
      mimeType: "image/png",
      createdAt: "",
      jobId: "",
    };
    const generator: WorkflowNode = {
      id: "generator",
      type: type === "image-preview" ? "image-generator" : type,
      position: { x: 300, y: 180 },
      width: 60,
      height: 80,
      data: {
        label: "生成图",
        prompt: "保留提示词",
        status: "succeeded",
        currentOutputId: type === "runninghub-workflow" ? undefined : output.id,
        outputs: [
          { ...output, id: "earlier", width: 200 },
          output,
          { ...output, id: "svg", mimeType: "image/svg+xml" },
        ],
      },
    };
    const preview: WorkflowNode = {
      ...generator,
      id: "preview",
      type: "image-preview",
      data: { label: "预览图" },
    };
    const source = type === "image-preview" ? preview : generator;
    const nodes = [frame, generator, preview];
    const edges = [{ id: "edge", source: generator.id, target: preview.id }];
    const nodesRef = { current: nodes };
    const edgesRef = { current: edges };
    const update = vi.fn();
    const commit = vi.fn();
    const graph = {
      nodes,
      nodesRef,
      edgesRef,
      setNodes: update,
      setEdges: vi.fn(),
    };
    const { result } = renderHook(() =>
      useLayerFrameDnd(graph as unknown as WorkflowGraph, commit, vi.fn()),
    );
    const dropped = { ...source, position: { x: 20, y: 10 } };
    act(() => result.current.startDrag(source));
    const originalData = generator.data;
    for (const patch of [
      { status: "running" as const },
      { currentOutputId: "svg" },
    ]) {
      generator.data = { ...originalData, ...patch };
      act(() =>
        result.current.highlight(
          type === "image-preview"
            ? dropped
            : { ...dropped, data: generator.data },
        ),
      );
      expect(result.current.dropTargetFrameId).toBeUndefined();
    }
    generator.data = originalData;
    const moving =
      type === "image-preview" ? dropped : { ...dropped, data: generator.data };
    nodesRef.current = nodes.map((node) =>
      node.id === source.id ? moving : node,
    );
    act(() => result.current.highlight(moving));
    expect(result.current.dropTargetFrameId).toBe(frame.id);
    act(() => result.current.absorb(moving));
    expect(result.current.dropTargetFrameId).toBeUndefined();
    const layer = nodesRef.current[0]?.data.layers?.at(-1);
    expect(layer).toMatchObject({
      x: 20,
      y: 35,
      width: 60,
      height: 30,
      naturalWidth: 800,
      naturalHeight: 400,
      zIndex: 1,
      assetId: output.assetId,
    });
    expect(result.current.selectedLayer?.layerId).toBe(layer?.id);
    expect(result.current.editingFrameId).toBe(frame.id);
    expect(
      nodesRef.current.find(({ id }) => id === source.id)?.position,
    ).toEqual(source.position);
    expect(nodesRef.current.find(({ id }) => id === generator.id)?.data).toBe(
      generator.data,
    );
    expect(edgesRef.current).toBe(edges);
    expect(graph.setEdges).not.toHaveBeenCalled();
    expect(commit).toHaveBeenCalledOnce();
  },
);

it("debounces background work for 600ms, discards late responses and reports a failure once per signature", async () => {
  vi.useFakeTimers();
  const api = vi.mocked(compositeLayerFrameApi);
  api.mockReset();
  const oldResponse =
    deferred<Awaited<ReturnType<typeof compositeLayerFrameApi>>>();
  const frame = { ...sampleFrame(), selected: true };
  const item = frame.data.layers?.[0];
  if (!item) throw new Error("Missing layer");
  const nodesRef = { current: [frame] };
  const updateNodeData = vi.fn(
    (_: string, patch: Partial<WorkflowNode["data"]>) =>
      Object.assign(frame.data, patch),
  );
  const notify = vi.fn();
  const graph = {
    nodes: [frame],
    nodesRef,
    edges: [],
    updateNodeData,
  } as unknown as WorkflowGraph;
  const response = (assetId: string) => ({
    assetId,
    width: 100,
    height: 100,
    mimeType: "image/png" as const,
    signature: computeLayerCompositionSignature(frame.data),
  });
  const first = response("old-response");
  api.mockReturnValueOnce(oldResponse.promise);
  const hook = renderHook(
    ({ nodes }) => useLayerFrameComposite("token", { ...graph, nodes }, notify),
    { initialProps: { nodes: [frame] } },
  );
  try {
    await act(() => vi.advanceTimersByTimeAsync(599));
    expect(api).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(api).toHaveBeenCalledOnce();
    item.x++;
    api.mockResolvedValueOnce(response("new-response"));
    hook.rerender({ nodes: [frame] });
    await act(() => vi.advanceTimersByTimeAsync(600));
    await act(async () => oldResponse.resolve(first));
    expect(updateNodeData).toHaveBeenCalledOnce();
    expect(frame.data.assetId).toBe("new-response");

    item.x++;
    api.mockRejectedValueOnce(new Error("offline"));
    hook.rerender({ nodes: [frame] });
    await act(() => vi.advanceTimersByTimeAsync(600));
    expect(hook.result.current.failures[frame.id]).toBe(response("").signature);
    expect(notify).toHaveBeenCalledOnce();
    hook.rerender({ nodes: [frame] });
    await act(() => vi.advanceTimersByTimeAsync(600));
    expect(api).toHaveBeenCalledTimes(3);
    expect(notify).toHaveBeenCalledOnce();
  } finally {
    hook.unmount();
    vi.useRealTimers();
  }
});

it.each(["decompose", "expand", "upscale"] as const)(
  "requests server recovery of a failed %s with a request ID",
  async (kind) => {
    const node: WorkflowNode = {
      id: "node",
      position: { x: 0, y: 0 },
      type: "image-preview",
      data: {
        label: "Image",
        status: "failed",
        imageAction: {
          kind,
          requestId: "request",
          sourceNodeId: "source",
          imageAssetId: "asset",
        },
      },
    };
    const content = { nodes: [node], edges: [] };
    const updateNodeData = vi.fn();
    const fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        canvas: {
          content: {
            nodes: [{ ...node, data: { ...node.data, jobId: "recovered" } }],
          },
        },
      }),
    });
    vi.stubGlobal("fetch", fetch);
    try {
      const hook = renderHook(() =>
        useWorkflowRecovery(
          { accessToken: "token", canvas: { id: "canvas", content } as never },
          {
            nodesRef: { current: [node] },
            updateNodeData,
          } as unknown as WorkflowGraph,
        ),
      );
      await waitFor(() =>
        expect(updateNodeData).toHaveBeenCalledWith(
          node.id,
          expect.objectContaining({ jobId: "recovered", status: "queued" }),
        ),
      );
      expect(fetch).toHaveBeenCalledWith(
        expect.stringContaining("/canvas?recoverJobs=true"),
        expect.anything(),
      );
      hook.unmount();
    } finally {
      vi.unstubAllGlobals();
    }
  },
);

it.each([
  ["preview", "下载"],
  ["preview", "裁剪"],
  ["preview", "拆图层", "default"],
  ["preview", "拆图层", "empty-enter"],
  ["preview", "拆图层", "image-error"],
  ["generator", "拆图层", "close"],
  ["preview", "拆图层", "click"],
  ["preview", "拆图层", "keyboard"],
  ["preview", "拆图层", "close"],
  ["preview", "拆图层", "settings"],
  ["preview", "拆图层", "unbound"],
  ["preview", "拆图层", "disabled-binding"],
  ["preview", "全隐藏"],
  ["frame", "下载"],
  ["frame", "裁剪"],
  ["frame", "高清"],
  ["preview", "高清"],
  ["frame", "全隐藏", "upscale"],
  ["frame", "全隐藏"],
])(
  "waits for fresh composition and persistence before %s %s %s",
  async (target, tool, mode?) => {
    const frame = sampleFrame();
    const preview: WorkflowNode = {
      id: "preview",
      type: target === "generator" ? "image-generator" : "image-preview",
      selected: true,
      position: { x: 0, y: 0 },
      data: {
        label: "Preview",
        ...(target === "generator" && {
          currentOutputId: "output",
          outputs: [
            {
              id: "output",
              assetId: "generated",
              mimeType: "image/png",
              width: 640,
              height: 320,
              createdAt: "",
              jobId: "generation",
            },
          ],
        }),
      },
    };
    frame.selected = target === "frame";
    preview.selected = target !== "frame";
    const boundary = document.createElement("div");
    document.body.append(boundary);
    Object.defineProperties(boundary, {
      clientWidth: { value: 1000 },
      clientHeight: { value: 800 },
    });
    const fresh = deferred<string>();
    const saved = deferred<void>();
    const ensureFresh = vi.fn(async () => {
      const assetId = await fresh.promise;
      frame.data.assetId = assetId;
      frame.data.compositeSignature = computeLayerCompositionSignature(
        frame.data,
      );
      return assetId;
    });
    const persistNow = vi.fn(() => saved.promise);
    const runLayerDecomposition = vi.fn().mockResolvedValue(undefined);
    const runImageAction = vi.fn().mockResolvedValue(undefined);
    const refreshImageActions = vi.fn().mockResolvedValue(undefined);
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});
    const key = "zora:selection-toolbar-preference";
    localStorage.setItem(
      key,
      JSON.stringify({
        pinned: ["download", "crop", "upscale", "decompose"],
        seen: [
          "cutout",
          "erase",
          "repaint",
          "expand",
          "upscale",
          "download",
          "crop",
          "decompose",
        ],
      }),
    );
    const context = {
      accessToken: "token",
      nodesRef: { current: [frame, preview] },
      edgesRef: { current: [{ source: frame.id, target: preview.id }] },
      composerBoundaryRef: { current: boundary },
      resolveIncomingImages: () => [{ assetId: "old" }],
      layerFrames: { ensureFresh },
      persistNow,
      runLayerDecomposition,
      runImageAction,
      uploadAsset: vi.fn(),
      appendImage: vi.fn(),
      actions:
        mode === "unbound"
          ? {}
          : {
              upscale: {
                type: "model",
                connectionId: "relay/layers",
                modelId: "seedream",
              },
              decompose: {
                type: "model",
                connectionId: "relay/layers",
                modelId: mode === "disabled-binding" ? "missing" : "seedream",
              },
            },
      availableImages: [],
      refreshImageActions,
      videoModels: [],
      imageModels: [
        {
          id: "relay/layers:seedream",
          displayName: "Seedream 5.5",
          providerId: "relay",
          connectionId: "layers",
          model: "seedream",
          protocol: "openai-image",
          imageCapabilities: {
            inputModes: ["image-to-image"],
            resolutions: ["2k"],
            outputFormats: ["png"],
            qualities: [],
            maxOutputs: 1,
            layerDecomposition: "parameter",
          },
        },
      ],
    } as unknown as WorkflowCanvasContextValue;
    const view = render(
      <ReactFlowProvider initialNodes={[frame, preview]}>
        <WorkflowCanvasContext.Provider value={context}>
          <SelectedGenerationComposer />
        </WorkflowCanvasContext.Provider>
      </ReactFlowProvider>,
    );
    try {
      if (tool === "全隐藏") {
        const layer = frame.data.layers?.[0];
        if (layer) layer.visible = false;
        ensureFresh.mockRejectedValueOnce(
          new Error("当前图层画板没有可见图层，请至少显示一个图层。"),
        );
        fireEvent.click(
          view.getByRole("button", {
            name: mode === "upscale" ? "高清" : /下载/,
          }),
        );
        if (mode === "upscale")
          fireEvent.click(await view.findByRole("menuitem", { name: "2K" }));
        await waitFor(() =>
          expect(view.getByRole("alert").textContent).toContain("没有可见图层"),
        );
        expect(persistNow).not.toHaveBeenCalled();
        expect(click).not.toHaveBeenCalled();
        expect(runImageAction).not.toHaveBeenCalled();
        return;
      }
      const control = within(
        view.getByRole("toolbar", { name: "图片工具" }),
      ).getByRole("button", { name: tool === "下载" ? "下载图片" : tool });
      if (target === "generator")
        expect(view.getByPlaceholderText("今天我们要创作什么")).toBeTruthy();
      fireEvent.click(control);
      if (tool === "高清")
        fireEvent.click(await view.findByRole("menuitem", { name: "2K" }));
      if (mode === "unbound" || mode === "disabled-binding") {
        expect(view.getByRole("dialog", { name: "自定义工具栏" })).toBeTruthy();
        expect(view.queryByRole("region", { name: "拆图层执行栏" })).toBeNull();
        expect(ensureFresh).not.toHaveBeenCalled();
        return;
      }
      if (target === "generator") {
        expect(ensureFresh).not.toHaveBeenCalled();
      } else {
        expect(ensureFresh).toHaveBeenCalledWith(frame.id);
        expect(persistNow).not.toHaveBeenCalled();
        await act(async () => fresh.resolve("fresh-image"));
        expect(persistNow).toHaveBeenCalledOnce();
        expect(click).not.toHaveBeenCalled();
        expect(runLayerDecomposition).not.toHaveBeenCalled();
        expect(runImageAction).not.toHaveBeenCalled();
        expect(view.queryByRole("dialog")).toBeNull();
        await act(async () => saved.resolve());
      }
      if (tool === "高清") {
        await waitFor(() =>
          expect(runImageAction).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({
              kind: "upscale",
              imageAssetId: "fresh-image",
              sourceNodeId: target === "frame" ? frame.id : preview.id,
            }),
            undefined,
            expect.objectContaining({ targetAspectRatio: expect.any(String) }),
          ),
        );
        expect(view.queryByRole("dialog")).toBeNull();
      } else if (tool === "下载")
        expect(click.mock.contexts[0]).toMatchObject({
          href: expect.stringContaining("fresh-image"),
        });
      else if (tool === "拆图层") {
        expect(view.queryByRole("toolbar", { name: "拆图层工具" })).toBeNull();
        expect(view.queryByRole("button", { name: "放大" })).toBeNull();
        expect(view.queryByRole("button", { name: "缩小" })).toBeNull();
        const panel = view.getByRole("region", { name: "拆图层执行栏" });
        const image = view.getByAltText("拆图层原图");
        expect(image).toHaveProperty(
          "src",
          expect.stringContaining(
            target === "generator" ? "generated" : "fresh-image",
          ),
        );
        expect(view.queryByRole("toolbar", { name: "图片工具" })).toBeNull();
        expect(view.queryByPlaceholderText("今天我们要创作什么")).toBeNull();
        Object.defineProperties(image, {
          naturalWidth: { value: 640 },
          naturalHeight: { value: 320 },
        });
        fireEvent.load(image);
        expect(Number.parseFloat(image.style.width)).toBeGreaterThan(0);
        expect(Number.parseFloat(image.style.width)).toBeCloseTo(
          Number.parseFloat(image.style.height) * 2,
        );
        const close = within(panel).getByRole("button", { name: "关闭拆图层" });
        expect(panel.firstElementChild).toBe(close);
        const field = within(panel).getByRole("textbox", {
          name: "拆分说明（选填）",
        });
        const submit = within(panel).getByRole("button", {
          name: "拆图层",
        });
        expect(
          boundary.querySelector("[data-workflow-local-editor]"),
        ).not.toBeNull();
        expect(within(panel).getByText("Seedream 5.5")).toBeTruthy();
        expect(
          within(panel).queryByRole("button", { name: /进阶选项/ }),
        ).toBeNull();
        expect(field).toHaveProperty("maxLength", 2000);
        expect(runLayerDecomposition).not.toHaveBeenCalled();
        if (mode === "image-error") {
          fireEvent.error(image);
          expect(within(panel).getByRole("alert").textContent).toContain(
            "无法加载",
          );
          expect(submit).toHaveProperty("disabled", true);
          fireEvent.keyDown(field, { key: "Enter" });
          expect(runLayerDecomposition).not.toHaveBeenCalled();
          fireEvent.click(close);
        } else if (mode === "settings") {
          fireEvent.change(field, { target: { value: "保留说明" } });
          fireEvent.click(
            within(panel).getByRole("button", { name: "更改设置" }),
          );
          const settings = view.getByRole("dialog", { name: "自定义工具栏" });
          expect(refreshImageActions).toHaveBeenCalledOnce();
          fireEvent.click(
            within(settings).getByRole("button", { name: "完成" }),
          );
          expect(field).toHaveProperty("value", "保留说明");
          fireEvent.click(close);
          expect(runLayerDecomposition).not.toHaveBeenCalled();
        } else if (mode === "close") {
          fireEvent.keyDown(field, { key: "Escape", isComposing: true });
          expect(view.getByAltText("拆图层原图")).toBeTruthy();
          fireEvent.keyDown(field, { key: "Escape" });
          if (target === "generator")
            expect(
              view.getByPlaceholderText("今天我们要创作什么"),
            ).toBeTruthy();
          expect(runLayerDecomposition).not.toHaveBeenCalled();
        } else {
          const note = "只拆出人物和背景";
          if (mode === "keyboard") {
            fireEvent.change(field, { target: { value: "拆".repeat(2001) } });
            expect(submit).toHaveProperty("disabled", true);
            const alert = within(panel).getByRole("alert");
            expect(alert.textContent).toContain("2000");
            expect(alert.classList.contains("text-sm")).toBe(true);
            expect(alert.classList.contains("text-destructive")).toBe(true);
            fireEvent.keyDown(field, { key: "Enter" });
            expect(runLayerDecomposition).not.toHaveBeenCalled();
          }
          if (mode !== "default" && mode !== "empty-enter")
            fireEvent.change(field, { target: { value: ` ${note} ` } });
          if (mode === "keyboard") {
            expect(
              fireEvent.keyDown(field, { key: "Enter", shiftKey: true }),
            ).toBe(true);
            expect(runLayerDecomposition).not.toHaveBeenCalled();
            fireEvent.keyDown(field, { key: "Enter", isComposing: true });
            expect(runLayerDecomposition).not.toHaveBeenCalled();
            fireEvent.keyDown(field, { key: "Enter" });
          } else if (mode === "empty-enter") {
            fireEvent.keyDown(field, { key: "Enter" });
          } else {
            fireEvent.click(submit);
          }
          expect(runLayerDecomposition).toHaveBeenCalledExactlyOnceWith(
            preview.id,
            "fresh-image",
            expect.any(String),
            mode === "default" || mode === "empty-enter" ? undefined : note,
            undefined,
          );
        }
        expect(view.queryByRole("region", { name: "拆图层执行栏" })).toBeNull();
      } else
        expect(view.getByAltText("裁剪预览")).toHaveProperty(
          "src",
          expect.stringContaining("fresh-image"),
        );
    } finally {
      view.unmount();
      click.mockRestore();
      boundary.remove();
      localStorage.removeItem(key);
    }
  },
);

it("edits advanced controls at the rigid anchor and resets them on model change", () => {
  const model = {
    id: "standard",
    displayName: "真真 Nano Banana 3",
    provider: "ZHENZHEN/z-image",
    description: "",
    imageCapabilities: {
      outputFormats: ["png"],
      qualities: [],
      resolutions: ["1k", "2k", "4k"],
      inputModes: [],
      maxOutputs: 1,
      layerDecompositionOptions: {
        maxPromptLength: 10_000,
        numLayersRange: [3, 6],
        defaultNumLayers: 4,
        supportsNamedLayers: true,
        maxLayerDescriptionLength: 500,
        resolutions: ["1k", "2k", "4k"],
        defaultResolution: "2k",
        aspectRatios: ["auto", "1:1", "21:9"],
        defaultAspectRatio: "auto",
        supportsSeed: true,
      },
    },
  } satisfies ImageModelInfo;
  const props = {
    assetId: "fixture",
    left: -160,
    top: 1200,
    width: 80,
    height: 40,
    settingsOpen: false,
    onSettings: vi.fn(),
    onClose: vi.fn(),
    onSubmit: vi.fn(),
  };
  const view = render(<LayerDecompositionPanel {...props} model={model} />);
  const panel = view.getByRole("region", { name: "拆图层执行栏" });
  expect(panel.style.left).toBe("-120px");
  expect(panel.style.top).toBe("1248px");
  expect(panel.classList.contains("z-20")).toBe(true);
  expect(panel.classList.contains("-translate-x-1/2")).toBe(true);
  const note = view.getByRole("textbox", { name: "拆分说明（选填）" });
  expect(note).toHaveProperty("maxLength", 10_000);
  expect(view.queryByLabelText("图层数")).toBeNull();
  fireEvent.click(view.getByRole("button", { name: /进阶选项.*4层.*2K/ }));
  expect(
    view.getByRole("button", { name: "2K" }).getAttribute("aria-pressed"),
  ).toBe("true");
  fireEvent.click(view.getByRole("button", { name: "4K" }));
  const count = view.getByLabelText("图层数");
  expect(
    Array.from((count as HTMLSelectElement).options, (option) => option.value),
  ).toEqual(["3", "4", "5", "6"]);
  fireEvent.click(view.getByRole("checkbox", { name: "逐层描述（选填）" }));
  const descriptionFields = () =>
    within(panel).getAllByRole("textbox", { name: /^(第 1 层：|前景层 )/ });
  expect(descriptionFields()).toHaveLength(4);
  fireEvent.change(count, { target: { value: "6" } });
  expect(descriptionFields()).toHaveLength(6);
  fireEvent.change(count, { target: { value: "3" } });
  const descriptions = descriptionFields();
  const layers = ["背景", "人物", "道具"];
  expect(descriptions).toHaveLength(3);
  expect(descriptions[0]).toBe(
    view.getByRole("textbox", { name: "第 1 层：背景（补全底图）" }),
  );
  const submit = view.getByRole("button", { name: "拆图层" });
  expect(submit).toHaveProperty("disabled", true);
  descriptions.forEach((description, index) => {
    expect(description).toHaveProperty("maxLength", 500);
    fireEvent.change(description, { target: { value: layers[index] } });
  });
  fireEvent.change(view.getByLabelText("比例"), { target: { value: "21:9" } });
  fireEvent.change(view.getByRole("spinbutton", { name: "随机种子（选填）" }), {
    target: { value: "0" },
  });
  fireEvent.change(note, { target: { value: "图".repeat(2001) } });
  fireEvent.click(submit);
  expect(props.onSubmit).toHaveBeenCalledExactlyOnceWith("图".repeat(2001), {
    numLayers: 3,
    layers,
    resolution: "4k",
    aspectRatio: "21:9",
    seed: 0,
  });
  const lowprice: ImageModelInfo = {
    ...model,
    id: "lowprice",
    imageCapabilities: {
      ...model.imageCapabilities,
      layerDecompositionOptions: {
        ...model.imageCapabilities.layerDecompositionOptions,
        supportsSeed: false,
      },
    },
  };
  view.rerender(<LayerDecompositionPanel {...props} model={lowprice} />);
  fireEvent.click(view.getByRole("button", { name: /进阶选项.*4层.*2K/ }));
  expect(view.queryByRole("spinbutton")).toBeNull();
  expect(view.getByLabelText("图层数")).toHaveProperty("value", "4");
  expect(view.getByRole("checkbox")).toHaveProperty("checked", false);
  view.rerender(
    <LayerDecompositionPanel
      {...props}
      model={{
        ...model,
        id: "seedream",
        imageCapabilities: resolveImageCapabilitiesForProtocol(
          "doubao-seedream-5-5",
          "openai",
        ),
      }}
    />,
  );
  expect(view.queryByRole("button", { name: /进阶选项/ })).toBeNull();
  expect(note).toHaveProperty("value", "图".repeat(2000));
});

it.each(["gemini", "openai-image"] as const)(
  "submits advanced options for a Nano Banana 3 alias on %s",
  (protocol) => {
    const model: ImageModelInfo = {
      id: "relay/images:vendor-nano",
      model: "vendor-nano",
      capabilityModel: "nano-banana-3",
      displayName: "Relay NB3",
      provider: "relay/images",
      description: "",
      protocol,
      imageCapabilities: resolveImageCapabilitiesForProtocol(
        "nano-banana-3",
        protocol === "gemini" ? "gemini" : "openai",
      ),
    };
    const onSubmit = vi.fn();
    const mounted = render(
      <LayerDecompositionPanel
        model={model}
        assetId="fixture"
        left={20}
        top={40}
        width={80}
        height={40}
        settingsOpen={false}
        onSettings={vi.fn()}
        onClose={vi.fn()}
        onSubmit={onSubmit}
      />,
    );
    const view = within(mounted.container);
    fireEvent.click(view.getByRole("button", { name: /进阶选项.*4层.*2K/ }));
    expect(view.getByRole("button", { name: "2K" })).toHaveProperty(
      "ariaPressed",
      "true",
    );
    expect(view.getByRole("button", { name: "1K" })).toBeTruthy();
    expect(view.getByRole("button", { name: "4K" })).toBeTruthy();
    expect(view.queryByRole("button", { name: "8K" })).toBeNull();
    expect(view.queryByRole("spinbutton", { name: /随机种子/ })).toBeNull();
    const ratio = view.getByLabelText("比例") as HTMLSelectElement;
    expect(ratio.value).toBe("auto");
    expect(ratio.options).toHaveLength(15);
    const count = view.getByLabelText("图层数") as HTMLSelectElement;
    expect(Array.from(count.options, ({ value }) => value)).toEqual([
      "3",
      "4",
      "5",
      "6",
    ]);
    fireEvent.change(count, { target: { value: "3" } });
    fireEvent.change(ratio, { target: { value: "3:4" } });
    fireEvent.click(view.getByRole("button", { name: "4K" }));
    fireEvent.click(view.getByRole("checkbox", { name: "逐层描述（选填）" }));
    const descriptions = ["背景", "人物", "道具"];
    view
      .getAllByRole("textbox", { name: /^(第 1 层：|前景层 )/ })
      .forEach((field, index) =>
        fireEvent.change(field, { target: { value: descriptions[index] } }),
      );
    const note = view.getByRole("textbox", { name: "拆分说明（选填）" });
    expect(note).toHaveProperty("maxLength", 10_000);
    fireEvent.change(note, { target: { value: "保留影子" } });
    fireEvent.click(view.getByRole("button", { name: "拆图层" }));
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith("保留影子", {
      numLayers: 3,
      layers: descriptions,
      aspectRatio: "3:4",
      resolution: "4k",
    });
    mounted.unmount();
  },
);

it.each<{ note?: string; options?: LayerDecompositionOptions }>([
  {},
  { note: "只拆出人物和背景" },
  {
    note: "只拆出人物和背景",
    options: {
      numLayers: 3,
      layers: ["背景", "人物", "道具"],
      resolution: "4k",
      aspectRatio: "21:9",
      seed: 0,
    },
  },
])(
  "retries a failed decomposition with its original note and options %j",
  async ({ note, options }) => {
    const uuid = "4927d2e5-639e-421a-8cee-76d90305e373";
    const frame = sampleFrame();
    const nodesRef = { current: [frame] };
    const updateNodeData = vi.fn(
      (_id: string, patch: Partial<WorkflowNode["data"]>) => {
        frame.data = { ...frame.data, ...patch };
      },
    );
    const appendImage = vi.fn((_id, data) => {
      frame.data = data;
      return frame.id;
    });
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(
        Response.json({ message: "提交失败" }, { status: 503 }),
      )
      .mockResolvedValueOnce(Response.json({ job: { id: "job" } }));
    vi.stubGlobal("fetch", fetch);
    try {
      const hook = renderHook(() => {
        const runImageAction = useImageAction(
          { accessToken: "token", canvas: { id: uuid } } as WorkflowCanvasProps,
          { nodesRef, updateNodeData } as unknown as WorkflowGraph,
          {
            decompose: {
              type: "model",
              connectionId: "relay/layers",
              modelId: "seedream",
            },
          },
          appendImage,
          async () => {},
        );
        return {
          runImageAction,
          runLayerDecomposition: useLayerDecomposition(runImageAction),
        };
      });
      await act(() =>
        hook.result.current.runLayerDecomposition(
          "source",
          uuid,
          "1:1",
          note,
          options,
        ),
      );
      expect(fetch).toHaveBeenCalledOnce();
      expect(frame.data.status).toBe("failed");
      expect(frame.data.imageAction?.note).toBe(note);
      if (options)
        expect(frame.data.imageAction?.decomposeOptions).toEqual(options);
      else
        expect(frame.data.imageAction).not.toHaveProperty("decomposeOptions");
      const view = render(
        <ReactFlowProvider>
          <WorkflowCanvasContext.Provider
            value={
              {
                nodesRef,
                runImageAction: hook.result.current.runImageAction,
              } as WorkflowCanvasContextValue
            }
          >
            <LayerFrameNode
              id={frame.id}
              data={frame.data}
              type="layer-frame"
              selected={false}
              draggable
              deletable
              selectable
              dragging={false}
              zIndex={0}
              isConnectable
              positionAbsoluteX={0}
              positionAbsoluteY={0}
            />
          </WorkflowCanvasContext.Provider>
        </ReactFlowProvider>,
      );
      fireEvent.click(
        within(view.container).getByRole("button", { name: "重试" }),
      );
      await waitFor(() => expect(frame.data.jobId).toBe("job"));
      expect(fetch).toHaveBeenCalledTimes(2);
      view.unmount();
      hook.unmount();
      const requests = fetch.mock.calls.map(([, init]) =>
        JSON.parse(String(init?.body)),
      );
      expect(requests[0]).toEqual(requests[1]);
      expect(requests[1]).toMatchObject({ nodeId: frame.id });
      if (note) expect(requests[1]).toHaveProperty("note", note);
      else expect(requests[1]).not.toHaveProperty("note");
      if (options) expect(requests[1]).toHaveProperty("options", options);
      else expect(requests[1]).not.toHaveProperty("options");
    } finally {
      vi.unstubAllGlobals();
    }
  },
);

it.each(["success", "failure"])(
  "ignores a late MJ recovery %s after a new run starts",
  async (outcome) => {
    const node: WorkflowNode = {
      id: "mj",
      type: "image-generator",
      position: { x: 0, y: 0 },
      data: {
        label: "MJ",
        model: "midjourney:v7",
        status: "queued",
        mjRunKey: "old",
      },
    };
    const nodesRef = { current: [node] };
    const updateNodeData = vi.fn();
    let finish!: (value: Response) => void;
    let fail!: (error: Error) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockReturnValue(
        new Promise<Response>((resolve, reject) => {
          finish = resolve;
          fail = reject;
        }),
      ),
    );
    const hook = renderHook(() =>
      useWorkflowRecovery(
        {
          accessToken: "token",
          canvas: { id: "canvas", content: { nodes: [node] } },
        } as never,
        { nodesRef, updateNodeData } as unknown as WorkflowGraph,
      ),
    );
    nodesRef.current = [{ ...node, data: { ...node.data, mjRunKey: "new" } }];
    await act(async () => {
      if (outcome === "success")
        finish(
          new Response(
            JSON.stringify({
              canvas: {
                content: {
                  nodes: [
                    { ...node, data: { ...node.data, jobId: "old-job" } },
                  ],
                },
              },
            }),
            { status: 200 },
          ),
        );
      else fail(new Error("fixture failure"));
    });
    expect(updateNodeData).not.toHaveBeenCalled();
    hook.unmount();
  },
);
