import assert from "node:assert/strict";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { Position, type ReactFlowState } from "@xyflow/react";
import type { CanvasNodeUi } from "@zora/addon-sdk";
import { type ReactElement, type ReactNode, useState } from "react";
import { expect, it, vi } from "vitest";
import {
  canvas,
  getApi,
  getFlow,
  hasRunningHub,
  show,
} from "./workflow-canvas.fixtures";

const flow = getFlow();

function dragFrom(nodeId: string, type: "source" | "target") {
  return {
    inProgress: true,
    fromHandle: {
      nodeId,
      type,
      id: "image",
      x: 0,
      y: 0,
      width: 0,
      height: 0,
      position: Position.Right,
    },
    pointer: { x: 0, y: 0 },
  } as Extract<ReactFlowState["connection"], { inProgress: true }>;
}

function port(nodeId: string, side: "left" | "right") {
  const region = screen.getByRole("region", { name: nodeId });
  const handle = region.querySelector(`[data-handlepos="${side}"]`);
  assert(handle);
  return handle;
}

it("marks connected ports, including legacy image edges, until the last edge is removed", () => {
  const detail = canvas();
  detail.content.nodes.push({
    id: "legacy-preview",
    type: "image-preview",
    position: { x: 500, y: 300 },
    data: { label: "旧预览" },
  });
  detail.content.edges.push({
    id: "legacy-edge",
    source: "generator",
    target: "legacy-preview",
  });
  show(detail);
  const output = port("generator", "right");
  const explicitInput = port("preview", "left");
  const legacyInput = port("legacy-preview", "left");
  for (const handle of [output, explicitInput, legacyInput]) {
    expect(handle).toHaveAttribute("data-connected", "true");
    expect(handle.querySelector(".workflow-handle-dot")).toHaveAttribute(
      "aria-hidden",
      "true",
    );
  }
  expect(port("generator", "left")).not.toHaveAttribute("data-connected");

  act(() => flow.props.onEdgesChange?.([{ id: "edge", type: "remove" }]));
  expect(explicitInput).not.toHaveAttribute("data-connected");
  expect(output).toHaveAttribute("data-connected", "true");
  act(() =>
    flow.props.onEdgesChange?.([{ id: "legacy-edge", type: "remove" }]),
  );
  expect(output).not.toHaveAttribute("data-connected");
  expect(legacyInput).not.toHaveAttribute("data-connected");
});

it("marks only opposite eligible ports for dragging and click connection without pointer-driven renders", () => {
  const detail = canvas();
  detail.content.edges = [];
  detail.content.nodes.push({
    id: "source",
    type: "image-input",
    position: { x: -400, y: 0 },
    data: { label: "素材" },
  });
  show(detail);
  const connection = dragFrom("source", "source");
  act(() => flow.setConnectionState({ connection }));
  expect(port("generator", "left")).toHaveAttribute(
    "data-connection-candidate",
    "valid",
  );
  expect(port("preview", "left")).toHaveAttribute(
    "data-connection-candidate",
    "valid",
  );
  expect(port("generator", "right")).not.toHaveAttribute(
    "data-connection-candidate",
  );
  expect(port("source", "right")).not.toHaveAttribute(
    "data-connection-candidate",
  );

  flow.handleRender.mockClear();
  act(() => {
    for (let x = 1; x <= 10; x++) {
      flow.setConnectionState({
        connection: { ...connection, pointer: { x, y: 10 } },
      });
    }
  });
  expect(flow.handleRender).not.toHaveBeenCalled();

  act(() =>
    flow.setConnectionState({ connection: dragFrom("generator", "target") }),
  );
  expect(port("source", "right")).toHaveAttribute(
    "data-connection-candidate",
    "valid",
  );
  expect(port("generator", "right")).not.toHaveAttribute(
    "data-connection-candidate",
  );
  expect(port("preview", "left")).not.toHaveAttribute(
    "data-connection-candidate",
  );

  act(() =>
    flow.setConnectionState({
      connectionClickStartHandle: {
        nodeId: "source",
        type: "source",
        id: "image",
      },
    }),
  );
  expect(port("generator", "left")).toHaveAttribute(
    "data-connection-candidate",
    "valid",
  );
  act(() => flow.setConnectionState({}));
  expect(port("generator", "left")).not.toHaveAttribute(
    "data-connection-candidate",
  );
});

