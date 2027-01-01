import "@testing-library/jest-dom/vitest";
import { OpenPencilNode } from "@/components/workflow/nodes/open-pencil-node";
import { SelectedGenerationComposer } from "@/components/workflow/nodes/selected-generation-composer";
import { constrainGenerationDimensions } from "@/components/workflow/utils/generation-dimensions";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ReactFlowProvider } from "@xyflow/react";
import { afterEach, expect, it, vi } from "vitest";

const designApps = vi.hoisted(() => ({
  enabled: true,
  explainDisabled: vi.fn(),
}));
vi.mock("@/lib/design-apps/design-apps-context", () => ({
  useDesignApps: () => ({
    isEnabled: () => designApps.enabled,
    explainDisabled: designApps.explainDisabled,
  }),
}));
const editor = vi.hoisted(() => ({
  openDocument: vi.fn(),
  updateNodeData: vi.fn(),
  session: undefined as
    | import("@/lib/open-pencil/session").ProjectDocumentSession
    | undefined,
  bundleError: undefined as string | undefined,
}));
vi.mock("@/lib/open-pencil/open-pencil-context", () => ({
  useOpenPencil: () => editor,
}));
vi.mock("@/components/workflow/workflow-context", () => ({
  useWorkflowCanvas: () => ({ updateNodeData: editor.updateNodeData }),
  WorkflowCanvasContext: {},
}));

const props = {
  id: "node",
  type: "open-pencil",
  data: { label: "OpenPencil" },
  selected: true,
  positionAbsoluteX: 0,
  positionAbsoluteY: 0,
  dragging: false,
  zIndex: 0,
  isConnectable: false,
  deletable: true,
  draggable: true,
  selectable: true,
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  designApps.enabled = true;
  editor.bundleError = undefined;
  editor.session = undefined;
});

it("renders a plain 400 × 400 blank card and opens on double-click or Enter", () => {
  const { container } = render(
    <ReactFlowProvider>
      <OpenPencilNode {...props} />
    </ReactFlowProvider>,
  );
  const frame = container.querySelector<HTMLElement>(
    "[data-node-kind=open-pencil]",
  );
  expect(frame).toBeTruthy();
  expect(
    frame?.querySelector("[data-node-external-label] svg"),
  ).toHaveAttribute("width", "15");
  const preview = frame?.querySelector(".workflow-generator-preview");
  expect(preview).toHaveAttribute("data-empty", "true");
  expect(preview).toBeEmptyDOMElement();
  expect(frame).toHaveStyle({ width: "400px", height: "400px" });
  expect(frame?.querySelector(".react-flow__handle")).toBeNull();
  if (!frame) throw new Error("Frame missing");
  fireEvent.doubleClick(frame);
  fireEvent.keyDown(frame, { key: "Enter" });
  expect(editor.openDocument).toHaveBeenCalledTimes(2);
  expect(editor.openDocument).toHaveBeenCalledWith("node", undefined);
});

it("shows the resource failure on the existing card", () => {
  editor.bundleError = "OpenPencil 资源缺失。";
  render(
    <ReactFlowProvider>
      <OpenPencilNode {...props} />
    </ReactFlowProvider>,
  );
  expect(screen.getByText(editor.bundleError)).toBeVisible();
  expect(screen.queryByText("应用入口")).toBeNull();
});

it("does not mount a generation composer for a selected launcher", () => {
  const node = {
    id: "node",
    type: "open-pencil",
    position: { x: 0, y: 0 },
    data: props.data,
    selected: true,
  };
  const { container } = render(
    <ReactFlowProvider initialNodes={[node]}>
      <SelectedGenerationComposer />
    </ReactFlowProvider>,
  );
  expect(container).toBeEmptyDOMElement();
});

it("renders a real cover, pending tooltip and missing cover fallback", () => {
  const { container, rerender } = render(
    <ReactFlowProvider>
      <OpenPencilNode
        {...props}
        data={{
          label: "设计稿",
          previewAssetId: "cover",
          aspectRatio: "420:512",
          sourceRevision: 2,
          previewRevision: 1,
        }}
      />
    </ReactFlowProvider>,
  );
  expect(screen.getByTitle("封面待更新")).toBeVisible();
  fireEvent.error(screen.getByRole("img", { name: "设计稿封面" }));
  expect(
    container.querySelector(".workflow-generator-preview"),
  ).toHaveAttribute("data-empty", "true");
  expect(editor.updateNodeData).toHaveBeenCalledWith("node", {
    aspectRatio: undefined,
  });
  rerender(
    <ReactFlowProvider>
      <OpenPencilNode
        {...props}
        data={{
          label: "设计稿",
          previewAssetId: "cover",
          sourceRevision: 2,
          previewRevision: 2,
        }}
      />
    </ReactFlowProvider>,
  );
  expect(screen.getByTitle("封面暂不可用")).toBeVisible();
});

