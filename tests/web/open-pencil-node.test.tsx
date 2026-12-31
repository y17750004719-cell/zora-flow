import "@testing-library/jest-dom/vitest";
import { OpenPencilNode } from "@/components/workflow/nodes/open-pencil-node";
import { SelectedGenerationComposer } from "@/components/workflow/nodes/selected-generation-composer";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ReactFlowProvider } from "@xyflow/react";
import { afterEach, expect, it, vi } from "vitest";

const editor = vi.hoisted(() => ({
  openOpenPencil: vi.fn(),
  bundleError: undefined as string | undefined,
}));
vi.mock("@/lib/open-pencil/open-pencil-context", () => ({
  useOpenPencil: () => editor,
}));
vi.mock("@/components/workflow/workflow-context", () => ({
  useWorkflowCanvas: () => ({}),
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
  editor.bundleError = undefined;
});

it("renders the launcher cover and opens on double-click or Enter", () => {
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
  expect(screen.getByText("应用入口").parentElement).toHaveClass(
    "rounded-[8px]",
  );
  expect(frame?.querySelector(".react-flow__handle")).toBeNull();
  if (!frame) throw new Error("Frame missing");
  fireEvent.doubleClick(frame);
  fireEvent.keyDown(frame, { key: "Enter" });
  expect(editor.openOpenPencil).toHaveBeenCalledTimes(2);
  expect(editor.openOpenPencil).toHaveBeenCalledWith({
    source: "node",
    nodeId: "node",
  });
});

it("shows the resource failure on the existing card", () => {
  editor.bundleError = "OpenPencil 资源缺失。";
  render(
    <ReactFlowProvider>
      <OpenPencilNode {...props} />
    </ReactFlowProvider>,
  );
  expect(screen.getByText(editor.bundleError)).toBeVisible();
  expect(screen.getByText("应用入口")).toBeVisible();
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