it("hides full preview and video inputs, duplicate connections, and cycles", () => {
  const detail = canvas();
  for (const [id, type] of [
    ["source", "image-input"],
    ["upstream", "image-generator"],
    ["downstream", "image-generator"],
    ["video", "video-generator"],
  ] as const) {
    detail.content.nodes.push({
      id,
      type,
      position: { x: 0, y: 0 },
      data: { label: id },
    });
  }
  for (const [source, target] of [
    ["upstream", "generator"],
    ["generator", "downstream"],
    ["source", "video"],
    ["upstream", "video"],
  ] as const) {
    detail.content.edges.push({
      id: `${source}-${target}`,
      source,
      target,
      sourceHandle: "image",
      targetHandle: "image",
    });
  }
  show(detail);
  act(() =>
    flow.setConnectionState({ connection: dragFrom("generator", "source") }),
  );
  for (const id of ["preview", "video", "upstream", "downstream"]) {
    expect(port(id, "left")).not.toHaveAttribute("data-connection-candidate");
  }
  act(() =>
    flow.setConnectionState({ connection: dragFrom("source", "source") }),
  );
  expect(port("generator", "left")).toHaveAttribute(
    "data-connection-candidate",
    "valid",
  );
});

it.skipIf(!hasRunningHub)(
  "excludes a full grouped image port and its hidden field handles",
  () => {
    const detail = canvas();
    const addon = detail.content.nodes[0];
    assert(addon);
    addon.type = "runninghub-workflow";
    addon.data.workflowFields = ["a", "b"].map((slotId) => ({
      slotId,
      nodeId: slotId,
      fieldName: "image",
      kind: "image",
      classType: "LoadImage",
      label: slotId,
      required: true,
    }));
    for (const id of ["a", "b", "source"]) {
      detail.content.nodes.push({
        id,
        type: "image-input",
        position: { x: 0, y: 0 },
        data: { label: id },
      });
    }
    detail.content.edges = ["a", "b"].map((id) => ({
      id,
      source: id,
      target: addon.id,
      sourceHandle: "image",
      targetHandle: id,
    }));
    show(detail);
    act(() =>
      flow.setConnectionState({ connection: dragFrom("source", "source") }),
    );
    const region = screen.getByRole("region", { name: addon.id });
    const input = within(region).getByTitle("输入图片");
    expect(input).not.toHaveAttribute("data-connection-candidate");
    act(() => flow.props.onEdgesChange?.([{ id: "b", type: "remove" }]));
    expect(input).toHaveAttribute("data-connection-candidate", "valid");
    expect(region.querySelector('[data-handleid="a"]')).toHaveAttribute(
      "data-connected",
      "true",
    );
    expect(region.querySelector('[data-handleid="a"]')).toHaveStyle({
      visibility: "hidden",
      opacity: "0",
    });
    expect(region.querySelector('[data-handleid="b"]')).not.toHaveAttribute(
      "data-connection-candidate",
    );
  },
);

