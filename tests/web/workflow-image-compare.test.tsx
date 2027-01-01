import "@testing-library/jest-dom/vitest";
import { SelectionToolbar } from "@/components/workflow/nodes/selection-toolbar";
import type {
  WorkflowNode,
  WorkflowNodeData,
} from "@/components/workflow/types";
import {
  resolveDualSelectionCompare,
  resolveNodeComparableImage,
  resolveNodeCompareSource,
} from "@/components/workflow/utils/image-compare";
import { defaultSelectionTools } from "@/components/workflow/utils/selection-tools";
import { localMediaUrl } from "@/lib/local-media-url";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { Edge } from "@xyflow/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  canvas,
  getFlow,
  hasRunningHub,
  show,
} from "./workflow-canvas.fixtures";

const originalAsset = "8e277f81-950f-400c-bee7-5e60b06999f9";
const flow = getFlow();

function image(id: string, x = 0, y = 0): WorkflowNode {
  return {
    id,
    type: "image-input",
    position: { x, y },
    width: 100,
    height: 100,
    data: {
      assetId: id === "source" ? originalAsset : `asset-${id}`,
      label: id,
    },
  };
}

function generation(data: Partial<WorkflowNodeData> = {}): WorkflowNode {
  return {
    ...image("result", 400, 100),
    type: "image-generator",
    data: {
      label: "生成结果",
      status: "succeeded",
      currentOutputId: "current",
      outputs: [
        {
          id: "older",
          assetId: "asset-older",
          mimeType: "image/png",
          width: 32,
          height: 32,
          createdAt: "2026-12-01T00:00:00Z",
          jobId: "job-older",
        },
        {
          id: "current",
          assetId: "asset-current",
          mimeType: "image/png",
          width: 32,
          height: 32,
          createdAt: "2026-12-02T00:00:00Z",
          jobId: "job-current",
        },
      ],
      ...data,
    },
  };
}

function edge(
  source: string,
  target: string,
  id = `${source}-${target}`,
): Edge {
  return { id, source, target, sourceHandle: "image", targetHandle: "image" };
}

