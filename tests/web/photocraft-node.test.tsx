import "@testing-library/jest-dom/vitest";
import { PhotoCraftNode } from "@/components/workflow/nodes/photocraft-node";
import { constrainGenerationDimensions } from "@/components/workflow/utils/generation-dimensions";
import { cleanup, fireEvent, render } from "@testing-library/react";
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
const editor = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("@/lib/photocraft/photocraft-context", () => ({
  usePhotoCraft: () => editor,
}));
vi.mock("@/components/workflow/workflow-context", () => ({
  useWorkflowCanvas: () => ({ updateNodeData: vi.fn() }),
  WorkflowCanvasContext: {},
}));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  designApps.enabled = true;
});

it("shows a clean 400 × 400 card and opens the bound node", () => {
  const { container } = render(
    <ReactFlowProvider>
      <PhotoCraftNode
        id="node"
        type="photocraft"
        data={{ label: "修图" }}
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
  const card = container.querySelector("[data-node-kind=photocraft]");
  if (!card) throw new Error("PhotoCraft card missing");
  expect(card).toHaveStyle({ width: "400px", height: "400px" });
  expect(
    card.querySelector(".workflow-generator-preview[data-empty=true]"),
  ).toBeEmptyDOMElement();
  fireEvent.doubleClick(card);
  expect(editor.open).toHaveBeenCalledWith({ nodeId: "node" });
});

it.each([
  ["20:1", 400, 400 / 3],
  ["1:20", 400 / 3, 400],
  ["4:3", 400, 300],
])("sizes the card for a %s cover", (aspectRatio, width, height) => {
  const node = constrainGenerationDimensions({
    id: "node",
    type: "photocraft",
    position: { x: 0, y: 0 },
    data: { label: "修图", previewAssetId: "preview", aspectRatio },
  });
  expect(node.width).toBeCloseTo(width);
  expect(node.height).toBeCloseTo(height);
});

it("preserves the existing cover and routes disabled editor actions to settings", () => {
  designApps.enabled = false;
  const { container } = render(
    <ReactFlowProvider>
      <PhotoCraftNode
        id="node"
        type="photocraft"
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
  const card = container.querySelector('[data-node-kind="photocraft"]');
  if (!card) throw new Error("Design card missing");
  expect(card.querySelector("img")).toHaveAttribute("alt", "现有作品封面");
  fireEvent.doubleClick(card);
  fireEvent.keyDown(card, { key: "Enter" });
  expect(designApps.explainDisabled).toHaveBeenNthCalledWith(1, "photocraft");
  expect(designApps.explainDisabled).toHaveBeenNthCalledWith(2, "photocraft");
  expect(editor.open).not.toHaveBeenCalled();
});
