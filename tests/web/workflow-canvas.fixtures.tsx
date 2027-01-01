import { workflowCanvasFixture } from "./helpers/workflow-canvas-state";
import "@testing-library/jest-dom/vitest";
import assert from "node:assert/strict";
import type { CanvasMenuActions } from "@/components/canvas/canvas-project-menu";
import {
  type RenderResult,
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactFlowState, Viewport } from "@xyflow/react";
import type { WorkflowCanvasDetail } from "@zora/shared";
import { createContext, useContext, useSyncExternalStore } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  createImageGenerationJob: vi.fn(),
  createImageRegionEditJob: vi.fn(),
  createVideoGenerationJob: vi.fn(),
  generateCanvasText: vi.fn(),
  fetchJob: vi.fn(),
  fetchWorkflowCanvas: vi.fn(),
  fetchWorkspaceSettings: vi.fn(),
  updateWorkspaceSettings: vi.fn(),
  imageActionsChannel: "zora:image-actions",
  getAssetUrl: vi.fn(),
  saveWorkflowCanvas: vi.fn(),
  uploadFile: vi.fn(),
  uploadThumbnail: vi.fn(),
}));
vi.mock("@/lib/server-api", () => api);
vi.mock("@/lib/env", () => ({
  getServerBaseUrl: () => "http://localhost:3001",
}));
vi.mock("@/components/workflow/workflow-workspace-chrome", () => ({
  WorkflowWorkspaceChrome: ({
    actions,
    syncRemote,
    getCanvasVisibleBounds,
  }: {
    actions: CanvasMenuActions;
    syncRemote: () => Promise<void>;
    getCanvasVisibleBounds?: () =>
      | { x: number; y: number; width: number; height: number }
      | undefined;
  }) => (
    <>
      <output>
        {actions.saveState === "saving"
          ? "保存中"
          : actions.saveState === "error"
            ? "保存失败"
            : actions.saveState === "dirty"
              ? "未保存"
              : "已保存"}
      </output>
      <button
        type="button"
        onClick={() => void actions.save?.().catch(() => undefined)}
      >
        保存画布
      </button>
      <button
        type="button"
        onClick={() =>
          document
            .querySelector("[data-visible-bounds]")
            ?.replaceChildren(JSON.stringify(getCanvasVisibleBounds?.()))
        }
      >
        读取视口范围
      </button>
      <output data-visible-bounds />
      <button type="button" onClick={actions.addPreview}>
        图片预览
      </button>
      <button
        type="button"
        onClick={() => void syncRemote().catch(() => undefined)}
      >
        同步画布
      </button>
    </>
  ),
}));
const flow = vi.hoisted(() => ({
  userSelectionActive: false,
  zoomTo: vi.fn(),
  fitView: vi.fn(),
  getViewport: vi.fn<() => Viewport>(),
  setViewport: vi.fn<(viewport: Viewport) => Promise<boolean>>(),
  resizer: vi.fn(),
  updateNodeInternals: vi.fn(),
  handleRender: vi.fn(),
  zoom: 1,
  staleMeasured: undefined as { width: number; height: number } | undefined,
  connectionState: {} as Partial<
    Pick<ReactFlowState, "connection" | "connectionClickStartHandle">
  >,
  connectionListeners: new Set<() => void>(),
  setConnectionState(state: typeof flow.connectionState) {
    flow.connectionState = state;
    for (const listener of flow.connectionListeners) listener();
  },
  getIntersectingNodes: vi.fn(),
  screenToFlowPosition: vi.fn((point: { x: number; y: number }) => point),
  deleteElements: vi.fn(),
  props: {} as import("@xyflow/react").ReactFlowProps<
    import("@/components/workflow/types").WorkflowNode
  >,
}));
vi.mock("@xyflow/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@xyflow/react")>();
  const NodeId = createContext<string | null>(null);
  let connectionLookup: ReactFlowState["connectionLookup"] = new Map();
  const subscribe = (listener: () => void) => {
    flow.connectionListeners.add(listener);
    return () => flow.connectionListeners.delete(listener);
  };
  const store = {
    getState: () => ({
      transform: [0, 0, 1],
      userSelectionActive: flow.userSelectionActive,
      nodes: flow.props.nodes ?? [],
      nodeLookup: new Map(
        (flow.props.nodes ?? []).map((node) => [node.id, node]),
      ),
    }),
    setState: () => {},
    subscribe: () => () => {},
  };
  return {
    ...actual,
    ReactFlowProvider: ({ children }: { children: React.ReactNode }) =>
      children,
    useReactFlow: () => ({
      zoomTo: flow.zoomTo,
      fitView: flow.fitView,
      getViewport: flow.getViewport,
      setViewport: flow.setViewport,
      screenToFlowPosition: flow.screenToFlowPosition,
      flowToScreenPosition: (point: unknown) => point,
      getIntersectingNodes: flow.getIntersectingNodes,
      deleteElements: flow.deleteElements,
    }),
    useStoreApi: () => store,
    EdgeLabelRenderer: ({ children }: { children: React.ReactNode }) =>
      children,
    useNodesInitialized: () => true,
    useNodeId: () => useContext(NodeId),
    useViewport: () => ({ x: 0, y: 0, zoom: flow.zoom }),
    useStore: (
      selector: (
        state: Pick<
          ReactFlowState,
          | "transform"
          | "nodes"
          | "nodeLookup"
          | "userSelectionActive"
          | "connectionLookup"
        > &
          typeof flow.connectionState,
      ) => unknown,
    ) => {
      const nodes = flow.props.nodes ?? [];
      const selected =
        !nodes.some((node) => node.selected) &&
        nodes.find((node) =>
          [
            "image-generator",
            "video-generator",
            "runninghub-workflow",
          ].includes(node.type),
        );
      const state = {
        connectionLookup,
        transform: [0, 0, flow.zoom] as ReactFlowState["transform"],
        nodes: nodes.map((node) => ({
          ...node,
          selected:
            node.selected === true ||
            Boolean(selected && node.id === selected.id),
        })),
        nodeLookup: new Map(
          nodes.map((node) => [
            node.id,
            {
              ...node,
              measured: flow.staleMeasured ?? {},
              internals: {
                positionAbsolute: node.position,
                z: 0,
                userNode: node,
              },
            },
          ]),
        ),
        userSelectionActive: flow.userSelectionActive,
      };
      return useSyncExternalStore(subscribe, () =>
        selector({ ...state, ...flow.connectionState }),
      );
    },
    useNodeConnections: () => [],
    useUpdateNodeInternals: () => flow.updateNodeInternals,
    NodeResizer: (props: unknown) => {
      flow.resizer(props);
      return null;
    },
    ReactFlow: (
      props: import("@xyflow/react").ReactFlowProps<
        import("@/components/workflow/types").WorkflowNode
      >,
    ) => {
      flow.props = props;
      connectionLookup = new Map();
      for (const edge of props.edges ?? []) {
        for (const type of ["source", "target"] as const) {
          const key = `${edge[type]}-${type}`;
          const connections = connectionLookup.get(key) ?? new Map();
          connections.set(edge.id, {
            edgeId: edge.id,
            source: edge.source,
            target: edge.target,
            sourceHandle: edge.sourceHandle ?? null,
            targetHandle: edge.targetHandle ?? null,
          });
          connectionLookup.set(key, connections);
        }
      }
      const { nodes = [], nodeTypes = {}, children } = props;
      return (
        <div
          className={`react-flow__pane ${props.className}`}
          style={props.style}
        >
          {nodes.map((node) => {
            const Component = nodeTypes[node.type];
            assert(Component);
            return (
              <section
                key={node.id}
                aria-label={node.id}
                className="react-flow__node"
              >
                <button
                  type="button"
                  className="sr-only"
                  onClick={(event) => props.onNodeClick?.(event, node)}
                >
                  选择画布节点 {node.id}
                </button>
                <NodeId.Provider value={node.id}>
                  <Component
                    {...node}
                    {...flow.staleMeasured}
                    selected={node.type !== "text" || Boolean(node.selected)}
                    type={node.type ?? "image-input"}
                    isConnectable={true}
                    draggable={true}
                    zIndex={0}
                    dragging={false}
                    selectable={true}
                    deletable={true}
                    positionAbsoluteX={0}
                    positionAbsoluteY={0}
                  />
                </NodeId.Provider>
              </section>
            );
          })}
          {children}
        </div>
      );
    },
    Handle: ({
      className,
      id,
      position,
      title,
      style,
      children,
      isConnectableStart,
      "data-connected": connected,
      "data-connection-candidate": candidate,
    }: import("@xyflow/react").HandleProps & {
      className?: string;
      title?: string;
      "data-connected"?: string;
      "data-connection-candidate"?: string;
    }) => {
      flow.handleRender();
      return (
        <span
          className={className}
          data-handleid={id}
          data-handlepos={position}
          data-connectable-start={isConnectableStart}
          data-connected={connected}
          data-connection-candidate={candidate}
          title={title}
          style={style}
        >
          {children}
        </span>
      );
    },
    Background: () => null,
    Controls: () => null,
    MiniMap: () => null,
  };
});

