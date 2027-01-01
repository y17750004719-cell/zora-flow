import "@testing-library/jest-dom/vitest";
import assert from "node:assert/strict";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  canvas,
  getApi,
  getFlow,
  hasRunningHub,
  show,
} from "./workflow-canvas.fixtures";
const api = getApi();
const designApps = vi.hoisted(() => ({
  enabled: true,
  mounted: false,
  open: vi.fn(),
  openDocument: vi.fn(),
}));
vi.mock("@/lib/design-apps/design-apps-context", () => ({
  useDesignApps: () => ({ isEnabled: () => designApps.enabled }),
}));
vi.mock("@/lib/open-pencil/open-pencil-context", () => ({
  useOpenPencil: () =>
    designApps.mounted
      ? { status: "idle", openDocument: designApps.openDocument }
      : null,
}));
vi.mock("@/lib/photocraft/photocraft-context", () => ({
  usePhotoCraft: () => (designApps.mounted ? { open: designApps.open } : null),
}));

describe("canvas double-click node menu", () => {
  function pane() {
    const element = document.querySelector(".react-flow__pane");
    assert(element instanceof HTMLElement);
    return element;
  }

  const menu = () => screen.queryByRole("menu", { name: "添加节点" });

  it("hides the applications submenu and PhotoCraft context action when editors are disabled", () => {
    designApps.mounted = true;
    designApps.enabled = false;
    try {
      show();
      fireEvent.doubleClick(pane(), { clientX: 280, clientY: 210 });
      const opened = menu();
      assert(opened);
      expect(
        within(opened).queryByRole("menuitem", { name: "应用" }),
      ).toBeNull();
      expect(screen.queryByLabelText("导入 PhotoCraft 文件")).toBeNull();
      expect(screen.queryByLabelText("导入 .fig 文件")).toBeNull();
    } finally {
      designApps.mounted = false;
      designApps.enabled = true;
    }
  });

  it("creates and selects a node centered at the converted flow position", () => {
    show();
    const flow = getFlow();
    expect(flow.props.zoomOnDoubleClick).toBe(false);
    flow.screenToFlowPosition.mockReturnValue({ x: 1560.8, y: -47.2 });
    act(() =>
      flow.props.onNodesChange?.([
        { id: "generator", type: "select", selected: true },
      ]),
    );
    fireEvent.doubleClick(pane(), { clientX: 280, clientY: 210 });
    const opened = menu();
    assert(opened);
    expect(flow.screenToFlowPosition).toHaveBeenLastCalledWith({
      x: 280,
      y: 210,
    });
    expect(
      within(opened)
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual(["图片生成", "视频生成", "文本"]);
    fireEvent.click(within(opened).getByRole("menuitem", { name: "图片生成" }));
    const selected = flow.props.nodes?.filter((node) => node.selected);
    expect(selected).toEqual([
      expect.objectContaining({
        type: "image-generator",
        position: { x: 1361, y: -247 },
      }),
    ]);
    expect(selected?.[0]?.id).not.toBe("generator");
    expect(flow.setViewport).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "选择 (V)" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(menu()).toBeNull();
  });

  it("does not open on a node or while using the hand or reference-selection tool", () => {
    show();
    fireEvent.doubleClick(
      screen.getByRole("button", { name: "选择画布节点 generator" }),
    );
    expect(menu()).toBeNull();
    fireEvent.doubleClick(pane());
    expect(menu()).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "拖拽画布 (H)" }));
    expect(menu()).toBeNull();
    fireEvent.doubleClick(pane());
    expect(menu()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "选择 (V)" }));
    fireEvent.click(screen.getByRole("button", { name: "上传参考图" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "从画布选择" }));
    expect(screen.getByText("图片/视频选择模式")).toBeInTheDocument();
    fireEvent.doubleClick(pane());
    expect(menu()).toBeNull();
  });

  it("does not open while editing a layer frame", () => {
    const detail = canvas();
    detail.content.nodes.push({
      id: "frame",
      type: "layer-frame",
      position: { x: 500, y: 300 },
      data: { label: "图层画板", status: "succeeded" },
    });
    show(detail);
    const stage = screen
      .getByRole("region", { name: "frame" })
      .querySelector(".layer-frame");
    assert(stage);
    fireEvent.doubleClick(stage);
    expect(screen.getByText("正在编辑图层")).toBeInTheDocument();
    fireEvent.doubleClick(pane());
    expect(menu()).toBeNull();
  });

  it("closes when a viewport move, box selection or node drag starts", () => {
    show();
    const { props } = getFlow();
    const node = props.nodes?.[0];
    assert(node);
    const drag = new MouseEvent("mousedown");
    for (const start of [
      () => props.onMoveStart?.(drag, { x: 0, y: 0, zoom: 1 }),
      () => props.onSelectionStart?.({} as React.MouseEvent),
      () => props.onNodeDragStart?.(drag, node, [node]),
    ]) {
      fireEvent.doubleClick(pane());
      expect(menu()).toBeInTheDocument();
      act(start);
      expect(menu()).toBeNull();
    }
  });
});