it.skipIf(!hasRunningHub)(
  "marks the visible RunningHub input until all hidden field edges are removed",
  () => {
    const detail = canvas();
    const node = detail.content.nodes[0];
    assert(node);
    node.type = "runninghub-workflow";
    const slotIds = ["rh-first", "rh-second"];
    node.data.workflowFields = slotIds.map((slotId) => ({
      slotId,
      nodeId: slotId,
      fieldName: "image",
      kind: "image",
      classType: "LoadImage",
      label: slotId,
      required: true,
    }));
    detail.content.nodes.push({
      id: "source",
      type: "image-input",
      position: { x: -400, y: 0 },
      data: { label: "素材" },
    });
    show(detail);
    const input = port(node.id, "left");
    expect(input).toHaveAttribute("data-handleid", "__canvas_image_input__");
    expect(input).not.toHaveAttribute("data-connected");

    act(() =>
      flow.props.onEdgesChange?.(
        slotIds.map((id) => ({
          type: "add",
          item: {
            id,
            source: "source",
            target: node.id,
            sourceHandle: "image",
            targetHandle: id,
          },
        })),
      ),
    );
    expect(input).toHaveAttribute("data-connected", "true");
    act(() => flow.props.onEdgesChange?.([{ id: "rh-first", type: "remove" }]));
    expect(input).toHaveAttribute("data-connected", "true");
    act(() =>
      flow.props.onEdgesChange?.([{ id: "rh-second", type: "remove" }]),
    );
    expect(input).not.toHaveAttribute("data-connected");
  },
);

it.each([
  ["image-input", "图片", ".lucide-image"],
  ["image-preview", "预览", ".lucide-eye"],
  ["image-generator", "图片", ".lucide-image"],
  ["video-generator", "视频", ".lucide-video"],
  ["text", "文本", ".lucide-text-align-start"],
  ["layer-frame", "图层0", ".lucide-layers"],
  ["framed-fixture", "界面插件", ".lucide-puzzle"],
  ...(hasRunningHub
    ? [["runninghub-workflow", "RunningHub 工作流", "img"]]
    : []),
])(
  "labels %s and syncs it once per changed layout with authoritative dimensions",
  (type, label, icon) => {
    vi.useFakeTimers({
      toFake: ["requestAnimationFrame", "cancelAnimationFrame"],
    });
    const callbacks = new Map<Element, () => void>();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private readonly measure: () => void) {}
        observe(element: Element) {
          callbacks.set(element, this.measure);
        }
        disconnect() {
          for (const [element, callback] of callbacks)
            if (callback === this.measure) callbacks.delete(element);
        }
      },
    );
    let height = 225;
    const offsetHeight = vi
      .spyOn(HTMLElement.prototype, "offsetHeight", "get")
      .mockImplementation(() => height);
    try {
      flow.staleMeasured = { width: 400, height: 400 };
      flow.zoom = 0.5;
      const detail = canvas();
      detail.content.edges = [];
      detail.content.nodes = [
        {
          id: "node",
          type,
          position: { x: 0, y: 0 },
          width: 400,
          height: 225,
          data: { label: "节点", aspectRatio: "16:9" },
        },
      ];
      const view = show(detail);
      const frame = view.container.querySelector<HTMLElement>(
        ".workflow-node-frame, .layer-frame",
      );
      assert(frame);
      const labels = frame.querySelectorAll("[data-node-external-label]");
      expect(labels).toHaveLength(1);
      expect(labels[0]?.textContent).toBe(label);
      expect(labels[0]?.querySelector(icon as string)).toHaveAttribute(
        "aria-hidden",
        "true",
      );
      if (type !== "framed-fixture")
        expect(frame).toHaveStyle({ width: "400px", height: "225px" });
      expect(frame.style.getPropertyValue("--workflow-zoom")).toBe("0.5");

      const resize = callbacks.get(frame);
      assert(resize);
      const advance = () => act(() => vi.advanceTimersByTime(16));
      expect(flow.updateNodeInternals).not.toHaveBeenCalled();
      resize();
      advance();
      expect(flow.updateNodeInternals).not.toHaveBeenCalled();
      height = 275;
      resize();
      resize();
      advance();
      expect(flow.updateNodeInternals).toHaveBeenCalledExactlyOnceWith("node");
      resize();
      advance();
      expect(flow.updateNodeInternals).toHaveBeenCalledTimes(1);
      height = 300;
      resize();
      view.unmount();
      advance();
      expect(callbacks.has(frame)).toBe(false);
      expect(flow.updateNodeInternals).toHaveBeenCalledTimes(1);
    } finally {
      offsetHeight.mockRestore();
    }
  },
);