import { WorkflowCanvasView } from "@/components/workflow/workflow-canvas";
import { discoveredNodes } from "@/providers/generated-addons";

export const hasRunningHub = discoveredNodes.some(
  (node) => node.manifest.id === "runninghub",
);

export function getApi() {
  return api;
}
export function getFlow() {
  return flow;
}
import type { VideoModelInfo } from "@/lib/server-api";

const output = (id: string) => ({
  id,
  assetId: `asset-${id}`,
  jobId: `job-${id}`,
  width: 32,
  height: 32,
  mimeType: "image/png",
  createdAt: "2026-11-10T00:00:00Z",
});
export function canvas(): WorkflowCanvasDetail {
  return workflowCanvasFixture(
    {},
    {
      nodes: [
        {
          id: "generator",
          type: "image-generator",
          position: { x: 0, y: 0 },
          data: {
            label: "生成",
            prompt: "draw a penguin",
            outputs: [output("one"), output("two")],
            currentOutputId: "two",
          },
        },
        {
          id: "preview",
          type: "image-preview",
          position: { x: 400, y: 0 },
          data: { label: "预览" },
        },
      ],
      edges: [
        {
          id: "edge",
          source: "generator",
          target: "preview",
          sourceHandle: "image",
          targetHandle: "image",
        },
      ],
    },
  );
}
export function show(
  detail = canvas(),
  videoModels: VideoModelInfo[] = [],
  props: Partial<
    import("@/components/workflow/types").WorkflowCanvasProps
  > = {},
): RenderResult {
  return render(
    <WorkflowCanvasView
      canvas={detail}
      accessToken="token"
      projectName="Workflow"
      imageModels={[]}
      videoModels={videoModels}
      {...props}
    />,
  );
}

