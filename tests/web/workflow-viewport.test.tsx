import { workflowCanvasFixture } from "./helpers/workflow-canvas-state";
import "@testing-library/jest-dom/vitest";
import { LayerFrameNode } from "@/components/workflow/layer-frame/layer-frame-node";
import { GenerationNode } from "@/components/workflow/nodes/generation-node";
import { ImageInputNode } from "@/components/workflow/nodes/image-input-node";
import type {
  WorkflowCanvasContextValue,
  WorkflowNode,
} from "@/components/workflow/types";
import { SelectedGenerationComposer } from "@/components/workflow/utils/node-registry";
import { WorkflowCanvasView } from "@/components/workflow/workflow-canvas";
import { WorkflowCanvasContext } from "@/components/workflow/workflow-context";
import { WorkflowViewportControls } from "@/components/workflow/workflow-viewport-controls";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import {
  type NodeProps,
  type ReactFlowProps,
  ReactFlowProvider,
  type useStoreApi,
} from "@xyflow/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const probes = vi.hoisted(() => ({
  chrome: vi.fn(),
  flow: vi.fn(),
  resizer: vi.fn(),
  internals: vi.fn(),
  composer: vi.fn(),
  reducedMotion: false,
  resolvedTheme: "light",
  store: null as ReturnType<typeof useStoreApi> | null,
  zoomTo: vi.fn(),
  fitView: vi.fn(),
}));

function createCanvasContext(): WorkflowCanvasContextValue {
  return {
    accessToken: "token",
    canvas: {} as never,
    nodesRef: { current: [] },
    edgesRef: { current: [] },
    setEdges: vi.fn(),
    cancelJob: vi.fn(async () => {}),
    imageModels: [],
    videoModels: [],
    availableImages: [],
    startImageSelection: vi.fn(),
    uploadImage: vi.fn(),
    updateNodeData: vi.fn(),
    resolveIncomingImages: () => [],
    runNode: vi.fn(),
    selectOutput: vi.fn(),
    addonHost: {},
    addonCanvasContexts: {},
  };
}
vi.mock("next-themes", () => ({
  useTheme: () => ({ resolvedTheme: probes.resolvedTheme }),
}));
vi.mock("@/lib/env", () => ({
  getServerBaseUrl: () => "http://localhost:3001",
}));
vi.mock("framer-motion", async (importOriginal) => ({
  ...(await importOriginal<typeof import("framer-motion")>()),
  useReducedMotion: () => probes.reducedMotion,
}));
vi.mock("@/components/workflow/workflow-workspace-chrome", () => ({
  WorkflowWorkspaceChrome: () => {
    probes.chrome();
    return null;
  },
}));
vi.mock("@/components/workflow/nodes/generation-composer", () => ({
  GenerationComposer: (props: { id: string }) => {
    probes.composer(props);
    return <div data-testid={`composer-${props.id}`} />;
  },
}));
vi.mock("@xyflow/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@xyflow/react")>();
  return {
    ...actual,
    ReactFlow: (props: ReactFlowProps) => {
      probes.store = actual.useStoreApi();
      probes.flow(props);
      return props.children;
    },
    useReactFlow: () => {
      probes.store = actual.useStoreApi();
      return {
        ...actual.useReactFlow(),
        flowToScreenPosition: (position: { x: number; y: number }) => {
          const [viewportX, viewportY, zoom] = probes.store?.getState()
            .transform ?? [0, 0, 1];
          return {
            x: position.x * zoom + viewportX,
            y: position.y * zoom + viewportY,
          };
        },
        zoomTo: probes.zoomTo,
        fitView: probes.fitView,
      };
    },
    NodeResizer: (props: unknown) => {
      probes.resizer(props);
      return null;
    },
    Handle: () => null,
    useUpdateNodeInternals: () => probes.internals,
  };
});