it.each(["image-generator", "video-generator", "runninghub-workflow"])(
  "selects the connected %s and keeps its composer available",
  (type) => {
    if (type === "runninghub-workflow" && !hasRunningHub) return;
    const detail = canvas();
    const target = detail.content.nodes[0];
    assert(target);
    target.type = type;
    if (type === "runninghub-workflow")
      target.data.workflowFields = [
        {
          slotId: "slot",
          nodeId: "1",
          fieldName: "image",
          classType: "LoadImage",
          label: "图片",
          kind: "image",
          required: true,
        },
      ];
    detail.content.nodes.push({
      id: "source",
      type: "image-input",
      position: { x: -400, y: 0 },
      data: { label: "素材" },
    });
    detail.content.edges = [];
    show(detail);
    const { props } = getFlow();
    expect(props.connectOnClick).toBe(false);
    expect(props.connectionRadius).toBe(48);
    act(() =>
      props.onNodesChange?.([{ id: "source", type: "select", selected: true }]),
    );
    expect(
      screen.queryByRole("textbox", { name: "提示词" }),
    ).not.toBeInTheDocument();
    const input = within(
      screen.getByRole("region", { name: target.id }),
    ).getByTitle("输入图片");
    const connection = {
      source: "source",
      sourceHandle: "image",
      target: target.id,
      targetHandle: input.getAttribute("data-handleid"),
    };
    act(() => props.onConnect?.(connection));
    expect(getFlow().props.edges).toEqual([
      expect.objectContaining({ source: "source", target: target.id }),
    ]);
    expect(
      getFlow()
        .props.nodes?.filter(({ selected }) => selected)
        .map(({ id }) => id),
    ).toEqual([target.id]);
    expect(screen.getByRole("textbox", { name: "提示词" })).toBeInTheDocument();
    act(() =>
      props.onNodesChange?.([
        { id: target.id, type: "select", selected: false },
        { id: "source", type: "select", selected: true },
      ]),
    );
    act(() => props.onConnect?.(connection));
    expect(getFlow().props.edges).toHaveLength(1);
    expect(
      getFlow()
        .props.nodes?.filter(({ selected }) => selected)
        .map(({ id }) => id),
    ).toEqual(["source"]);
  },
);

it.skipIf(!hasRunningHub).each([
  [undefined, "请先在下方选择工作流或 AI 应用"],
  ["workflow-no-text", "当前工作流无需输入提示词"],
])(
  "explains the disabled prompt on RunningHub selection %s",
  (definitionId, placeholder) => {
    const detail = canvas();
    const node = detail.content.nodes[0];
    assert(node);
    node.type = "runninghub-workflow";
    node.data.definitionId = definitionId;
    show(detail);
    const prompt = screen.getByPlaceholderText(placeholder);
    expect(prompt).toBeDisabled();
    expect(prompt).toHaveClass(
      "disabled:cursor-not-allowed",
      "disabled:opacity-50",
    );
  },
);

it("samples visible flow bounds from the live viewport and chat inset", () => {
  vi.stubGlobal("innerWidth", 1400);
  vi.stubGlobal("innerHeight", 900);
  getFlow().getViewport.mockReturnValue({ x: -200, y: -100, zoom: 0.5 });
  show(canvas());
  fireEvent.click(screen.getByRole("button", { name: "读取视口范围" }));
  expect(document.querySelector("[data-visible-bounds]")?.textContent).toBe(
    JSON.stringify({ x: 400, y: 200, width: 1600, height: 1800 }),
  );
});

