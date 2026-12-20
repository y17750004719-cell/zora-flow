import type { WorkflowCanvasDetail } from "@zora/shared";

type Canvas = WorkflowCanvasDetail;

export function workflowCanvasFixture(
  details: Partial<Omit<Canvas, "content">> = {},
  content: Partial<Canvas["content"]> = {},
): Canvas {
  return {
    id: "canvas-1",
    name: "Workflow",
    projectId: "project-1",
    canvasType: "workflow",
    version: 1,
    ...details,
    content: {
      format: "zora-workflow",
      version: 1,
      nodes: [],
      edges: [],
      viewport: { x: 0, y: 0, zoom: 1 },
      ...content,
    },
  };
}