vi.mock("@/providers/addon-nodes", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/providers/addon-nodes")>();
  return {
    ...actual,
    addonNodes: [
      ...actual.addonNodes,
      {
        type: "framed-fixture",
        manifest: { id: "framed-fixture", displayName: "界面插件" },
        canvasFrame: true,
        descriptor: {
          ports: ["a", "b"].map((input) => ({
            input,
            kind: "image",
            required: true,
          })),
        },
        component: function Fixture({
          canvasUi: { InputRow },
        }: {
          canvasUi: CanvasNodeUi<ReactNode, ReactElement>;
        }) {
          const [ids, setIds] = useState(["a", "b"]);
          return (
            <div>
              <button type="button" onClick={() => setIds(["b", "a"])}>
                换序
              </button>
              {[...ids, "undeclared"].map((id) => (
                <InputRow key={id} portId={id} label={`端口 ${id}`}>
                  <span>{`内容 ${id}`}</span>
                </InputRow>
              ))}
            </div>
          );
        },
      },
      {
        type: "legacy-fixture",
        manifest: { id: "legacy-fixture" },
        component: ({ canvasUi }: { canvasUi?: unknown }) => (
          <span>{canvasUi ? "收到新属性" : "原插件内容"}</span>
        ),
      },
    ],
  };
});

it("supplies the same frame to an opted-in plugin and remeasures reordered ports", async () => {
  const detail = canvas();
  const [framed, legacy] = detail.content.nodes;
  assert(framed && legacy);
  framed.type = "framed-fixture";
  legacy.type = "legacy-fixture";
  detail.content.edges = [];
  show(detail);

  const frame = screen.getByText("内容 a").closest(".workflow-node-frame");
  assert(frame);
  expect(screen.getByText("内容 undeclared")).toBeInTheDocument();
  expect(screen.queryByTitle("端口 undeclared")).not.toBeInTheDocument();
  expect(
    screen.getByText("原插件内容").closest(".workflow-node-frame"),
  ).toBeNull();

  const ids = () =>
    Array.from(frame.querySelectorAll("[data-handleid]"), (port) =>
      port.getAttribute("data-handleid"),
    );
  expect(ids()).toEqual(["a", "b"]);
  getFlow().updateNodeInternals.mockClear();
  fireEvent.click(screen.getByRole("button", { name: "换序" }));
  expect(ids()).toEqual(["b", "a"]);
  await waitFor(() =>
    expect(getFlow().updateNodeInternals).toHaveBeenCalledWith(framed.id),
  );
});

it.skipIf(!hasRunningHub)(
  "allows wiring a RunningHub output before it has a result",
  () => {
    const detail = canvas();
    const node = detail.content.nodes[0];
    assert(node);
    node.type = "runninghub-workflow";
    node.data = { label: "工作流" };
    show(detail);
    expect(screen.getByTitle("输出图片")).toHaveAttribute(
      "data-connectable-start",
      "true",
    );
  },
);