it("follows the latest newly synced Agent node and saves the settled viewport", async () => {
  vi.useFakeTimers({
    toFake: [
      "setTimeout",
      "clearTimeout",
      "requestAnimationFrame",
      "cancelAnimationFrame",
      "performance",
    ],
  });
  vi.stubGlobal("innerWidth", 1400);
  const detail = canvas();
  const existing = {
    id: "agent-existing",
    type: "image-input",
    width: 200,
    height: 100,
    position: { x: 50, y: 50 },
    data: { label: "Existing", origin: "agent" as const, aspectRatio: "2:1" },
  };
  const current = { x: 175, y: -80, zoom: 1.5 };
  detail.content = {
    ...detail.content,
    nodes: [existing],
    edges: [],
    viewport: current,
  };
  const newest = {
    ...existing,
    id: "agent-newest",
    position: { x: 800, y: 500 },
  };
  const remote = {
    ...detail,
    version: 2,
    content: {
      ...detail.content,
      nodes: [
        existing,
        { ...existing, id: "agent-first" },
        newest,
        { ...newest, id: "other-origin-id", position: { x: 1800, y: 500 } },
        {
          ...newest,
          id: "agent-manual",
          data: { label: "Manual" },
          position: { x: 2500, y: 500 },
        },
      ],
      viewport: { x: -900, y: 300, zoom: 0.5 },
    },
  };
  const flow = getFlow();
  flow.getViewport.mockReturnValue(current);
  api.fetchWorkflowCanvas.mockResolvedValueOnce({ canvas: remote });
  api.saveWorkflowCanvas.mockResolvedValue({ version: 3 });
  show(detail);
  vi.spyOn(
    screen.getByRole("region", { name: "工作流画布" }),
    "getBoundingClientRect",
  ).mockReturnValue(new DOMRect(25, 30, 1400, 800));

  const sync = () =>
    act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "同步画布" }));
    });
  const advance = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  await sync();
  expect(flow.props.nodes?.map(({ id }) => id)).toEqual(
    remote.content.nodes.map(({ id }) => id),
  );
  expect(flow.props).not.toHaveProperty("focusNode");
  expect(flow.setViewport).not.toHaveBeenCalled();
  expect(screen.getByText("未保存")).toBeInTheDocument();

  await advance(99);
  expect(flow.setViewport).not.toHaveBeenCalled();
  await advance(17);
  const firstFrame = flow.getViewport();
  expect(firstFrame.x).toBeLessThan(current.x);
  expect(firstFrame.x).toBeGreaterThan(0);
  expect(firstFrame.zoom).toBe(current.zoom);
  await advance(1184);
  const target = { x: -950, y: -425, zoom: 1.5 };
  expect(flow.getViewport()).toEqual(target);
  expect(api.saveWorkflowCanvas).not.toHaveBeenCalled();
  await advance(1400);
  expect(api.saveWorkflowCanvas).not.toHaveBeenCalled();
  await advance(100);
  expect(api.saveWorkflowCanvas).toHaveBeenCalledExactlyOnceWith(
    "token",
    detail.id,
    expect.objectContaining({ viewport: target }),
    remote.version,
  );

  const writes = flow.setViewport.mock.calls.length;
  const saved = api.saveWorkflowCanvas.mock.calls[0]?.[2];
  api.fetchWorkflowCanvas.mockResolvedValueOnce({
    canvas: {
      ...remote,
      version: 4,
      content: { ...saved, backgroundColor: "#aabbcc" },
    },
  });
  await sync();
  await advance(1500);
  expect(flow.setViewport).toHaveBeenCalledTimes(writes);
  expect(api.saveWorkflowCanvas).toHaveBeenCalledTimes(1);
});