beforeEach(() => {
  vi.clearAllMocks();
  probes.reducedMotion = false;
  probes.resolvedTheme = "light";
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn(() => ({
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("shows the themed default swatch without overwriting a saved canvas color", () => {
  const onChange = vi.fn();
  const controls = (color: string | undefined) => (
    <ReactFlowProvider>
      <WorkflowViewportControls
        backgroundColor={color}
        onBackgroundColorChange={onChange}
        rightInset={0}
      />
    </ReactFlowProvider>
  );
  const view = render(controls(undefined));
  const swatch = screen.getByRole("button", {
    name: "Background color",
  }).firstElementChild;
  expect(swatch).toHaveStyle({ backgroundColor: "#FFFFFF" });
  probes.resolvedTheme = "dark";
  view.rerender(controls(undefined));
  expect(swatch).toHaveStyle({ backgroundColor: "#111111" });
  view.rerender(controls("#d3f256"));
  expect(swatch).toHaveStyle({ backgroundColor: "#d3f256" });
  probes.resolvedTheme = "light";
  view.rerender(controls("#d3f256"));
  expect(swatch).toHaveStyle({ backgroundColor: "#d3f256" });
  expect(onChange).not.toHaveBeenCalled();
});

it("keeps graph and workspace rendering out of live viewport changes while updating the zoom display", () => {
  render(
    <WorkflowCanvasView
      canvas={workflowCanvasFixture({
        id: "canvas",
        projectId: "project",
        name: "Viewport",
      })}
      accessToken="token"
      projectName="Viewport"
      imageModels={[]}
    />,
  );
  const flowRenders = probes.flow.mock.calls.length;
  const chromeRenders = probes.chrome.mock.calls.length;
  for (let step = 1; step <= 10; step++) {
    act(() =>
      probes.store?.setState({
        transform: [step * 5, step * 3, 1 + step / 10],
      }),
    );
  }
  expect(screen.getByRole("button", { name: "Zoom level" })).toHaveTextContent(
    "200%",
  );
  expect(probes.flow).toHaveBeenCalledTimes(flowRenders);
  expect(probes.chrome).toHaveBeenCalledTimes(chromeRenders);
  expect(probes.store?.getState().connectionRadius).toBe(20);
});

it("tracks the selected node even when its preview is outside the viewport", () => {
  const context = createCanvasContext();
  const node: WorkflowNode = {
    id: "generator",
    type: "image-generator",
    data: { label: "Image", outputs: [] },
    selected: true,
    position: { x: 100, y: 200 },
    width: 400,
    height: 400,
  };
  render(
    <ReactFlowProvider initialNodes={[node]}>
      <WorkflowCanvasContext.Provider value={context}>
        <WorkflowViewportControls
          backgroundColor="#fff"
          onBackgroundColorChange={vi.fn()}
          rightInset={0}
        />
        <SelectedGenerationComposer />
      </WorkflowCanvasContext.Provider>
    </ReactFlowProvider>,
  );
  expect(probes.composer).toHaveBeenLastCalledWith(
    expect.objectContaining({ id: "generator", position: { x: 300, y: 608 } }),
  );
  act(() => probes.store?.setState({ transform: [30, 40, 1] }));
  expect(probes.composer).toHaveBeenLastCalledWith(
    expect.objectContaining({ id: "generator", position: { x: 330, y: 648 } }),
  );
  act(() => probes.store?.setState({ transform: [30, 40, 0.5] }));
  expect(probes.composer).toHaveBeenLastCalledWith(
    expect.objectContaining({ id: "generator", position: { x: 180, y: 348 } }),
  );
  act(() => probes.store?.setState({ transform: [30, -310, 0.5] }));
  expect(screen.getByTestId("composer-generator")).toBeInTheDocument();
  expect(probes.composer).toHaveBeenLastCalledWith(
    expect.objectContaining({ id: "generator", position: { x: 180, y: -2 } }),
  );
  expect(probes.internals).not.toHaveBeenCalled();
});

it("keeps measured layer-frame handles stable during pan and zoom", () => {
  vi.useFakeTimers({
    toFake: ["requestAnimationFrame", "cancelAnimationFrame"],
  });
  const resize = vi.fn<() => void>();
  const observe = vi.fn();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        resize.mockImplementation(callback);
      }
      observe = observe;
      disconnect() {}
    },
  );
  const node: WorkflowNode = {
    id: "frame",
    type: "layer-frame",
    data: { label: "Frame" },
    position: { x: 0, y: 0 },
    width: 300,
    height: 200,
  };
  const view = render(
    <ReactFlowProvider initialNodes={[node]}>
      <WorkflowCanvasContext.Provider value={createCanvasContext()}>
        <WorkflowViewportControls
          backgroundColor="#fff"
          onBackgroundColorChange={vi.fn()}
          rightInset={0}
        />
        <LayerFrameNode
          {...node}
          selected={false}
          dragging={false}
          draggable
          selectable
          deletable
          isConnectable
          zIndex={0}
          positionAbsoluteX={0}
          positionAbsoluteY={0}
        />
      </WorkflowCanvasContext.Provider>
    </ReactFlowProvider>,
  );
  const frame = view.container.querySelector(".layer-frame");
  expect(frame).toBeInTheDocument();
  expect(observe).toHaveBeenCalledWith(frame);
  for (const zoom of [1, 0.5, 1.5]) {
    act(() => {
      probes.store?.setState({ transform: [50 * zoom, -30 * zoom, zoom] });
      resize();
      vi.advanceTimersByTime(16);
    });
    expect(frame).toHaveStyle({ "--workflow-zoom": `${zoom}` });
  }
  expect(probes.internals).not.toHaveBeenCalled();
});

it("respects reduced motion for viewport buttons", () => {
  probes.reducedMotion = true;
  render(
    <ReactFlowProvider>
      <WorkflowViewportControls
        backgroundColor="#fff"
        onBackgroundColorChange={vi.fn()}
        rightInset={0}
      />
    </ReactFlowProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
  expect(probes.zoomTo).toHaveBeenLastCalledWith(1.1, { duration: 0 });
  fireEvent.click(screen.getByRole("button", { name: "Zoom level" }));
  fireEvent.click(screen.getByRole("button", { name: "Fit All" }));
  expect(probes.fitView).toHaveBeenLastCalledWith(
    expect.objectContaining({ duration: 0 }),
  );
});

it.each([
  ["image-generator", "video-generator"],
  ["image-generator", "image-input"],
  ["video-generator", "image-input"],
] as const)(
  "only opens the %s composer for a single selection alongside %s",
  (type, otherType) => {
    const context = createCanvasContext();
    const boundary = document.createElement("div");
    Object.defineProperties(boundary, {
      clientWidth: { value: 1000 },
      clientHeight: { value: 800 },
    });
    context.composerBoundaryRef = { current: boundary };
    document.body.append(boundary);
    const toolbar = () =>
      screen.queryByRole("toolbar", {
        name: type === "video-generator" ? "视频工具" : "图片工具",
      });
    const nodes: [WorkflowNode, WorkflowNode] = [
      {
        id: "first",
        type,
        position: { x: 0, y: 0 },
        selected: true,
        data: {
          label: "First",
          currentOutputId: "output",
          outputs: [
            {
              id: "output",
              assetId: "asset",
              mimeType: type === "video-generator" ? "video/mp4" : "image/png",
              width: 320,
              height: 320,
              jobId: "job",
              createdAt: "2026-11-22",
            },
          ],
        },
      },
      {
        id: "second",
        type: otherType,
        position: { x: 500, y: 0 },
        selected: false,
        data: { label: "Second" },
      },
    ];
    function nodeProps(node: WorkflowNode): NodeProps<WorkflowNode> {
      return {
        ...node,
        selected: node.selected === true,
        dragging: false,
        draggable: true,
        selectable: true,
        deletable: true,
        isConnectable: true,
        zIndex: 0,
        positionAbsoluteX: node.position.x,
        positionAbsoluteY: node.position.y,
        width: 400,
        height: 400,
      };
    }
    function content(secondSelected = false, nodeDragging = false) {
      return (
        <ReactFlowProvider initialNodes={nodes}>
          <WorkflowCanvasContext.Provider value={context}>
            <WorkflowViewportControls
              backgroundColor="#fff"
              onBackgroundColorChange={vi.fn()}
              rightInset={0}
            />
            <SelectedGenerationComposer nodeDragging={nodeDragging} />
            <GenerationNode {...nodeProps(nodes[0])} />
            {otherType === "image-input" ? (
              <ImageInputNode
                {...nodeProps({ ...nodes[1], selected: secondSelected })}
              />
            ) : (
              <GenerationNode
                {...nodeProps({ ...nodes[1], selected: secondSelected })}
              />
            )}
          </WorkflowCanvasContext.Provider>
        </ReactFlowProvider>
      );
    }
    const view = render(content());
    expect(screen.getByTestId("composer-first")).toBeInTheDocument();
    expect(toolbar()).toBeInTheDocument();
    expect(screen.queryByTestId("composer-second")).not.toBeInTheDocument();

    const selectedToolbar = toolbar();
    for (const [x, y, zoom, expectedTop] of [
      [36, 140, 1, 62],
      [24, 24, 1.5, -68],
      [-18, -12, 0.5, -80],
    ] as const) {
      act(() => probes.store?.setState({ transform: [x, y, zoom] }));
      expect(toolbar()).toBe(selectedToolbar);
      expect(toolbar()).toHaveStyle({
        top: `${expectedTop}px`,
        height: "42px",
      });
      expect(
        screen.getByRole("button", { name: "Zoom level" }),
      ).toHaveTextContent(`${zoom * 100}%`);
    }
    act(() => probes.store?.setState({ transform: [36, 140, 1] }));
    expect(toolbar()).toBe(selectedToolbar);
    expect(toolbar()).toHaveStyle({ top: "62px" });
    expect(probes.internals).not.toHaveBeenCalled();

    const composer = screen.getByTestId("composer-first");
    expect(composer).toBeVisible();
    view.rerender(content(false, true));
    expect(toolbar()).not.toBeInTheDocument();
    expect(screen.getByTestId("composer-first")).toBe(composer);
    expect(composer).not.toBeVisible();
    view.rerender(content());
    expect(toolbar()).toBeInTheDocument();
    expect(composer).toBeVisible();

    const store = probes.store;
    expect(store).toBeDefined();
    if (!store) return;
    const state = store.getState();
    const selectedNode = state.nodeLookup.get("first");
    expect(selectedNode).toBeDefined();
    if (!selectedNode) return;
    act(() =>
      store.setState({
        nodeLookup: new Map(state.nodeLookup).set("first", {
          ...selectedNode,
          dragging: true,
        }),
      }),
    );
    expect(toolbar()).not.toBeInTheDocument();
    expect(composer).not.toBeVisible();
    act(() => probes.store?.setState({ nodeLookup: state.nodeLookup }));
    expect(toolbar()).toBeInTheDocument();
    expect(composer).toBeVisible();

    act(() => probes.store?.setState({ userSelectionActive: true }));
    expect(screen.queryByTestId("composer-first")).not.toBeInTheDocument();
    expect(toolbar()).not.toBeInTheDocument();
    act(() =>
      probes.store?.setState({
        nodes: nodes.map((node) => ({ ...node, selected: true })),
        userSelectionActive: false,
      }),
    );
    view.rerender(content(true));
    expect(screen.queryByTestId("composer-first")).not.toBeInTheDocument();
    expect(toolbar()).not.toBeInTheDocument();
    expect(screen.queryByTestId("composer-second")).not.toBeInTheDocument();

    act(() => probes.store?.setState({ nodes }));
    view.rerender(content());
    expect(screen.getByTestId("composer-first")).toBeInTheDocument();
    expect(toolbar()).toBeInTheDocument();
    act(() =>
      probes.store?.setState({
        nodes: nodes.map((node) => ({ ...node, selected: false })),
      }),
    );
    expect(screen.queryByTestId("composer-first")).not.toBeInTheDocument();
    expect(toolbar()).not.toBeInTheDocument();
    boundary.remove();
  },
);

it("plays the active video and restores its center button on pause, end or output change", async () => {
  const context = createCanvasContext();
  const output = {
    id: "first",
    assetId: "video-first",
    mimeType: "video/mp4",
    width: 640,
    height: 360,
    createdAt: "2026-11-22T00:00:00Z",
    jobId: "video-job",
  };
  const boundary = document.createElement("div");
  Object.defineProperties(boundary, {
    clientWidth: { value: 1000 },
    clientHeight: { value: 800 },
  });
  context.composerBoundaryRef = { current: boundary };
  const node: WorkflowNode = {
    id: "video",
    type: "video-generator",
    position: { x: 100, y: 100 },
    selected: true,
    data: {
      label: "Video",
      status: "succeeded",
      currentOutputId: "first",
      outputs: [output, { ...output, id: "second", assetId: "video-second" }],
    },
  };
  const content = (currentOutputId: string, hideToolbar = false) => (
    <ReactFlowProvider initialNodes={[node]}>
      <WorkflowCanvasContext.Provider value={context}>
        <SelectedGenerationComposer hideToolbar={hideToolbar} />
        <GenerationNode
          id="video"
          type="video-generator"
          selected
          draggable
          selectable
          deletable
          dragging={false}
          isConnectable
          zIndex={0}
          positionAbsoluteX={100}
          positionAbsoluteY={100}
          data={{ ...node.data, currentOutputId }}
        />
      </WorkflowCanvasContext.Provider>
    </ReactFlowProvider>
  );
  document.body.append(boundary);
  const view = render(content("first"));
  const video = screen.getByLabelText<HTMLVideoElement>("生成视频预览");
  const play = vi
    .spyOn(video, "play")
    .mockRejectedValueOnce(new Error("Playback blocked"))
    .mockResolvedValue(undefined);
  const playButton = () => screen.getByRole("button", { name: "播放视频" });
  const expectHidden = () =>
    expect(
      screen.queryByRole("button", { name: "播放视频" }),
    ).not.toBeInTheDocument();
  expect(screen.getByRole("slider", { name: "视频进度" })).toHaveClass(
    "nodrag",
    "nopan",
    "nowheel",
  );
  expect(screen.getByRole("toolbar", { name: "视频工具" })).toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "裁剪" }),
  ).not.toBeInTheDocument();
  view.rerender(content("first", true));
  expect(
    screen.queryByRole("toolbar", { name: "视频工具" }),
  ).not.toBeInTheDocument();
  view.rerender(content("first"));
  expect(playButton()).toHaveClass("nodrag");
  await act(async () => fireEvent.click(playButton()));
  expect(playButton()).toBeInTheDocument();
  fireEvent.click(playButton());
  expect(play).toHaveBeenCalledTimes(2);
  fireEvent.playing(video);
  expectHidden();
  fireEvent.pause(video);
  expect(playButton()).toBeInTheDocument();
  fireEvent.playing(video);
  fireEvent.ended(video);
  fireEvent.click(playButton());
  expect(play).toHaveBeenCalledTimes(3);
  fireEvent.playing(video);
  expectHidden();
  fireEvent.click(screen.getByRole("button", { name: "选择第 2 个生成结果" }));
  expect(context.selectOutput).toHaveBeenCalledWith("video", "second");
  view.rerender(content("second"));
  expect(screen.getByLabelText("生成视频预览")).toHaveAttribute(
    "src",
    "http://localhost:3001/api/uploads/video-second/file",
  );
  expect(playButton()).toBeInTheDocument();
  boundary.remove();
});
