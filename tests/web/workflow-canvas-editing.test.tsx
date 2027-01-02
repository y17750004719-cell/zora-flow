import "@testing-library/jest-dom/vitest";
import assert from "node:assert/strict";
import { GeneratorComposer } from "@/components/canvas/generator-composer";
import { EditableProjectName } from "@/components/editable-project-name";
import { ModelSelect } from "@/components/ui/motif/model-select";
import { nodeRect } from "@/components/workflow/layer-frame/layer-frame-geometry";
import { LayerFramePanel } from "@/components/workflow/layer-frame/layer-frame-panel";
import type { WorkflowNode } from "@/components/workflow/types";
import { duplicateSelection } from "@/components/workflow/utils/history";
import { notifyDesignDocumentChanged } from "@/lib/project-tree-sync";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { computeLayerCompositionSignature } from "@zora/shared";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { canvas, getApi, getFlow, show } from "./workflow-canvas.fixtures";
const api = getApi();
const flow = getFlow();

it("isolates composer pointer and modifier events and commits only a non-IME Enter", () => {
  const node = canvas().content.nodes[0];
  assert(node);
  const detail = emptyCanvas();
  detail.content.nodes = [node];
  show(detail);
  const prompt = screen.getByRole("textbox", { name: "提示词" });
  const composer = prompt.closest("[data-generator-composer]");
  expect(composer).toHaveClass("nokey");
  const pointer = vi.fn();
  const key = vi.fn();
  window.addEventListener("pointerdown", pointer);
  window.addEventListener("keydown", key);
  try {
    fireEvent.pointerDown(prompt);
    expect(pointer).not.toHaveBeenCalled();
    expect(fireEvent.keyDown(prompt, { key: "Enter", isComposing: true })).toBe(
      true,
    );
    expect(fireEvent.keyDown(prompt, { key: "Enter", keyCode: 229 })).toBe(
      true,
    );
    expect(fireEvent.keyDown(prompt, { key: "Enter", shiftKey: true })).toBe(
      true,
    );
    expect(fireEvent.keyDown(prompt, { key: "Enter" })).toBe(false);
    expect(key).not.toHaveBeenCalled();
  } finally {
    window.removeEventListener("pointerdown", pointer);
    window.removeEventListener("keydown", key);
  }
});

it("protects modifier defaults and handles Enter when React delegates at document", () => {
  const rootDocument = document.implementation.createHTMLDocument();
  const root = createRoot(rootDocument);
  const generate = vi.fn();
  act(() =>
    root.render(
      <html lang="zh-CN">
        <head />
        <body>
          <GeneratorComposer
            position={{ x: 0, y: 0 }}
            onPromptChange={vi.fn()}
            onGenerate={generate}
            references={null}
            loading={false}
          >
            {null}
          </GeneratorComposer>
        </body>
      </html>,
    ),
  );
  const canvasKeydown = vi.fn((event: KeyboardEvent) => {
    if (event.shiftKey || event.metaKey || event.ctrlKey)
      event.preventDefault();
  });
  rootDocument.addEventListener("keydown", canvasKeydown);
  try {
    const prompt = rootDocument.querySelector('textarea[aria-label="提示词"]');
    assert(prompt);
    const press = (target: Element, init: KeyboardEventInit) =>
      fireEvent(
        target,
        new KeyboardEvent("keydown", {
          bubbles: true,
          cancelable: true,
          ...init,
        }),
      );
    for (const event of [
      { key: "Shift", shiftKey: true },
      { key: "Meta", metaKey: true },
      { key: "Control", ctrlKey: true },
    ]) {
      expect(press(rootDocument.body, event)).toBe(false);
      expect(press(prompt, event)).toBe(true);
    }
    expect(canvasKeydown).toHaveBeenCalledTimes(3);
    expect(press(prompt, { key: "Enter" })).toBe(false);
    expect(generate).toHaveBeenCalledTimes(1);
  } finally {
    rootDocument.removeEventListener("keydown", canvasKeydown);
    act(() => root.unmount());
  }
});

it("keeps IME drafts through StoreUpdater lag and synchronizes external prompt changes", () => {
  const change = vi.fn();
  const generate = vi.fn();
  const composer = (prompt: string) => (
    <GeneratorComposer
      position={{ x: 0, y: 0 }}
      prompt={prompt}
      onPromptChange={change}
      onGenerate={generate}
      references={null}
      loading={false}
    >
      {null}
    </GeneratorComposer>
  );
  const { rerender } = render(composer(""));
  const prompt = screen.getByRole("textbox", { name: "提示词" });
  fireEvent.change(prompt, { target: { value: "old" } });
  rerender(composer(""));
  expect(prompt).toHaveValue("old");
  expect(change).toHaveBeenCalledExactlyOnceWith("old");
  change.mockClear();

  fireEvent.compositionStart(prompt);
  for (const pinyin of ["h", "huan", "huanchengjumao"]) {
    fireEvent.change(prompt, { target: { value: pinyin } });
    rerender(composer(pinyin === "h" ? "" : "old"));
    expect(prompt).toHaveValue(pinyin);
  }
  rerender(composer("组合期间的外部模板"));
  expect(prompt).toHaveValue("huanchengjumao");
  expect(fireEvent.keyDown(prompt, { key: "Enter" })).toBe(true);
  expect(generate).not.toHaveBeenCalled();
  expect(change).not.toHaveBeenCalled();

  fireEvent.compositionEnd(prompt, {
    data: "换成橘猫",
    target: { value: "换成橘猫" },
  });
  expect(prompt).toHaveValue("换成橘猫");
  expect(change).toHaveBeenCalledExactlyOnceWith("换成橘猫");
  rerender(composer("组合期间的外部模板"));
  expect(prompt).toHaveValue("换成橘猫");
  expect(fireEvent.keyDown(prompt, { key: "Enter" })).toBe(false);
  expect(generate).toHaveBeenCalledTimes(1);

  rerender(composer("换成橘猫"));
  expect(prompt).toHaveValue("换成橘猫");
  for (const external of ["撤销后的提示词", "", "另一个节点的提示词"]) {
    rerender(composer(external));
    expect(prompt).toHaveValue(external);
  }
  expect(change).toHaveBeenCalledTimes(1);
});