describe("workflow image loop", () => {
  it("shows and lets the user remove a node from an unavailable plugin", () => {
    const detail = canvas();
    const node = detail.content.nodes[0];
    assert(node);
    node.type = "missing-plugin-node";

    show(detail);

    expect(screen.getByText("此节点来自未安装的插件")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "删除节点" }));
    expect(getFlow().deleteElements).toHaveBeenCalledWith({
      nodes: [{ id: node.id }],
    });
    expect(api.saveWorkflowCanvas).not.toHaveBeenCalled();
  });

  it.skipIf(!hasRunningHub)(
    "uses the RunningHub logo to add a workflow node while the plugin is enabled",
    async () => {
      let enabled = true;
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL) =>
          String(input).endsWith("/api/runninghub/definitions")
            ? { ok: true, json: async () => ({ definitions: [], enabled }) }
            : { ok: true, blob: async () => new Blob() },
        ),
      );
      show();
      const tool = await screen.findByRole("button", {
        name: "RunningHub 工作流",
      });
      expect(tool.textContent).toBe("");
      expect(tool.querySelector("img")?.getAttribute("src")).toMatch(
        /^data:image\/svg\+xml[;,]|runninghub\.svg$/,
      );
      const pane = document.querySelector(".react-flow__pane");
      assert(pane);
      fireEvent.doubleClick(pane);
      const menu = screen.getByRole("menu", { name: "添加节点" });
      expect(
        within(menu)
          .getAllByRole("menuitem")
          .map((item) => item.textContent),
      ).toEqual(["图片生成", "视频生成", "文本", "RunningHub 工作流"]);
      const menuItem = within(menu).getByRole("menuitem", {
        name: "RunningHub 工作流",
      });
      expect(menuItem.querySelector("img")?.getAttribute("src")).toBe(
        tool.querySelector("img")?.getAttribute("src"),
      );
      fireEvent.click(menuItem);
      expect(getFlow().props.nodes?.filter((node) => node.selected)).toEqual([
        expect.objectContaining({
          type: "runninghub-workflow",
          position: { x: -200, y: -200 },
        }),
      ]);
      expect(menu).not.toBeInTheDocument();
      fireEvent.click(tool);
      expect(
        getFlow().props.nodes?.filter(
          (node) => node.type === "runninghub-workflow",
        ),
      ).toHaveLength(2);

      fireEvent.doubleClick(pane);
      enabled = false;
      fireEvent.focus(window);
      await waitFor(() => expect(tool).not.toBeInTheDocument());
      expect(
        within(screen.getByRole("menu", { name: "添加节点" })).queryByRole(
          "menuitem",
          { name: "RunningHub 工作流" },
        ),
      ).not.toBeInTheDocument();
    },
  );

  it.skipIf(!hasRunningHub)(
    "saves each RunningHub text input by field ID and keeps options typed",
    async () => {
      const detail = canvas();
      const node = detail.content.nodes[0];
      assert(node);
      node.type = "runninghub-workflow";
      Object.assign(node.data, {
        definitionId: "workflow-1",
        revision: 1,
        workflowFields: [
          ...["提示词", "负面提示词"].map((label, index) => ({
            slotId: `text-${index}`,
            nodeId: String(index + 1),
            fieldName: "text",
            classType: "CLIPTextEncode",
            label,
            kind: "text",
            required: false,
          })),
          {
            slotId: "seed",
            nodeId: "3",
            fieldName: "seed",
            classType: "KSampler",
            label: "种子",
            kind: "number",
            required: false,
            defaultValue: 123,
          },
          {
            slotId: "active",
            nodeId: "3",
            fieldName: "active",
            classType: "KSampler",
            label: "启用",
            kind: "boolean",
            required: false,
            defaultValue: true,
          },
        ],
        inputs: { seed: 123, active: true },
      });
      detail.content.edges = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL) =>
          String(input).endsWith("/api/runninghub/definitions")
            ? {
                ok: true,
                json: async () => ({
                  definitions: [
                    {
                      id: "workflow-2",
                      name: "参考图处理",
                      revision: 1,
                      fields: [
                        {
                          slotId: "source-image",
                          nodeId: "4",
                          fieldName: "image",
                          classType: "LoadImage",
                          label: "参考图",
                          kind: "image",
                          required: true,
                        },
                      ],
                    },
                  ],
                  enabled: true,
                  configured: true,
                }),
              }
            : { ok: true, blob: async () => new Blob() },
        ),
      );
      show(detail);
      await waitFor(() =>
        expect(screen.getByRole("textbox", { name: "提示词" })).toBeEnabled(),
      );
      fireEvent.change(screen.getByRole("textbox", { name: "提示词" }), {
        target: { value: "人物\n背景" },
      });
      fireEvent.change(screen.getByRole("textbox", { name: "负面提示词" }), {
        target: { value: "模糊" },
      });
      fireEvent.click(screen.getByRole("button", { name: "选项" }));
      fireEvent.change(await screen.findByLabelText("种子"), {
        target: { value: "456.5" },
      });
      fireEvent.click(screen.getByRole("checkbox", { name: "启用" }));
      fireEvent.click(screen.getByRole("button", { name: "选项" }));
      fireEvent.click(screen.getByRole("button", { name: "保存画布" }));
      await waitFor(() =>
        expect(screen.getByText("已保存")).toBeInTheDocument(),
      );
      const saved = api.saveWorkflowCanvas.mock.calls.at(-1)?.[2];
      expect(saved.nodes[0]?.data.inputs).toEqual({
        seed: 456.5,
        active: false,
        "text-0": "人物\n背景",
        "text-1": "模糊",
      });

      fireEvent.click(
        screen.getByRole("button", { name: "选择工作流或 AI 应用" }),
      );
      fireEvent.click(
        await screen.findByRole("menuitem", { name: "工作流 · 参考图处理" }),
      );
      expect(
        screen.getByRole("button", { name: "选择工作流或 AI 应用" }),
      ).toHaveTextContent("参考图处理");
      expect(screen.getByRole("button", { name: "启动" })).toBeDisabled();
      expect(screen.queryByText("请填写参考图。")).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "选项" }));
      expect(await screen.findByText("请填写参考图。")).toBeVisible();
    },
  );

  it.skipIf(!hasRunningHub)(
    "uploads and picks canvas images from the menu for the selected RunningHub slot",
    async () => {
      const detail = canvas();
      const node = detail.content.nodes[0];
      assert(node);
      node.type = "runninghub-workflow";
      const fields = ["参考图", "原始图"].map((label, index) => ({
        slotId: `image-${index}`,
        nodeId: String(index),
        fieldName: "image",
        classType: "LoadImage",
        label,
        kind: "image",
        required: true,
      }));
      Object.assign(node.data, {
        definitionId: "workflow-1",
        revision: 1,
        workflowFields: fields,
      });
      detail.content.nodes = [
        node,
        {
          id: "source",
          type: "image-input",
          position: { x: 400, y: 0 },
          data: { label: "画布素材", assetId: crypto.randomUUID() },
        },
      ];
      detail.content.edges = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL) =>
          String(input).endsWith("/api/runninghub/definitions")
            ? {
                ok: true,
                json: async () => ({
                  definitions: [
                    {
                      id: "workflow-1",
                      name: "双图工作流",
                      revision: 1,
                      fields,
                    },
                  ],
                  enabled: true,
                  configured: true,
                }),
              }
            : {
                ok: true,
                blob: async () =>
                  new Blob([String(input)], { type: "image/png" }),
              },
        ),
      );
      const uploadedAssetId = crypto.randomUUID();
      api.uploadFile.mockResolvedValue({ asset: { id: uploadedAssetId } });
      show(detail);
      const original = screen.getByRole("button", { name: "原始图" });
      await waitFor(() => expect(original).toBeEnabled());
      fireEvent.click(original);
      expect(
        screen.getByRole("menuitem", { name: "上传图片" }),
      ).toBeInTheDocument();
      fireEvent.click(screen.getByRole("menuitem", { name: "从画布选择" }));
      expect(screen.getByText("图片/视频选择模式")).toBeInTheDocument();
      fireEvent.click(
        screen.getByRole("button", { name: "选择画布节点 source" }),
      );
      expect(screen.queryByText("图片/视频选择模式")).not.toBeInTheDocument();

      const reference = screen.getByRole("button", { name: "参考图" });
      const fileInput = reference.previousElementSibling;
      assert(fileInput instanceof HTMLInputElement);
      const chooseFile = vi.spyOn(fileInput, "click");
      fireEvent.click(reference);
      fireEvent.click(screen.getByRole("menuitem", { name: "上传图片" }));
      expect(chooseFile).toHaveBeenCalledOnce();
      fireEvent.change(fileInput, {
        target: {
          files: [new File(["image"], "reference.png", { type: "image/png" })],
        },
      });
      await waitFor(() => expect(getFlow().props.edges).toHaveLength(2));
      const uploaded = getFlow().props.nodes?.find(
        (item) => item.data.assetId === uploadedAssetId,
      );
      assert(uploaded);
      expect(getFlow().props.edges).toEqual([
        expect.objectContaining({
          source: "source",
          target: node.id,
          targetHandle: "image-1",
        }),
        expect.objectContaining({
          source: uploaded.id,
          target: node.id,
          targetHandle: "image-0",
        }),
      ]);
    },
  );

  it.skipIf(!hasRunningHub)(
    "automatically shows the first new RunningHub image when a job returns multiple outputs",
    async () => {
      const detail = canvas();
      const node = detail.content.nodes[0];
      assert(node);
      node.type = "runninghub-workflow";
      Object.assign(node.data, { jobId: "runninghub-job", status: "running" });
      api.fetchJob.mockResolvedValue({
        job: {
          id: "runninghub-job",
          job_type: "workflow_run",
          status: "succeeded",
          created_at: "2026-11-10T00:00:00Z",
          result: {
            outputs: ["new-first", "new-second"].map((id) => ({
              id,
              asset_id: id,
              width: 896,
              height: 1152,
              mime_type: "image/png",
            })),
          },
        },
      });
      show(detail);
      const region = within(screen.getByRole("region", { name: node.id }));
      await waitFor(() => {
        expect(
          region.getByRole("button", { name: "选择第 3 个生成结果" }),
        ).toHaveAttribute("aria-pressed", "true");
        expect(region.getByRole("img", { name: "生成结果" })).toHaveAttribute(
          "src",
          expect.stringContaining("/api/uploads/new-first/preview?size=256"),
        );
      });
      expect(api.getAssetUrl).not.toHaveBeenCalledWith("token", "new-first");
      expect(
        region.getByRole("button", { name: "选择第 4 个生成结果" }),
      ).toHaveAttribute("aria-pressed", "false");
    },
  );

  it.skipIf(!hasRunningHub)(
    "restores an unselected RunningHub image and preserves later output changes",
    async () => {
      const detail = canvas();
      const node = detail.content.nodes[0];
      const [portrait, landscape] = node?.data.outputs ?? [];
      assert(node && portrait && landscape);
      node.type = "runninghub-workflow";
      node.data.currentOutputId = undefined;
      node.data.prompt = "草稿提示词";
      node.width = 400;
      node.height = 300;
      Object.assign(portrait, { width: 896, height: 1152 });
      Object.assign(landscape, { width: 1600, height: 900 });
      const view = show(detail);
      const region = () => screen.getByRole("region", { name: node.id });
      const frame = region().querySelector<HTMLElement>(".workflow-node-frame");
      assert(frame);
      expect(frame).toHaveStyle({ height: "400px" });
      expect(Number.parseFloat(frame.style.width)).toBeCloseTo(
        (400 * 896) / 1152,
      );
      const prompt = screen.getByPlaceholderText(
        "请先在下方选择工作流或 AI 应用",
      );
      expect(prompt).toBeDisabled();
      fireEvent.click(
        screen.getByRole("button", { name: "选择第 2 个生成结果" }),
      );
      await waitFor(() =>
        expect(
          screen.getByRole("button", { name: "选择第 2 个生成结果" }),
        ).toHaveAttribute("aria-pressed", "true"),
      );
      expect(frame).toHaveStyle({ width: "400px", height: "225px" });
      fireEvent.click(screen.getByRole("button", { name: "保存画布" }));
      await waitFor(() => expect(api.saveWorkflowCanvas).toHaveBeenCalled());
      const saved = api.saveWorkflowCanvas.mock.calls.at(-1)?.[2];
      expect(saved.nodes[0].data.currentOutputId).toBe("two");
      expect(saved.nodes[0].data.prompt).toBe("草稿提示词");
      expect(saved.nodes[0].data.inputs).toBeUndefined();
      view.unmount();
      show({ ...detail, content: saved, version: 2 });
      expect(screen.getByRole("textbox", { name: "提示词" })).toHaveValue("");
      expect(region().querySelector(".workflow-node-frame")).toHaveStyle({
        width: "400px",
        height: "225px",
      });
      expect(
        screen.getByRole("button", { name: "选择第 2 个生成结果" }),
      ).toHaveAttribute("aria-pressed", "true");
      await waitFor(() =>
        expect(
          screen
            .getByRole("region", { name: "preview" })
            .querySelector(".workflow-generator-preview img"),
        ).toHaveAttribute(
          "src",
          expect.stringContaining("/api/uploads/asset-two/preview?size=256"),
        ),
      );
      expect(api.getAssetUrl).not.toHaveBeenCalledWith("token", "asset-two");
    },
  );
  it("corrects stretched results, locks resizing, and restores saved proportional dimensions", async () => {
    const detail = canvas();
    const generator = detail.content.nodes[0];
    assert(generator);
    generator.width = 360;
    generator.height = 280;
    const view = show(detail);
    const preview = view.container.querySelector(
      '[data-generator-kind="image"]',
    );
    assert(preview);
    expect(preview).toHaveStyle({ width: "360px", height: "360px" });
    expect(getFlow().resizer).toHaveBeenCalledWith(
      expect.objectContaining({ keepAspectRatio: true }),
    );
    expect(preview).not.toContainElement(
      screen.getByPlaceholderText("今天我们要创作什么"),
    );
    act(() =>
      getFlow().props.onNodesChange?.([
        {
          id: "generator",
          type: "dimensions",
          dimensions: { width: 600, height: 600 },
          setAttributes: true,
        },
      ]),
    );
    expect(preview).toHaveStyle({ width: "600px", height: "600px" });
    fireEvent.click(screen.getByRole("button", { name: "保存画布" }));
    await waitFor(() => expect(screen.getByText("已保存")).toBeInTheDocument());
    const stored = api.saveWorkflowCanvas.mock.calls.at(-1)?.[2];
    expect(stored.nodes[0]).toMatchObject({ width: 600, height: 600 });
    view.unmount();
    const reopened = show({ ...detail, content: stored, version: 2 });
    expect(
      reopened.container.querySelector('[data-generator-kind="image"]'),
    ).toHaveStyle({ width: "600px", height: "600px" });
  });

  it("fits historical outputs to their own aspect ratios while retaining the resized long side", async () => {
    const detail = canvas();
    const generator = detail.content.nodes[0];
    assert(generator?.data.outputs);
    generator.width = 600;
    generator.height = 400;
    generator.data.aspectRatio = "21:9";
    assert(generator.data.outputs[0] && generator.data.outputs[1]);
    Object.assign(generator.data.outputs[0], { width: 1600, height: 900 });
    Object.assign(generator.data.outputs[1], { width: 900, height: 1200 });
    const view = show(detail);
    const preview = view.container.querySelector(
      '[data-generator-kind="image"]',
    );
    expect(preview).toHaveStyle({ width: "450px", height: "600px" });
    fireEvent.click(
      screen.getByRole("button", { name: "选择第 1 个生成结果" }),
    );
    await waitFor(() =>
      expect(preview).toHaveStyle({ width: "600px", height: "337.5px" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "保存画布" }));
    await waitFor(() => expect(screen.getByText("已保存")).toBeInTheDocument());
    expect(
      api.saveWorkflowCanvas.mock.calls.at(-1)?.[2].nodes[0],
    ).toMatchObject({
      width: 600,
      height: 337.5,
      data: { aspectRatio: "21:9", currentOutputId: "one" },
    });
  });

  it("protects an in-progress upload when leaving without persisting temporary running state", async () => {
    const detail = canvas();
    detail.content.nodes = [
      {
        id: "input",
        type: "image-input",
        position: { x: 0, y: 0 },
        data: { label: "图片素材" },
      },
    ];
    detail.content.edges = [];
    let finishUpload!: (value: unknown) => void;
    api.uploadFile.mockReturnValue(
      new Promise((resolve) => {
        finishUpload = resolve;
      }),
    );
    const beforeLeaveRef = { current: null as (() => Promise<void>) | null };
    const view = show(detail, [], { beforeLeaveRef });
    const fileInput = view.container.querySelector('input[type="file"]');
    assert(fileInput);
    fireEvent.change(fileInput, {
      target: {
        files: [new File(["image"], "input.png", { type: "image/png" })],
      },
    });
    expect(screen.getByRole("status", { name: "正在上传" })).toHaveAttribute(
      "aria-busy",
      "true",
    );
    const beforeLeave = beforeLeaveRef.current;
    assert(beforeLeave);
    await act(async () => {
      await expect(beforeLeave()).rejects.toThrow("图片正在上传");
    });
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "保存画布" }));
    await waitFor(() => expect(api.saveWorkflowCanvas).toHaveBeenCalled());
    expect(
      api.saveWorkflowCanvas.mock.calls.at(-1)?.[2].nodes[0].data.status,
    ).toBeUndefined();
    await act(async () => {
      finishUpload({ asset: { id: "uploaded" } });
    });
    await waitFor(() => expect(screen.getByRole("img")).toBeInTheDocument());
    await act(async () => {
      await beforeLeave();
    });
    expect(
      api.saveWorkflowCanvas.mock.calls.at(-1)?.[2].nodes[0].data.assetId,
    ).toBe("uploaded");
  });

  it("submits a video with a saved first frame and restores playable output without persisting blob URLs", async () => {
    const OriginalURL = URL;
    class VideoURL extends OriginalURL {
      static createObjectURL = vi.fn(() => "blob:workflow-video");
      static revokeObjectURL = vi.fn();
    }
    vi.stubGlobal("URL", VideoURL);
    const detail = canvas();
    detail.content.nodes = [
      {
        id: "video",
        type: "video-generator",
        position: { x: 0, y: 0 },
        data: {
          label: "视频",
          prompt: "animate the penguin",
          model: "video-model",
          duration: 4,
          resolution: "720p",
          aspectRatio: "16:9",
          firstFrameAssetId: "frame-asset",
          outputs: [],
        },
      },
    ];
    detail.content.edges = [];
    api.createVideoGenerationJob.mockResolvedValue({
      job: { id: "video-job", status: "queued" },
    });
    api.fetchJob.mockResolvedValue({
      job: {
        id: "video-job",
        job_type: "video_generation",
        status: "succeeded",
        result: {
          asset_id: "video-asset",
          width: 1280,
          height: 720,
          mime_type: "video/mp4",
          duration_seconds: 4,
        },
      },
    });
    const view = show(detail, [
      {
        id: "video-model",
        displayName: "视频模型",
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
    fireEvent.click(screen.getByRole("button", { name: "生成视频" }));
    await waitFor(() =>
      expect(api.createVideoGenerationJob).toHaveBeenCalledWith(
        "token",
        expect.objectContaining({
          node_id: "video",
          model: "video-model",
          duration: 4,
          input_images: [expect.stringContaining("data:image/png")],
        }),
      ),
    );
    await waitFor(() =>
      expect(screen.getByLabelText("生成视频预览")).toHaveAttribute(
        "src",
        expect.stringContaining("/api/uploads/video-asset/file"),
      ),
    );
    const video = screen.getByLabelText("生成视频预览");
    expect(video.closest(".nodrag")).toBeNull();
    expect(screen.getByRole("slider", { name: "视频进度" })).toHaveClass(
      "nodrag",
      "nopan",
      "nowheel",
    );
    fireEvent.click(screen.getByRole("button", { name: "保存画布" }));
    await waitFor(() => expect(screen.getByText("已保存")).toBeInTheDocument());
    const stored = api.saveWorkflowCanvas.mock.calls.at(-1)?.[2];
    expect(stored.nodes[0].data.outputs[0]).toMatchObject({
      assetId: "video-asset",
      durationSeconds: 4,
    });
    expect(stored.nodes[0].data.firstFrameAssetId).toBe("frame-asset");
    expect(JSON.stringify(stored)).not.toMatch(/blob:|data:image/);
    view.unmount();
    expect(VideoURL.createObjectURL).not.toHaveBeenCalled();
    expect(api.getAssetUrl).toHaveBeenCalledWith("token", "frame-asset");
  });

  it("switches historical outputs downstream and persists IDs without embedded image bytes", async () => {
    show();
    const preview = within(screen.getByRole("region", { name: "preview" }));
    await waitFor(() =>
      expect(preview.getByRole("img")).toHaveAttribute(
        "src",
        expect.stringContaining("/api/uploads/asset-two/preview?size=256"),
      ),
    );
    const previousImage = preview.getByRole("img").getAttribute("src");
    fireEvent.click(
      screen.getByRole("button", { name: "选择第 1 个生成结果" }),
    );
    await waitFor(() =>
      expect(preview.getByRole("img").getAttribute("src")).not.toBe(
        previousImage,
      ),
    );
    expect(screen.getByText("未保存")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "保存画布" }));
    await waitFor(() => expect(screen.getByText("已保存")).toBeInTheDocument());
    const content = api.saveWorkflowCanvas.mock.calls.at(-1)?.[2];
    expect(content.nodes[0].data.currentOutputId).toBe("one");
    expect(content.edges).toHaveLength(1);
    expect(JSON.stringify(content)).not.toContain("data:image");
    expect(content.nodes[0].data.outputs).toHaveLength(2);
  });

  it("recovers a completed task while retaining history and the selected result", async () => {
    const detail = canvas();
    const generator = detail.content.nodes[0];
    assert(generator);
    generator.data.jobId = "pending";
    generator.data.status = "running";
    api.fetchJob.mockResolvedValue({
      job: {
        id: "pending",
        status: "succeeded",
        result: {
          asset_id: "new-asset",
          width: 64,
          height: 64,
          mime_type: "image/png",
        },
      },
    });
    show(detail);
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "选择第 3 个生成结果" }),
      ).toHaveAttribute("aria-pressed", "true"),
    );
    fireEvent.click(screen.getByRole("button", { name: "保存画布" }));
    await waitFor(() => expect(screen.getByText("已保存")).toBeInTheDocument());
    const data = api.saveWorkflowCanvas.mock.calls.at(-1)?.[2].nodes[0].data;
    expect(data.jobId).toBeUndefined();
    expect(
      data.outputs.map((item: { assetId: string }) => item.assetId),
    ).toEqual(["asset-one", "asset-two", "new-asset"]);
  });

  it("keeps the task ID after a post-submission save failure and warns before losing edits", async () => {
    api.createImageGenerationJob.mockResolvedValue({
      job: { id: "new-job", status: "queued" },
    });
    api.fetchJob.mockResolvedValue({
      job: {
        id: "new-job",
        status: "queued",
        attempt_count: 0,
        max_attempts: 3,
      },
    });
    api.saveWorkflowCanvas
      .mockResolvedValueOnce({ version: 2 })
      .mockRejectedValue(new Error("Disk unavailable"));
    show();
    fireEvent.click(screen.getByRole("button", { name: "生成图片" }));
    await waitFor(() =>
      expect(screen.getByText("保存失败")).toBeInTheDocument(),
    );
    expect(screen.getAllByText("排队中").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "生成图片" })).toBeDisabled();
    const event = new Event("beforeunload", { cancelable: true });
    act(() => {
      window.dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(true);
    api.saveWorkflowCanvas.mockResolvedValue({ version: 3 });
    fireEvent.click(screen.getByRole("button", { name: "保存画布" }));
    await waitFor(() => expect(screen.getByText("已保存")).toBeInTheDocument());
    expect(
      api.saveWorkflowCanvas.mock.calls.at(-1)?.[2].nodes[0].data.jobId,
    ).toBe("new-job");
    expect(api.createImageGenerationJob).toHaveBeenCalledTimes(1);
  });

  it("allows a manual retry when the image worker ends its first attempt as failed", async () => {
    const detail = canvas();
    const generator = detail.content.nodes[0];
    assert(generator);
    generator.data.jobId = "failed-job";
    generator.data.status = "running";
    api.fetchJob.mockResolvedValue({
      job: {
        id: "failed-job",
        job_type: "image_generation",
        status: "failed",
        attempt_count: 1,
        max_attempts: 3,
        error_message: "Provider unavailable",
      },
    });
    show(detail);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "生成图片" })).toBeEnabled(),
    );
    expect(screen.getByText("Provider unavailable")).toBeInTheDocument();
  });
});