it.skipIf(!hasRunningHub)(
  "saves and reopens the same RunningHub port IDs and keeps the image anchor when the result is video",
  async () => {
    const detail = canvas();
    const [node, preview] = detail.content.nodes;
    assert(node && preview && node.data.outputs?.[1]);
    node.type = "runninghub-workflow";
    node.data.currentOutputId = "one";
    node.data.outputs[1].mimeType = "video/mp4";
    const fields = ["first", "second"].map((slotId) => ({
      slotId,
      nodeId: slotId,
      fieldName: "image",
      classType: "LoadImage",
      label: "同名图片字段",
      kind: "image",
      required: true,
    }));
    Object.assign(node.data, {
      definitionId: "workflow-1",
      revision: 1,
      workflowFields: fields,
    });
    for (const { slotId } of fields) {
      detail.content.nodes.push({
        id: slotId,
        type: "image-input",
        position: { x: -400, y: 0 },
        data: { label: slotId },
      });
      detail.content.edges.push({
        id: `edge-${slotId}`,
        source: slotId,
        target: node.id,
        sourceHandle: "image",
        targetHandle: slotId,
      });
    }
    const view = show(detail);
    const region = screen.getByRole("region", { name: node.id });
    expect(within(region).getByTitle("输入图片")).toHaveAttribute(
      "data-connectable-start",
      "true",
    );
    expect(
      Array.from(
        region.querySelectorAll(
          '[data-handlepos="left"][data-connectable-start="false"]',
        ),
        (port) => port.getAttribute("data-handleid"),
      ),
    ).toEqual(["first", "second"]);
    expect(
      screen.getAllByRole("button", { name: "同名图片字段" }),
    ).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "保存画布" }));
    const api = getApi();
    await waitFor(() => expect(api.saveWorkflowCanvas).toHaveBeenCalled());
    const saved = api.saveWorkflowCanvas.mock.calls.at(-1)?.[2];
    expect(saved.edges).toEqual(detail.content.edges);
    expect(saved.nodes[0].data).toMatchObject({
      definitionId: "workflow-1",
      revision: 1,
      workflowFields: fields,
    });
    view.unmount();
    show({ ...detail, content: saved, version: 2 });
    const anchor = screen
      .getByRole("region", { name: node.id })
      .querySelector('[data-handlepos="right"]');
    expect(anchor).toHaveAttribute("data-handleid", "image");
    expect(anchor).toHaveAttribute("data-connectable-start", "true");
    vi.stubGlobal(
      "URL",
      class extends URL {
        static createObjectURL = () => "blob:fixture-video";
        static revokeObjectURL = () => {};
      },
    );
    fireEvent.click(
      screen.getByRole("button", { name: "选择第 2 个生成结果" }),
    );
    await waitFor(() =>
      expect(anchor).toHaveAttribute("data-connectable-start", "false"),
    );
    expect(anchor).toBeInTheDocument();
    expect(getFlow().props.edges?.map((edge) => edge.id)).toEqual(
      detail.content.edges.map((edge) => edge.id),
    );
  },
);

it.skipIf(!hasRunningHub)(
  "assigns connections from one visible image port to stable, named positions",
  () => {
    const detail = canvas();
    const node = detail.content.nodes[0];
    assert(node);
    node.type = "runninghub-workflow";
    node.data.workflowFields = ["主体图", "背景图"].map((label, index) => ({
      slotId: `image-${index}`,
      nodeId: String(index),
      fieldName: "image",
      classType: "LoadImage",
      label,
      kind: "image",
      required: true,
    }));
    detail.content.edges = [];
    detail.content.nodes.push(
      {
        id: "source-a",
        type: "image-input",
        position: { x: -400, y: 0 },
        data: { label: "人物" },
      },
      {
        id: "source-b",
        type: "image-input",
        position: { x: -400, y: 200 },
        data: { label: "风景" },
      },
    );
    show(detail);
    const targetHandle = screen
      .getByTitle("输入图片")
      .getAttribute("data-handleid");
    const connect = (source: string) =>
      act(() =>
        getFlow().props.onConnect?.({
          source,
          target: node.id,
          sourceHandle: "image",
          targetHandle,
        }),
      );
    connect("source-b");
    expect(getFlow().props.edges).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "背景图" }));
    connect("source-a");
    expect(
      getFlow().props.edges?.map(({ source, targetHandle }) => [
        source,
        targetHandle,
      ]),
    ).toEqual([
      ["source-b", "image-1"],
      ["source-a", "image-0"],
    ]);
  },
);