it("preserves Shift+Enter and the model dialog's keyboard input", async () => {
  const user = userEvent.setup();
  const generate = vi.fn();
  const select = vi.fn();
  render(
    <GeneratorComposer
      position={{ x: 0, y: 0 }}
      onPromptChange={vi.fn()}
      onGenerate={generate}
      references={null}
      loading={false}
    >
      <ModelSelect
        ariaLabel="选择模型"
        groups={[
          {
            id: "images",
            label: "图像",
            models: [
              { id: "cat", name: "Cat" },
              { id: "dog", name: "Dog" },
            ],
          },
        ]}
        onValueChange={select}
      />
    </GeneratorComposer>,
  );
  const prompt = screen.getByRole("textbox", { name: "提示词" });
  await user.type(prompt, "first{Shift>}{Enter}{/Shift}second");
  expect(prompt).toHaveValue("first\nsecond");
  expect(generate).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "选择模型" }));
  const dialog = await screen.findByRole("dialog", { name: "选择模型" });
  const search = within(dialog).getByRole("searchbox", { name: "搜索模型" });
  await user.type(search, "Dog");
  expect(search).toHaveValue("Dog");
  await user.keyboard("{ArrowDown}{Enter}");
  expect(select).toHaveBeenCalledExactlyOnceWith("dog");
  expect(generate).not.toHaveBeenCalled();
});

it("keeps the composer rigidly anchored below the node across canvas edges", () => {
  const measurements = [
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(650),
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600),
  ];
  try {
    const detail = emptyCanvas();
    const node = canvas().content.nodes[0];
    assert(node);
    detail.content.nodes = [
      { ...node, width: 300, height: 300, position: { x: 540, y: 490 } },
    ];
    const view = show(detail);
    const composer = view.container.querySelector("[data-generator-composer]");
    expect(composer?.parentElement?.parentElement).toHaveClass(
      "z-[25]",
      "overflow-hidden",
    );
    expect(composer).toHaveStyle({
      left: "690px",
      top: "798px",
      transform: "translateX(-50%)",
    });
    act(() =>
      flow.props.onNodesChange?.([
        { type: "position", id: node.id, position: { x: -600, y: -600 } },
      ]),
    );
    expect(composer).toHaveStyle({ left: "-450px", top: "-292px" });
  } finally {
    for (const measurement of measurements) measurement.mockRestore();
  }
});

it("keeps canvas multi-selection shortcuts out of project and layer rename fields", () => {
  render(
    <>
      <EditableProjectName
        accessToken="token"
        projectId="project"
        initialName="项目一"
      />
      <LayerFramePanel
        layers={[
          {
            id: "layer",
            name: "图层一",
            assetId: "asset",
            x: 0,
            y: 0,
            width: 10,
            height: 10,
            naturalWidth: 10,
            naturalHeight: 10,
            zIndex: 0,
            visible: true,
            locked: false,
          },
        ]}
        selected={undefined}
        onSelect={vi.fn()}
        onChange={vi.fn()}
        left={0}
        top={0}
      />
    </>,
  );
  fireEvent.click(screen.getByRole("button", { name: "项目一" }));
  const names = [
    screen.getByDisplayValue("项目一"),
    screen.getByRole("textbox", { name: "重命名 图层一" }),
  ];
  const canvasShortcut = vi.fn((event: KeyboardEvent) =>
    event.preventDefault(),
  );
  window.addEventListener("keydown", canvasShortcut);
  try {
    for (const name of names) {
      expect(name.closest(".nokey")).toBeInTheDocument();
      for (const [key, flag] of [
        ["Shift", "shiftKey"],
        ["Meta", "metaKey"],
        ["Control", "ctrlKey"],
      ] as const) {
        expect(fireEvent.keyDown(name, { key, [flag]: true })).toBe(true);
      }
    }
    expect(canvasShortcut).not.toHaveBeenCalled();
  } finally {
    window.removeEventListener("keydown", canvasShortcut);
  }
});

it("falls back to positive node bounds for layer drops", () => {
  expect(
    nodeRect({
      id: "image",
      type: "image-input",
      position: { x: 0, y: 0 },
      width: 0,
      height: -1,
      measured: { width: 64, height: 0 },
      data: { label: "图片" },
    }),
  ).toEqual({ x: 0, y: 0, width: 64, height: 320 });
});

it("duplicates ready frames and other nodes while skipping unfinished frames", () => {
  const frames = (["queued", "running", "failed", "succeeded"] as const).map(
    (status): WorkflowNode => ({
      id: status,
      type: "layer-frame",
      selected: true,
      position: { x: 0, y: 0 },
      data: { label: status, status },
    }),
  );
  const image: WorkflowNode = {
    id: "image",
    type: "image-input",
    selected: true,
    position: { x: 0, y: 0 },
    data: { label: "image" },
  };
  const nodes = [...frames, image];
  const result = duplicateSelection({ nodes, edges: [] });
  expect(result.nodes.slice(nodes.length)).toMatchObject([
    { type: "layer-frame", data: { label: "succeeded", status: "succeeded" } },
    { type: "image-input", data: { label: "image" } },
  ]);
});

function emptyCanvas() {
  const detail = canvas();
  detail.content.nodes = [];
  detail.content.edges = [];
  return detail;
}