function layerFrame(data: Partial<WorkflowNodeData> = {}): WorkflowNode {
  return {
    ...image("frame"),
    type: "layer-frame",
    data: {
      assetId: "composite",
      label: "图层合成",
      status: "succeeded",
      canvasWidth: 100,
      canvasHeight: 100,
      layers: [
        {
          id: "layer",
          name: "图层",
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
      ...data,
    },
  };
}

describe("workflow image comparison sources", () => {
  it.each([
    "upscale",
    "cutout",
    "erase",
    "repaint",
    "expand",
    "decompose",
  ] as const)(
    "uses the original asset recorded by %s, including after source deletion",
    (kind) => {
      const imageAction = {
        kind,
        sourceNodeId: "source",
        imageAssetId: originalAsset,
      };
      const result =
        kind === "decompose"
          ? layerFrame({ imageAction })
          : generation({ imageAction });
      const source = image("source");
      const another = image("other");
      const edges = [edge("other", result.id)];
      const pair = resolveNodeCompareSource(
        result,
        [result, source, another],
        edges,
      );
      expect(pair).toMatchObject({
        before: {
          assetId: originalAsset,
          label: "source",
          src: localMediaUrl("", originalAsset),
        },
        after: {
          assetId: kind === "decompose" ? "composite" : "asset-current",
        },
      });
      expect(
        resolveNodeCompareSource(result, [result, another], edges)?.before,
      ).toMatchObject({ assetId: originalAsset, label: "原图" });
    },
  );

  it("accepts one distinct upstream image and rejects ambiguity", () => {
    const source = image("source");
    const generationResult = generation();
    const other = image("other");
    const alias = { ...source, id: "alias" };
    const nodes = [source, generationResult, other, alias];
    const originalEdge = edge("source", "result");
    const resolve = (edges: Edge[]) =>
      resolveNodeCompareSource(generationResult, nodes, edges);
    expect(resolve([originalEdge])?.before.assetId).toBe(originalAsset);
    expect(
      resolve([originalEdge, edge("alias", "result")])?.before.assetId,
    ).toBe(originalAsset);
    expect(resolve([originalEdge, edge("other", "result")])).toBeNull();
    expect(resolve([])).toBeNull();

    const agent = image("agent");
    agent.data.origin = "agent";
    expect(
      resolveNodeCompareSource(
        agent,
        [...nodes, agent],
        [edge("source", "agent")],
      ),
    ).toBeNull();
  });

  it("uses the original asset ID even when its source node displays a later output", () => {
    const source = { ...generation(), id: "source" };
    const result = generation({
      imageAction: {
        kind: "upscale",
        sourceNodeId: "source",
        imageAssetId: originalAsset,
      },
    });
    expect(
      resolveNodeCompareSource(result, [source, result], [])?.before.assetId,
    ).toBe(originalAsset);
    result.data.imageAction = {
      kind: "upscale",
      sourceNodeId: "source",
      imageAssetId: "asset-current",
    };
    expect(
      resolveNodeCompareSource(
        result,
        [source, result],
        [edge("source", "result")],
      ),
    ).toBeNull();
  });

  it("keeps the original filename and only copies MIME metadata for the same asset", () => {
    const source = image("source");
    source.data.fileName = "original.webp";
    source.data.mimeType = "image/webp";
    const result = generation({
      imageAction: {
        kind: "upscale",
        sourceNodeId: source.id,
        imageAssetId: originalAsset,
      },
    });
    const original = () =>
      resolveNodeCompareSource(result, [source, result], [])?.before;
    expect(original()).toMatchObject({
      label: "original.webp",
      mimeType: "image/webp",
    });
    source.data.assetId = "replacement";
    expect(original()).toMatchObject({
      label: "original.webp",
      mimeType: undefined,
    });
    source.data.fileName = "";
    expect(original()?.label).toBe("source");
    expect(resolveNodeComparableImage(source, [source], [])?.label).toBe(
      "source",
    );
    source.data.label = "";
    expect(original()?.label).toBe("原图");
    expect(resolveNodeComparableImage(source, [source], [])?.label).toBe(
      "图片",
    );
  });

  it("rejects unfinished nodes, placeholders, video outputs and unknown plugins", () => {
    const inputs = [
      {
        ...image("upload"),
        data: { ...image("upload").data, uploading: true },
      },
      { ...image("empty"), data: { label: "空图片" } },
      { ...generation(), type: "video-generator" },
      { ...generation(), type: "unknown-addon" },
      generation({ status: "queued" }),
      generation({ status: "running" }),
      generation({ status: "failed", outputs: [] }),
      generation({ currentOutputId: "missing" }),
      layerFrame({ status: "idle" }),
      layerFrame({ layers: [] }),
    ];
    for (const node of inputs) {
      expect(resolveNodeComparableImage(node, [node], [])).toBeNull();
      expect(resolveNodeCompareSource(node, [node], [])).toBeNull();
    }
    expect(
      resolveNodeComparableImage(generation({ status: "failed" }), [], [])
        ?.assetId,
    ).toBe("asset-current");
  });

  it.skipIf(!hasRunningHub)(
    "requires an image output from a registered generation plugin",
    () => {
      const plugin = { ...generation(), type: "runninghub-workflow" };
      expect(resolveNodeComparableImage(plugin, [], [])?.assetId).toBe(
        "asset-current",
      );
      const output = plugin.data.outputs?.find(({ id }) => id === "current");
      if (!output) throw new Error("Missing fixture output");
      output.mimeType = "video/mp4";
      expect(resolveNodeComparableImage(plugin, [], [])).toBeNull();
    },
  );

  it("resolves previews through a unique eligible edge and rejects missing or cyclic sources", () => {
    const source = image("source");
    const preview = { ...image("preview"), type: "image-preview" };
    const next = { ...preview, id: "next" };
    const nodes = [source, preview, next];
    const incoming = edge("source", "preview");
    expect(
      resolveNodeComparableImage(preview, nodes, [incoming])?.assetId,
    ).toBe(originalAsset);
    expect(resolveNodeCompareSource(preview, nodes, [incoming])).toBeNull();
    expect(
      resolveNodeComparableImage(preview, nodes, [
        incoming,
        edge("source", "preview", "repeat"),
      ]),
    ).toBeNull();
    expect(
      resolveNodeComparableImage(preview, nodes, [edge("missing", "preview")]),
    ).toBeNull();
    expect(
      resolveNodeComparableImage(preview, nodes, [
        edge("next", "preview"),
        edge("preview", "next"),
      ]),
    ).toBeNull();
  });

  it("uses left-to-right, then top-to-bottom, and keeps tied positions stable", () => {
    const a = { ...image("a", 10, 200), selected: true };
    const b = { ...image("b", 50, 0), selected: true };
    const first = (nodes: WorkflowNode[]) =>
      resolveDualSelectionCompare(nodes, [])?.before.label;
    expect(first([b, a])).toBe("a");
    b.position.x = 34;
    expect(first([a, b])).toBe("b");
    b.position = a.position;
    expect(first([b, a])).toBe("a");
    expect(first([a, b])).toBe("a");
  });

  it("prefers direct provenance and one-way edges, and falls back for bidirectional edges", () => {
    const a = { ...image("source", 400, 0), selected: true };
    const b = { ...image("result"), selected: true };
    const forward = edge(a.id, b.id);
    const backward = edge(b.id, a.id);
    expect(resolveDualSelectionCompare([a, b], [forward])?.before.label).toBe(
      "source",
    );
    expect(
      resolveDualSelectionCompare([a, b], [forward, backward])?.before.label,
    ).toBe("result");
    b.data.imageAction = {
      kind: "upscale",
      sourceNodeId: a.id,
      imageAssetId: originalAsset,
    };
    expect(resolveDualSelectionCompare([b, a], [backward])?.before.label).toBe(
      "source",
    );
  });

  it("excludes duplicate assets, active drags and active resizes", () => {
    const a = { ...image("a"), selected: true };
    const b = { ...image("b"), selected: true };
    expect(
      resolveDualSelectionCompare([a, { ...b, data: a.data }], []),
    ).toBeNull();
    expect(
      resolveDualSelectionCompare([a, { ...b, dragging: true }], []),
    ).toBeNull();
    expect(
      resolveDualSelectionCompare([a, { ...b, resizing: true }], []),
    ).toBeNull();
  });
});

describe("workflow comparison entry points", () => {
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1200);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(800);
    Object.defineProperties(HTMLDialogElement.prototype, {
      showModal: {
        configurable: true,
        value(this: HTMLDialogElement) {
          this.open = true;
        },
      },
      close: {
        configurable: true,
        value(this: HTMLDialogElement) {
          this.open = false;
        },
      },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
    Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
  });

  const compareOriginal = () =>
    screen.queryByRole("button", { name: "对比原图" });
  const compareTwo = () => screen.queryByRole("button", { name: "对比两张图" });
  function setup(third = image("third", 600, 100)) {
    const detail = canvas();
    detail.content.nodes = [image("source", 100, 100), generation(), third];
    detail.content.edges = [edge("source", "result")];
    show(detail);
  }
  function select(...ids: string[]) {
    act(() =>
      flow.props.onNodesChange?.(
        (flow.props.nodes ?? []).map(({ id }) => ({
          id,
          type: "select",
          selected: ids.includes(id),
        })),
      ),
    );
  }

  it("opens the single-image result comparison and omits it on a regular upload", () => {
    setup();
    select("result");
    const entry = screen.getByRole("button", { name: "对比原图" });
    fireEvent.click(entry);
    expect(
      screen.getByRole("dialog", { name: "图片对比查看器" }),
    ).toBeVisible();
    expect(screen.getByRole("heading")).toHaveTextContent(
      /source\s*vs\s*生成结果/,
    );
    fireEvent.click(screen.getByRole("button", { name: "关闭对比查看器" }));
    select("source");
    expect(compareOriginal()).not.toBeInTheDocument();
    expect(compareTwo()).not.toBeInTheDocument();
  });

  it("keeps the compare button contextual, configurable by names and disabled when busy or blocked", () => {
    const props = {
      x: 100,
      top: 100,
      assetId: "asset",
      video: false,
      preference: { ...defaultSelectionTools, showNames: false },
      onSelectOutput: vi.fn(),
      onCompareOriginal: vi.fn(),
      onAction: vi.fn(),
      onSettings: vi.fn(),
    };
    const { rerender } = render(<SelectionToolbar {...props} busy />);
    expect(compareOriginal()).toBeDisabled();
    expect(compareOriginal()).toHaveTextContent("");
    rerender(
      <SelectionToolbar
        {...props}
        preference={{ ...props.preference, showNames: true }}
        blocked
      />,
    );
    expect(compareOriginal()).toBeDisabled();
    expect(compareOriginal()).toHaveTextContent("对比原图");
    rerender(<SelectionToolbar {...props} video />);
    expect(compareOriginal()).not.toBeInTheDocument();
  });

  it("opens on exactly two nodes even with a selected edge and preserves batch deletion", async () => {
    setup();
    expect(flow.props.multiSelectionKeyCode).toEqual([
      "Shift",
      "Meta",
      "Control",
    ]);
    select("source", "result");
    act(() =>
      flow.props.onEdgesChange?.([
        { id: "source-result", type: "select", selected: true },
      ]),
    );
    const entry = screen.getByRole("button", { name: "对比两张图" });
    expect(screen.getByRole("toolbar", { name: "多选对齐与整理" })).toHaveStyle(
      { top: "22px" },
    );
    expect(compareOriginal()).not.toBeInTheDocument();
    fireEvent.click(entry);
    expect(
      screen.getByRole("dialog", { name: "图片对比查看器" }),
    ).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "关闭对比查看器" }));

    expect(flow.props.deleteKeyCode).toEqual(["Backspace", "Delete"]);
    const nodes = (flow.props.nodes ?? []).filter((node) => node.selected);
    const edges = (flow.props.edges ?? []).filter((item) => item.selected);
    expect(await flow.props.onBeforeDelete?.({ nodes, edges })).toBe(true);
    await act(async () => flow.deleteElements({ nodes, edges }));
    expect(flow.props.nodes?.map(({ id }) => id)).toEqual(["third"]);
    expect(compareTwo()).not.toBeInTheDocument();
  });

  it("waits for box selection to finish and leaves Cmd+D available", () => {
    setup();
    flow.userSelectionActive = true;
    select("source", "result");
    expect(compareTwo()).not.toBeInTheDocument();
    flow.userSelectionActive = false;
    select("source", "result");
    const entry = screen.getByRole("button", { name: "对比两张图" });
    fireEvent.keyDown(entry, { key: "d", metaKey: true });
    expect(flow.props.nodes).toHaveLength(5);
  });

  it("hides the offscreen comparison toolbar and keeps its open dialog when selection clears", () => {
    setup();
    select("source", "result");
    const entry = screen.getByRole("button", { name: "对比两张图" });
    fireEvent.click(entry);
    const dialog = screen.getByRole("dialog", { name: "图片对比查看器" });
    act(() =>
      flow.props.onNodesChange?.(
        ["source", "result"].map((id) => ({
          type: "position",
          id,
          position: { x: 1250, y: 100 },
        })),
      ),
    );
    expect(entry).not.toBeInTheDocument();
    expect(dialog).toBeVisible();
    select();
    expect(dialog).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "关闭对比查看器" }));
  });

  it("guards native dialog shortcuts even when keys target the document body", () => {
    setup();
    select("source", "result");
    const dialog = document.createElement("dialog");
    document.body.append(dialog);
    dialog.showModal();
    try {
      for (const key of ["h", "v", "9"]) {
        expect(fireEvent.keyDown(document.body, { key })).toBe(true);
      }
      for (const key of ["z", "d"]) {
        expect(fireEvent.keyDown(document.body, { key, metaKey: true })).toBe(
          true,
        );
      }
      expect(flow.props.nodes).toHaveLength(3);
    } finally {
      dialog.remove();
    }
    expect(fireEvent.keyDown(document.body, { key: "d", metaKey: true })).toBe(
      false,
    );
    expect(flow.props.nodes).toHaveLength(5);
    expect(fireEvent.keyDown(document.body, { key: "z", metaKey: true })).toBe(
      false,
    );
    expect(flow.props.nodes).toHaveLength(3);
  });

  it("hides the dual toolbar for a video pair", () => {
    setup({ ...image("video"), type: "video-generator" });
    select("source", "video");
    expect(compareTwo()).not.toBeInTheDocument();
  });

  it("hides the dual toolbar when three image nodes are selected", () => {
    setup();
    select("source", "result", "third");
    expect(compareTwo()).not.toBeInTheDocument();
  });
});