export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((complete, fail) => {
    resolve = complete;
    reject = fail;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.resetAllMocks();
  flow.userSelectionActive = false;
  flow.zoom = 1;
  flow.staleMeasured = undefined;
  flow.connectionState = {};
  flow.getViewport.mockReturnValue({ x: 0, y: 0, zoom: 1 });
  flow.setViewport.mockImplementation(async (viewport) => {
    flow.getViewport.mockReturnValue(viewport);
    return true;
  });
  flow.screenToFlowPosition.mockImplementation((point) => point);
  flow.deleteElements.mockImplementation(
    async ({
      edges = [],
      nodes = [],
    }: {
      edges?: { id: string }[];
      nodes?: { id: string }[];
    }) => {
      flow.props.onEdgesChange?.(
        edges.map(({ id }) => ({ type: "remove", id })),
      );
      flow.props.onNodesChange?.(
        nodes.map(({ id }) => ({ type: "remove", id })),
      );
    },
  );
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn((query: string) => ({
      matches: query.includes("min-width"),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  });
  api.getAssetUrl.mockImplementation(async (_token, id) => ({
    url: `http://localhost:3001/assets/${id}`,
  }));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => ({
      ok: true,
      blob: async () => new Blob([url], { type: "image/png" }),
    })),
  );
  let version = 1;
  api.saveWorkflowCanvas.mockImplementation(async () => ({
    version: ++version,
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