describe("workflow editing and persistence", () => {
  it("duplicates a ready frame as editable and protects it from deletion until editing ends", async () => {
    const detail = canvas();
    const layers = [
      {
        id: "layer",
        name: "图层",
        assetId: "asset-one",
        x: 0,
        y: 0,
        width: 100,
        height: 100,
        naturalWidth: 100,
        naturalHeight: 100,
        zIndex: 0,
        visible: true,
        locked: false,
      },
    ];
    const data = {
      label: "图层画板",
      status: "succeeded" as const,
      canvasWidth: 100,
      canvasHeight: 100,
      layers,
      assetId: "composite",
      jobId: "old-job",
      originJobId: "old-job",
      error: "old error",
    };
    const signature = computeLayerCompositionSignature(data);
    detail.content.nodes.push({
      id: "frame",
      type: "layer-frame",
      position: { x: 500, y: 300 },
      data: { ...data, compositeSignature: signature },
    });
    const view = show(detail);
    const getNode = (id: string) =>
      flow.props.nodes?.find((node) => node.id === id);
    const originalFrame = getNode("frame");
    assert(originalFrame);
    act(() =>
      flow.props.onNodesChange?.([
        {
          type: "replace",
          id: originalFrame.id,
          item: {
            ...originalFrame,
            selected: true,
            data: {
              ...originalFrame.data,
              imageAction: {
                kind: "decompose",
                requestId: "455900d7-b812-4c9c-bffc-ebcc65ce55a4",
                sourceNodeId: "generator",
                imageAssetId: "8e277f81-950f-4012-bac4-5e60b06999f9",
              },
            },
          },
        },
      ]),
    );
    fireEvent.keyDown(window, { key: "d", ctrlKey: true });
    const clone = flow.props.nodes?.find(
      (node) => node.type === "layer-frame" && node.id !== "frame",
    );
    assert(clone);
    expect(clone.data).toMatchObject({
      assetId: "composite",
      compositeSignature: signature,
      canvasWidth: 100,
      canvasHeight: 100,
      status: "succeeded",
      jobId: undefined,
      originJobId: undefined,
      error: undefined,
      imageAction: undefined,
    });
    expect(clone.data.layers?.[0]).toMatchObject({
      ...layers[0],
      id: expect.any(String),
    });
    expect(clone.data.layers?.[0]?.id).not.toBe("layer");
    const stage = view.container.querySelectorAll(".layer-frame-stage")[1];
    assert(stage);
    fireEvent.doubleClick(stage);
    expect(stage).toHaveClass("nodrag");

    const generator = getNode("generator");
    assert(generator);
    const edges = [
      { id: "kept-edge", source: "frame", target: clone.id },
      { id: "removed-edge", source: clone.id, target: generator.id },
    ];
    expect(flow.props.deleteKeyCode).toEqual(["Backspace", "Delete"]);
    await expect(
      flow.props.onBeforeDelete?.({ nodes: [clone, generator], edges }),
    ).resolves.toEqual({ nodes: [generator], edges: [edges[1]] });

    const dialog = document.createElement("dialog");
    dialog.open = true;
    const editable = document.createElement("div");
    editable.setAttribute("contenteditable", "");
    view.container.append(dialog, editable);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(stage).toHaveClass("nodrag");
    dialog.remove();
    fireEvent.keyDown(editable, { key: "Escape" });
    expect(stage).toHaveClass("nodrag");
    editable.remove();

    const edge = flow.props.edges?.[0];
    assert(edge);
    act(() => {
      flow.props.onEdgesChange?.([
        { type: "select", id: edge.id, selected: true },
      ]);
      flow.props.onEdgeClick?.(
        { clientX: 10, clientY: 10 } as React.MouseEvent,
        edge,
      );
    });
    expect(
      screen.getByRole("button", { name: "删除连线" }),
    ).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("button", { name: "删除连线" })).toBeNull();
    expect(stage).toHaveClass("nodrag");

    act(() =>
      flow.props.onNodesChange?.([
        {
          type: "position",
          id: clone.id,
          position: { x: -1000, y: -1000 },
        },
      ]),
    );
    expect(screen.getByText("正在编辑图层")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "完成编辑" }));
    expect(stage).not.toHaveClass("nodrag");
    await expect(
      flow.props.onBeforeDelete?.({ nodes: [clone], edges }),
    ).resolves.toBe(true);
    act(() => flow.props.onNodesChange?.([{ type: "remove", id: clone.id }]));
    expect(getNode(clone.id)).toBeUndefined();
  });

  it.each(["dialog", "local editor"])(
    "does not auto-edit over an active %s",
    (overlay) => {
      const detail = emptyCanvas();
      detail.content.nodes.push({
        id: "pending",
        type: "layer-frame",
        position: { x: 0, y: 0 },
        data: { label: "拆图层", status: "running" },
      });
      const view = show(detail);
      const blocker = document.createElement(
        overlay === "dialog" ? "dialog" : "span",
      );
      blocker.setAttribute(
        overlay === "dialog" ? "open" : "data-workflow-local-editor",
        "",
      );
      view.container.append(blocker);
      const pending = flow.props.nodes?.[0];
      assert(pending);
      act(() =>
        flow.props.onNodesChange?.([
          {
            type: "replace",
            id: pending.id,
            item: {
              ...pending,
              data: {
                ...pending.data,
                status: "succeeded",
                canvasWidth: 100,
                canvasHeight: 100,
              },
            },
          },
        ]),
      );
      const stage = view.container.querySelector(".layer-frame-stage");
      expect(stage).not.toBeNull();
      expect(stage).not.toHaveClass("nodrag");
      blocker.remove();
      fireEvent.doubleClick(stage as Element);
      expect(stage).toHaveClass("nodrag");
    },
  );

  it.each([true, false])(
    "shows one edit entry (pinned: %s) and exits editing from the canvas controls",
    async (pinned) => {
      const detail = emptyCanvas();
      const data = {
        label: "拆图层结果",
        status: "succeeded" as const,
        assetId: "composite",
        canvasWidth: 100,
        canvasHeight: 100,
        layers: [
          {
            id: "layer",
            name: "图层一",
            assetId: "layer-asset",
            x: 0,
            y: 0,
            width: 100,
            height: 100,
            naturalWidth: 100,
            naturalHeight: 100,
            zIndex: 0,
            visible: true,
            locked: false,
          },
        ],
      };
      detail.content.nodes.push({
        id: "frame",
        type: "layer-frame",
        position: { x: 300, y: 240 },
        data: {
          ...data,
          compositeSignature: computeLayerCompositionSignature(data),
        },
      });
      detail.content.nodes.push({
        id: "external",
        type: "image-input",
        position: { x: 30, y: 30 },
        data: { label: "外部图片", assetId: "outside", mimeType: "image/png" },
      });
      const key = "zora:selection-toolbar-preference";
      localStorage.setItem(
        key,
        JSON.stringify({
          pinned: pinned ? ["download", "decompose"] : ["download"],
          seen: [
            "markers",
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
      const width = vi
        .spyOn(HTMLElement.prototype, "clientWidth", "get")
        .mockReturnValue(1000);
      const height = vi
        .spyOn(HTMLElement.prototype, "clientHeight", "get")
        .mockReturnValue(800);
      try {
        const view = show(detail);
        const stage = view.container.querySelector(".layer-frame-stage");
        assert(stage);
        act(() =>
          flow.props.onNodesChange?.([
            { type: "select", id: "frame", selected: true },
          ]),
        );
        const toolbar = () =>
          within(screen.getByRole("toolbar", { name: "图片工具" }));
        const edit = () => toolbar().getByRole("button", { name: "编辑图层" });
        expect(toolbar().getAllByRole("button")[pinned ? 1 : 0]).toBe(edit());
        expect(
          screen.queryByRole("complementary", { name: "图层列表" }),
        ).toBeNull();
        expect(screen.queryByRole("button", { name: "合并为图片" })).toBeNull();

        fireEvent.click(toolbar().getByRole("button", { name: "更多工具" }));
        const menu = await screen.findByRole("menu");
        expect(
          within(menu).queryByRole("menuitem", { name: /拆图层|编辑图层/ }),
        ).toBeNull();
        fireEvent.keyDown(menu, { key: "Escape" });
        await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

        fireEvent.click(edit());
        const panel = () =>
          screen.getByRole("complementary", { name: "图层列表" });
        const finish = () => screen.getByRole("button", { name: "完成编辑" });
        const editBar = () => screen.getByRole("toolbar", { name: "图层编辑" });
        const editButtons = () =>
          within(editBar())
            .getAllByRole("button")
            .map((button) => button.textContent);
        const editTop = editBar().style.top;
        expect(panel()).toBeInTheDocument();
        expect(editButtons()).toEqual(["图层列表", "完成编辑"]);
        expect(screen.queryByRole("toolbar", { name: "图片工具" })).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "图层列表" }));
        expect(
          screen.queryByRole("complementary", { name: "图层列表" }),
        ).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "图层列表" }));
        const rename = within(panel()).getByRole("textbox", {
          name: "重命名 图层一",
        });
        act(() => rename.focus());
        fireEvent.keyDown(rename, { key: "Escape" });
        expect(finish()).toBeInTheDocument();
        expect(
          screen.getAllByRole("toolbar", { name: "图层编辑" }),
        ).toHaveLength(1);
        expect(screen.queryByRole("toolbar", { name: "图片工具" })).toBeNull();
        expect(editButtons()).toEqual(["移出画板", "图层列表", "完成编辑"]);
        const icons = [
          ["移出画板", "external-link"],
          ["图层列表", "layers"],
          ["完成编辑", "check"],
        ] as const;
        for (const [name, icon] of icons) {
          expect(
            within(editBar())
              .getByRole("button", { name })
              .querySelector(
                `svg.lucide-${icon}[aria-hidden="true"][width="16"]`,
              ),
          ).toBeTruthy();
        }
        expect(editBar().style.top).toBe(editTop);
        fireEvent.click(
          within(panel()).getByRole("button", { name: "锁定图层" }),
        );
        expect(editButtons()).toEqual(["图层列表", "完成编辑"]);
        fireEvent.click(
          within(panel()).getByRole("button", { name: "解锁图层" }),
        );
        expect(editButtons()).toEqual(["移出画板", "图层列表", "完成编辑"]);

        fireEvent.click(
          within(panel()).getByRole("button", { name: "删除图层" }),
        );
        expect(
          screen.getByRole("dialog", { name: "删除图层" }),
        ).toBeInTheDocument();
        fireEvent.keyDown(document.activeElement ?? document.body, {
          key: "Escape",
        });
        expect(stage).toHaveClass("nodrag");
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

        fireEvent.keyDown(window, { key: "Escape" });
        expect(stage).not.toHaveClass("nodrag");
        fireEvent.doubleClick(stage);
        expect(panel()).toBeInTheDocument();
        fireEvent.click(finish());
        expect(edit()).toBeInTheDocument();
        fireEvent.click(edit());
        act(() => {
          flow.props.onPaneClick?.({} as React.MouseEvent);
          flow.props.onNodesChange?.([
            { type: "select", id: "frame", selected: false },
          ]);
        });
        expect(stage).toHaveClass("ring-primary");
        expect(panel()).toBeInTheDocument();
        act(() =>
          flow.props.onNodesChange?.([
            { type: "select", id: "external", selected: true },
          ]),
        );
        const external = flow.props.nodes?.find(({ id }) => id === "external");
        assert(external);
        const dragEvent = new MouseEvent("mousemove");
        act(() =>
          flow.props.onNodeDragStart?.(dragEvent, external, [external]),
        );
        expect(stage).toHaveClass("ring-primary");
        expect(finish()).toBeInTheDocument();
        expect(panel()).toBeInTheDocument();
        expect(screen.queryByRole("toolbar", { name: "图片工具" })).toBeNull();
        act(() => flow.props.onNodeDragStop?.(dragEvent, external, [external]));
        fireEvent.click(
          within(panel()).getByRole("button", { name: "选中 图层一" }),
        );
        fireEvent.click(
          within(editBar()).getByRole("button", { name: "移出画板" }),
        );
        expect(flow.props.nodes).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              id: "frame",
              data: expect.objectContaining({ layers: [] }),
            }),
            expect.objectContaining({
              type: "image-input",
              data: expect.objectContaining({ assetId: "layer-asset" }),
            }),
          ]),
        );
        expect(finish()).toBeInTheDocument();
        fireEvent.click(finish());
        expect(screen.queryByRole("toolbar", { name: "图层编辑" })).toBeNull();
      } finally {
        localStorage.removeItem(key);
        width.mockRestore();
        height.mockRestore();
      }
    },
  );

  it("copies a generation result at the pointer and removes only the layer on undo", () => {
    const detail = canvas();
    detail.content.nodes.push({
      id: "frame",
      type: "layer-frame",
      position: { x: 500, y: 300 },
      width: 200,
      height: 200,
      data: {
        label: "图层画板",
        status: "succeeded",
        canvasWidth: 200,
        canvasHeight: 200,
        layers: [],
      },
    });
    const view = show(detail);
    const getNode = (id: string) =>
      flow.props.nodes?.find((node) => node.id === id);
    const generator = getNode("generator");
    assert(generator);
    const event = new MouseEvent("mousemove", { clientX: 580, clientY: 390 });
    // The cursor is over the frame while the generator card's center stays outside it.
    const position = { x: 200, y: 280 };
    const moving = { ...generator, position };
    act(() => flow.props.onNodeDragStart?.(event, generator, [generator]));
    act(() => {
      flow.props.onNodesChange?.([
        { type: "position", id: generator.id, position, dragging: true },
      ]);
      flow.props.onNodeDrag?.(event, moving, [moving]);
    });
    expect(screen.getByText("松手加入画板")).toBeInTheDocument();
    act(() => flow.props.onNodeDragStop?.(event, moving, [moving]));
    const layers = getNode("frame")?.data.layers;
    expect(layers).toHaveLength(1);
    const layer = layers?.[0];
    assert(layer);
    expect(layer.assetId).toBe("asset-two");
    expect(layer.x + layer.width / 2).toBe(80);
    expect(layer.y + layer.height / 2).toBe(90);
    expect(view.container.querySelector(".layer-frame-stage")).toHaveClass(
      "ring-primary",
    );
    expect(getNode(generator.id)?.position).toEqual(generator.position);
    expect(getNode(generator.id)?.dragging).toBe(false);
    expect(getNode(generator.id)?.data).toEqual(generator.data);
    expect(flow.props.edges).toEqual(detail.content.edges);

    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    expect(getNode("frame")?.data.layers).toEqual([]);
    expect(getNode(generator.id)?.position).toEqual(generator.position);
    expect(getNode(generator.id)?.data).toEqual(generator.data);
    expect(flow.props.edges).toEqual(detail.content.edges);
  });

  it("highlights only the current interaction mode while creation buttons remain actions", () => {
    show(emptyCanvas());
    const selection = screen.getByRole("button", { name: "选择 (V)" });
    const hand = screen.getByRole("button", { name: "拖拽画布 (H)" });
    const follow = screen.getByRole("button", { name: "跟随助手" });
    const pressedTools = () =>
      screen
        .getAllByRole("button", { pressed: true })
        .filter((button) => button !== follow);
    expect(follow).toHaveAttribute("aria-pressed", "true");
    expect(pressedTools()).toEqual([selection]);

    fireEvent.click(hand);
    expect(pressedTools()).toEqual([hand]);
    expect(flow.props.nodesDraggable).toBe(false);

    for (const name of ["图片生成", "视频生成"]) {
      const button = screen.getByRole("button", { name });
      fireEvent.click(button);
      expect(button).not.toHaveAttribute("aria-pressed");
      expect(pressedTools()).toEqual([selection]);
    }
    expect(flow.props.nodes).toHaveLength(2);
    expect(flow.props.nodesDraggable).toBe(true);
    act(() =>
      flow.props.onNodesChange?.(
        (flow.props.nodes ?? []).map((node) => ({
          type: "select" as const,
          id: node.id,
          selected: true,
        })),
      ),
    );
    expect(pressedTools()).toEqual([selection]);
    expect(
      screen.getByRole("button", { name: "图片素材" }),
    ).not.toHaveAttribute("aria-pressed");
  });

  it("uses the shared bottom bar with disabled panel placeholders and working zoom actions", () => {
    show(emptyCanvas());
    expect(screen.getByRole("button", { name: "Layers" })).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Generated files" }),
    ).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    expect(flow.zoomTo).toHaveBeenLastCalledWith(1.1, { duration: 180 });
    fireEvent.click(screen.getByRole("button", { name: "Zoom out" }));
    expect(flow.zoomTo).toHaveBeenLastCalledWith(1 / 1.1, { duration: 180 });
    fireEvent.click(screen.getByRole("button", { name: "Zoom level" }));
    fireEvent.click(screen.getByRole("button", { name: "50%" }));
    expect(flow.zoomTo).toHaveBeenLastCalledWith(0.5, { duration: 180 });
    expect(screen.queryByText("Fit All")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Zoom level" }));
    fireEvent.click(screen.getByRole("button", { name: "Fit All" }));
    expect(flow.fitView).toHaveBeenCalledWith(
      expect.objectContaining({ padding: expect.any(Object) }),
    );
  });

  it("saves the chosen background and restores it when reopening the workflow", async () => {
    const detail = emptyCanvas();
    const view = show(detail);
    fireEvent.click(screen.getByRole("button", { name: "Background color" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Set background to #d3f256" }),
    );
    expect(flow.props.style?.backgroundColor).toBe("#d3f256");
    fireEvent.click(screen.getByRole("button", { name: "保存画布" }));
    await waitFor(() => expect(screen.getByText("已保存")).toBeInTheDocument());
    const stored = api.saveWorkflowCanvas.mock.calls.at(-1)?.[2];
    expect(stored.backgroundColor).toBe("#d3f256");
    view.unmount();
    show({ ...detail, content: stored, version: 2 });
    expect(flow.props.style?.backgroundColor).toBe("#d3f256");
    expect(screen.getByText("已保存")).toBeInTheDocument();
  });

  it("opens an empty canvas without fetching jobs or writing unchanged content", () => {
    show(emptyCanvas());
    expect(flow.props.nodes).toEqual([]);
    expect(screen.getByText("已保存")).toBeInTheDocument();
    expect(api.fetchJob).not.toHaveBeenCalled();
    expect(api.fetchWorkflowCanvas).not.toHaveBeenCalled();
    expect(api.saveWorkflowCanvas).not.toHaveBeenCalled();
  });

  it("adds generation and preview nodes, selects the latest and saves after 1.5 seconds of inactivity", async () => {
    vi.useFakeTimers();
    show(emptyCanvas());
    for (const name of ["图片生成", "视频生成", "图片预览"]) {
      fireEvent.click(screen.getByRole("button", { name }));
      await act(() => vi.advanceTimersByTimeAsync(1000));
      expect(api.saveWorkflowCanvas).not.toHaveBeenCalled();
    }
    const nodes = flow.props.nodes;
    expect(nodes?.map((node) => node.type)).toEqual([
      "image-generator",
      "video-generator",
      "image-preview",
    ]);
    expect(
      nodes?.filter((node) => node.selected).map((node) => node.type),
    ).toEqual(["image-preview"]);
    await act(() => vi.advanceTimersByTimeAsync(499));
    expect(api.saveWorkflowCanvas).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(api.saveWorkflowCanvas).toHaveBeenCalledTimes(1);
    expect(api.saveWorkflowCanvas.mock.calls[0]?.[2].nodes).toHaveLength(3);
  });

  it("accepts image connections, rejects preview sources, duplicates and cycles", async () => {
    const detail = emptyCanvas();
    detail.content.nodes = [
      {
        id: "input",
        type: "image-input",
        position: { x: 0, y: 0 },
        data: { label: "素材" },
      },
      {
        id: "generate",
        type: "image-generator",
        position: { x: 400, y: 0 },
        data: { label: "生成" },
      },
      {
        id: "preview",
        type: "image-preview",
        position: { x: 800, y: 0 },
        data: { label: "预览" },
      },
    ];
    show(detail);
    const connection = {
      source: "input",
      target: "generate",
      sourceHandle: "image",
      targetHandle: "image",
    };
    expect(flow.props.isValidConnection?.(connection)).toBe(true);
    act(() => flow.props.onConnect?.(connection));
    expect(flow.props.edges).toHaveLength(1);
    for (const invalid of [connection, { ...connection, source: "preview" }]) {
      expect(flow.props.isValidConnection?.(invalid)).toBe(false);
      act(() => flow.props.onConnect?.(invalid));
      expect(flow.props.edges).toHaveLength(1);
    }
    fireEvent.click(screen.getByRole("button", { name: "保存画布" }));
    await waitFor(() => expect(api.saveWorkflowCanvas).toHaveBeenCalled());
    expect(api.saveWorkflowCanvas.mock.calls[0]?.[2].edges).toHaveLength(1);
  });

  it("exits reference selection from the prompt without auto-editing a completed frame", () => {
    const detail = emptyCanvas();
    detail.content.nodes = [
      {
        id: "input",
        type: "image-input",
        position: { x: 0, y: 0 },
        data: { label: "素材", assetId: "asset-input" },
      },
      {
        id: "generator",
        type: "image-generator",
        position: { x: 400, y: 0 },
        data: { label: "生成", outputs: [] },
      },
      {
        id: "pending",
        type: "layer-frame",
        position: { x: 700, y: 0 },
        data: { label: "拆图层", status: "running" },
      },
    ];
    show(detail);
    const composer = document.querySelector(
      '[data-generator-composer="image"]',
    );
    assert(composer instanceof HTMLElement);
    fireEvent.click(
      within(composer).getByRole("button", { name: "上传参考图" }),
    );
    fireEvent.click(screen.getByRole("menuitem", { name: "从画布选择" }));
    expect(screen.getByText("图片/视频选择模式")).toBeInTheDocument();
    const pending = flow.props.nodes?.find(({ id }) => id === "pending");
    assert(pending);
    act(() =>
      flow.props.onNodesChange?.([
        {
          id: pending.id,
          type: "replace",
          item: { ...pending, data: { ...pending.data, status: "succeeded" } },
        },
      ]),
    );
    expect(document.querySelector(".layer-frame-stage")).not.toHaveClass(
      "nodrag",
    );
    fireEvent.keyDown(screen.getByPlaceholderText("今天我们要创作什么"), {
      key: "Escape",
    });
    expect(screen.queryByText("图片/视频选择模式")).not.toBeInTheDocument();
    expect(flow.props.elementsSelectable).toBe(true);
    expect(flow.props.selectionMode).toBe("partial");
    expect(document.querySelector(".layer-frame-stage")).not.toHaveClass(
      "nodrag",
    );
  });

  it("shows scissors only on a line click, follows the click position and disconnects persisted data", async () => {
    show();
    await waitFor(() =>
      expect(
        within(screen.getByRole("region", { name: "preview" })).getByRole(
          "img",
        ),
      ).toBeInTheDocument(),
    );
    expect(
      screen.queryByRole("button", { name: "删除连线" }),
    ).not.toBeInTheDocument();
    flow.screenToFlowPosition.mockReturnValue({ x: 150, y: 25 });
    const clickEdge = (clientX: number, clientY: number) => {
      const edge = flow.props.edges?.[0];
      assert(edge);
      act(() => {
        flow.props.onEdgesChange?.([
          { type: "select", id: edge.id, selected: true },
        ]);
        flow.props.onEdgeClick?.(
          { clientX, clientY } as React.MouseEvent,
          edge,
        );
      });
    };
    clickEdge(400, 200);
    const scissors = screen.getByRole("button", { name: "删除连线" });
    expect(flow.screenToFlowPosition).toHaveBeenLastCalledWith({
      x: 400,
      y: 200,
    });
    expect(scissors.style.transform).toContain("translate(150px, 25px)");
    expect(flow.deleteElements).not.toHaveBeenCalled();
    flow.screenToFlowPosition.mockReturnValue({ x: 180, y: 40 });
    clickEdge(460, 230);
    expect(scissors.style.transform).toContain("translate(180px, 40px)");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(
      screen.queryByRole("button", { name: "删除连线" }),
    ).not.toBeInTheDocument();
    expect(flow.props.edges).toHaveLength(1);
    clickEdge(460, 230);
    fireEvent.click(screen.getByRole("button", { name: "删除连线" }));
    expect(flow.deleteElements).toHaveBeenCalledWith({
      edges: [{ id: "edge" }],
    });
    expect(flow.props.edges).toEqual([]);
    expect(screen.getByText("连接图片节点以预览")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "删除连线" }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "保存画布" }));
    await waitFor(() => expect(api.saveWorkflowCanvas).toHaveBeenCalled());
    expect(api.saveWorkflowCanvas.mock.calls.at(-1)?.[2].edges).toEqual([]);
  });

  it("does not send disconnected inputs when a generation is waiting for its initial save", async () => {
    const detail = emptyCanvas();
    detail.content.nodes = [
      {
        id: "input",
        type: "image-input",
        position: { x: 0, y: 0 },
        data: {
          label: "素材",
          assetId: "input-asset",
        },
      },
      {
        id: "generator",
        type: "image-generator",
        position: { x: 400, y: 0 },
        data: { label: "生成", prompt: "draw a penguin", outputs: [] },
      },
    ];
    detail.content.edges = [
      { id: "input-edge", source: "input", target: "generator" },
    ];
    api.createImageGenerationJob.mockResolvedValue({
      job: { id: "new-job", status: "queued" },
    });
    api.fetchJob.mockResolvedValue({
      job: { id: "new-job", status: "queued" },
    });
    let finishSave!: () => void;
    api.saveWorkflowCanvas.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishSave = () => resolve({ version: 2 });
        }),
    );
    show(detail);
    fireEvent.click(screen.getByRole("button", { name: "生成图片" }));
    await waitFor(() => expect(api.saveWorkflowCanvas).toHaveBeenCalled());
    act(() =>
      flow.props.onEdgesChange?.([{ type: "remove", id: "input-edge" }]),
    );
    await act(async () => finishSave());
    await waitFor(() =>
      expect(api.createImageGenerationJob).toHaveBeenCalled(),
    );
    expect(api.createImageGenerationJob.mock.calls[0]?.[1]).not.toHaveProperty(
      "input_images",
    );
  });

  it("serializes saves in order, uses the new version, and keeps edits made during a save", async () => {
    const detail = emptyCanvas();
    let finish!: (value: { version: number }) => void;
    api.saveWorkflowCanvas.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    show(detail);
    fireEvent.click(screen.getByRole("button", { name: "图片预览" }));
    fireEvent.click(screen.getByRole("button", { name: "保存画布" }));
    await waitFor(() =>
      expect(api.saveWorkflowCanvas).toHaveBeenCalledTimes(1),
    );
    fireEvent.click(screen.getByRole("button", { name: "图片预览" }));
    await act(async () => finish({ version: 2 }));
    expect(screen.getByText("未保存")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "保存画布" }));
    await waitFor(() => expect(screen.getByText("已保存")).toBeInTheDocument());
    expect(api.saveWorkflowCanvas.mock.calls[1]?.[3]).toBe(2);
    expect(api.saveWorkflowCanvas.mock.calls[1]?.[2].nodes).toHaveLength(2);
  });

  it("keeps edits and shows a conflict error until a successful manual retry", async () => {
    api.saveWorkflowCanvas.mockRejectedValueOnce(new Error("画布版本冲突"));
    show(emptyCanvas());
    fireEvent.click(screen.getByRole("button", { name: "图片预览" }));
    fireEvent.click(screen.getByRole("button", { name: "保存画布" }));
    await waitFor(() =>
      expect(screen.getByText("保存失败")).toBeInTheDocument(),
    );
    expect(screen.getByRole("alert")).toHaveTextContent("画布版本冲突");
    const dirty = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(dirty);
    expect(dirty.defaultPrevented).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "保存画布" }));
    await waitFor(() => expect(screen.getByText("已保存")).toBeInTheDocument());
    const clean = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(clean);
    expect(clean.defaultPrevented).toBe(false);
  });

  it("saves deleted nodes and the last viewport after moving the canvas", async () => {
    show();
    assert(flow.props.onMoveEnd);
    act(() => {
      flow.props.onNodesChange?.([{ type: "remove", id: "generator" }]);
      flow.props.onEdgesChange?.([{ type: "remove", id: "edge" }]);
      flow.props.onMoveEnd?.(null, { x: 99, y: 20, zoom: 0.5 });
    });
    fireEvent.click(screen.getByRole("button", { name: "保存画布" }));
    await waitFor(() => expect(api.saveWorkflowCanvas).toHaveBeenCalled());
    const stored = api.saveWorkflowCanvas.mock.calls.at(-1)?.[2];
    expect(stored.nodes.map((node: { id: string }) => node.id)).toEqual([
      "preview",
    ]);
    expect(stored.edges).toEqual([]);
    expect(stored.viewport).toEqual({ x: 99, y: 20, zoom: 0.5 });
  });

  it("rebases a 409 caused by an Agent append and saves local moves without losing the result", async () => {
    const detail = canvas();
    const result = {
      id: "agent-background-job",
      type: "image-generator" as const,
      position: { x: 900, y: 0 },
      data: {
        label: "Agent result",
        origin: "agent" as const,
        outputs: [
          {
            id: "result",
            assetId: "new-asset",
            mimeType: "image/png",
            width: 32,
            height: 32,
            createdAt: "2026-11-11T00:00:00Z",
            jobId: "background-job",
          },
        ],
      },
    };
    api.fetchWorkflowCanvas.mockResolvedValue({
      canvas: {
        ...detail,
        version: 2,
        content: {
          ...detail.content,
          nodes: [...detail.content.nodes, result],
        },
      },
    });
    api.saveWorkflowCanvas
      .mockRejectedValueOnce(
        Object.assign(new Error("conflict"), {
          code: "canvas_version_conflict",
        }),
      )
      .mockResolvedValueOnce({ version: 3 });
    show(detail);
    act(() =>
      flow.props.onNodesChange?.([
        { type: "position", id: "generator", position: { x: 70, y: 90 } },
      ]),
    );
    fireEvent.click(screen.getByRole("button", { name: "保存画布" }));
    await waitFor(() => expect(screen.getByText("已保存")).toBeInTheDocument());
    expect(api.saveWorkflowCanvas).toHaveBeenCalledTimes(2);
    const saved = api.saveWorkflowCanvas.mock.calls[1];
    expect(saved?.[3]).toBe(2);
    expect(saved?.[2].nodes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "generator",
          position: { x: 70, y: 90 },
        }),
        expect.objectContaining({ id: result.id }),
      ]),
    );
  });

  it("keeps a divergent draft across reload and checks the new base version when explicitly saving it", async () => {
    window.localStorage.clear();
    const detail = canvas();
    const remote = {
      ...detail,
      version: 2,
      content: {
        ...detail.content,
        nodes: detail.content.nodes.map((node) =>
          node.id === "generator"
            ? { ...node, position: { x: 900, y: 12 } }
            : node,
        ),
      },
    };
    api.fetchWorkflowCanvas.mockResolvedValue({ canvas: remote });
    api.saveWorkflowCanvas.mockRejectedValueOnce(
      Object.assign(new Error("conflict"), { code: "canvas_version_conflict" }),
    );
    const first = show(detail);
    act(() =>
      flow.props.onNodesChange?.([
        { type: "position", id: "generator", position: { x: 42, y: 91 } },
      ]),
    );
    fireEvent.click(screen.getByRole("button", { name: "保存画布" }));
    await screen.findByRole("button", { name: "恢复草稿" });
    expect(api.saveWorkflowCanvas).toHaveBeenCalledTimes(1);
    expect(
      remote.content.nodes.find((node) => node.id === "generator")?.position,
    ).toEqual({ x: 900, y: 12 });
    first.unmount();

    show(remote);
    fireEvent.click(await screen.findByRole("button", { name: "恢复草稿" }));
    await waitFor(() =>
      expect(
        screen.getByText("已恢复到编辑区，等待保存画布。"),
      ).toBeInTheDocument(),
    );
    expect(
      flow.props.nodes?.find((node) => node.id === "generator")?.position,
    ).toEqual({ x: 42, y: 91 });
    expect(api.saveWorkflowCanvas).toHaveBeenCalledTimes(1);
    api.saveWorkflowCanvas.mockResolvedValueOnce({ version: 3 });
    fireEvent.click(screen.getByRole("button", { name: "保存画布" }));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "恢复草稿" })).toBeNull(),
    );
    expect(api.saveWorkflowCanvas.mock.calls.at(-1)?.[3]).toBe(2);
  });

  it("offers immediate conflict download when browser storage is full", async () => {
    window.localStorage.clear();
    const write = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new DOMException("full", "QuotaExceededError");
      });
    try {
      const detail = canvas();
      api.fetchWorkflowCanvas.mockResolvedValue({
        canvas: {
          ...detail,
          version: 2,
          content: { ...detail.content, viewport: { x: 90, y: 40, zoom: 1 } },
        },
      });
      api.saveWorkflowCanvas.mockRejectedValueOnce(
        Object.assign(new Error("conflict"), {
          code: "canvas_version_conflict",
        }),
      );
      show(detail);
      act(() =>
        flow.props.onNodesChange?.([
          { type: "position", id: "generator", position: { x: 31, y: 22 } },
        ]),
      );
      fireEvent.click(screen.getByRole("button", { name: "保存画布" }));
      expect(
        await screen.findByRole("button", { name: "下载草稿" }),
      ).toBeInTheDocument();
      expect(
        screen.getByText("浏览器无法保存此草稿，请下载后再离开。"),
      ).toBeInTheDocument();
      expect(
        flow.props.nodes?.find((node) => node.id === "generator")?.position,
      ).toEqual({ x: 31, y: 22 });
    } finally {
      write.mockRestore();
    }
  });

  it("rebases a sidebar deletion without saving a deleted design card", async () => {
    const detail = canvas();
    const documentId = "00000000-0000-4000-8000-000000000010";
    const design = {
      id: "deleted-design",
      type: "open-pencil" as const,
      position: { x: 0, y: 0 },
      data: { label: "Design", designDocumentId: documentId },
    };
    detail.content.nodes.push(design);
    const save = api.saveWorkflowCanvas;
    save.mockRejectedValueOnce(
      Object.assign(new Error("Conflict"), { code: "canvas_version_conflict" }),
    );
    api.fetchWorkflowCanvas.mockResolvedValue({
      canvas: {
        ...detail,
        version: detail.version + 1,
        content: {
          ...detail.content,
          nodes: detail.content.nodes.filter((node) => node !== design),
        },
      },
    });
    show(detail);
    act(() =>
      flow.props.onNodesChange?.([
        { type: "position", id: "generator", position: { x: 30, y: 40 } },
      ]),
    );
    act(() => notifyDesignDocumentChanged({ id: documentId }));
    fireEvent.click(screen.getByRole("button", { name: "保存画布" }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    for (const call of save.mock.calls) {
      expect(call[2].nodes).not.toContainEqual(
        expect.objectContaining({ id: design.id }),
      );
      expect(call[2].nodes).toContainEqual(
        expect.objectContaining({
          id: "generator",
          position: { x: 30, y: 40 },
        }),
      );
    }
  });

  it("undoes immediate removal of a newly linked design card", async () => {
    show(emptyCanvas());
    const node: WorkflowNode = {
      id: "new-design-card",
      type: "open-pencil",
      position: { x: 30, y: 40 },
      data: {
        label: "Design",
        designDocumentId: "00000000-0000-4000-8000-000000000010",
      },
    };
    act(() => flow.props.onNodesChange?.([{ type: "add", item: node }]));
    expect(
      await flow.props.onBeforeDelete?.({ nodes: [node], edges: [] }),
    ).toBe(true);
    act(() => flow.props.onNodesChange?.([{ type: "remove", id: node.id }]));
    fireEvent.keyDown(window, { key: "z", metaKey: true });
    expect(
      flow.props.nodes?.find((item) => item.id === node.id)?.data
        .designDocumentId,
    ).toBe(node.data.designDocumentId);
  });

  it("undoes and redoes edits, clears redo on a new edit and leaves text-field shortcuts alone", async () => {
    show();
    act(() =>
      flow.props.onNodesChange?.([
        { type: "position", id: "generator", position: { x: 70, y: 90 } },
      ]),
    );
    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    expect(
      flow.props.nodes?.find((node) => node.id === "generator")?.position,
    ).toEqual({ x: 0, y: 0 });
    fireEvent.keyDown(window, { key: "z", ctrlKey: true, shiftKey: true });
    expect(
      flow.props.nodes?.find((node) => node.id === "generator")?.position,
    ).toEqual({ x: 70, y: 90 });
    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    const prompt = screen.getByRole("textbox", { name: "提示词" });
    fireEvent.change(prompt, { target: { value: "new idea" } });
    fireEvent.keyDown(prompt, { key: "z", ctrlKey: true });
    expect(
      flow.props.nodes?.find((node) => node.id === "generator")?.data.prompt,
    ).toBe("new idea");
    fireEvent.keyDown(window, { key: "z", ctrlKey: true, shiftKey: true });
    expect(
      flow.props.nodes?.find((node) => node.id === "generator")?.position,
    ).toEqual({ x: 0, y: 0 });
    expect(
      flow.props.nodes?.find((node) => node.id === "generator")?.data.prompt,
    ).toBe("new idea");
  });
});