it("fits portrait and landscape covers after each save and clamps a very thin cover", () => {
  const card = (previewAssetId: string, aspectRatio?: string) => {
    const node = constrainGenerationDimensions({
      id: props.id,
      type: props.type,
      position: { x: 0, y: 0 },
      width: 480,
      height: 480,
      data: { ...props.data, previewAssetId, aspectRatio },
    });
    if (node.width === undefined || node.height === undefined)
      throw new Error("Card dimensions missing");
    return (
      <ReactFlowProvider>
        <OpenPencilNode
          {...props}
          data={node.data}
          width={node.width}
          height={node.height}
        />
      </ReactFlowProvider>
    );
  };
  const { container, rerender } = render(card("portrait"));
  const frame = container.querySelector("[data-node-kind=open-pencil]");
  const loadCover = (width: number, height: number) => {
    const image = screen.getByRole("img", { name: "OpenPencil封面" });
    Object.defineProperties(image, {
      naturalWidth: { value: width, configurable: true },
      naturalHeight: { value: height, configurable: true },
    });
    fireEvent.load(image);
    expect(editor.updateNodeData).toHaveBeenLastCalledWith("node", {
      aspectRatio: `${width}:${height}`,
    });
    expect(image.parentElement).toHaveAttribute("data-empty", "false");
    expect(image).toHaveClass("object-contain");
  };

  loadCover(420, 512);
  rerender(card("portrait", "420:512"));
  expect(frame).toHaveStyle({ width: "393.75px", height: "480px" });
  fireEvent.load(screen.getByRole("img", { name: "OpenPencil封面" }));
  expect(editor.updateNodeData).toHaveBeenCalledTimes(1);

  rerender(card("landscape", "420:512"));
  loadCover(512, 320);
  rerender(card("landscape", "512:320"));
  expect(frame).toHaveStyle({ width: "480px", height: "300px" });

  rerender(card("thin", "512:320"));
  loadCover(512, 16);
  rerender(card("thin", "512:16"));
  expect(frame).toHaveStyle({ width: "480px", height: "160px" });
});

it("shows only the bound node's saving and dirty states", () => {
  editor.session = {
    kind: "project-document",
    seq: 1,
    binding: {
      nodeId: "node",
      documentId: "doc",
      accessToken: "local",
      projectId: "project",
      canvasId: "canvas",
      onCopy: vi.fn(),
      onDocument: vi.fn(),
    },
    expectedFileName: "doc.fig",
    document: {
      id: "doc",
      projectId: "project",
      appId: "open-pencil",
      title: "未命名",
      sourceAssetId: "source",
      previewAssetId: null,
      previewRevision: 1,
      revision: 1,
      editorVersion: "v0.19.0",
      updatedAt: "2026-12-31T08:00:00.000Z",
    },
    dirty: true,
    dirtySeq: 1,
    saving: true,
    cleanSignal: 0,
  };
  render(
    <ReactFlowProvider>
      <OpenPencilNode
        {...props}
        data={{ ...props.data, designDocumentId: "doc" }}
      />
    </ReactFlowProvider>,
  );
  expect(screen.getByRole("img", { name: "未保存" })).toBeInTheDocument();
  expect(screen.getByText("保存中…")).toBeInTheDocument();
});

it("preserves the existing cover and routes disabled editor actions to settings", () => {
  designApps.enabled = false;
  const { container } = render(
    <ReactFlowProvider>
      <OpenPencilNode
        id="node"
        type="open-pencil"
        data={{ label: "现有作品", previewAssetId: "fixture-preview" }}
        selected
        positionAbsoluteX={0}
        positionAbsoluteY={0}
        dragging={false}
        zIndex={0}
        isConnectable={false}
        deletable
        draggable
        selectable
      />
    </ReactFlowProvider>,
  );
  const card = container.querySelector('[data-node-kind="open-pencil"]');
  if (!card) throw new Error("Design card missing");
  expect(card.querySelector("img")).toHaveAttribute("alt", "现有作品封面");
  fireEvent.doubleClick(card);
  fireEvent.keyDown(card, { key: "Enter" });
  expect(designApps.explainDisabled).toHaveBeenNthCalledWith(1, "open-pencil");
  expect(designApps.explainDisabled).toHaveBeenNthCalledWith(2, "open-pencil");
  expect(editor.openDocument).not.toHaveBeenCalled();
});
