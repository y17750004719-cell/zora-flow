import {
  type CanvasVisibleBounds,
  type OpenPencilDocument,
  workflowCanvasContentSchema,
} from "@zora/shared";
import { type FileState, tableRows } from "../../database/file-store.js";
import { generatedMediaPosition } from "./generated-workflow-node.js";

export type OpenPencilCanvasTarget = {
  canvasId: string;
  runId: string;
  visibleBounds?: CanvasVisibleBounds | undefined;
};

export function openPencilCanvasFor(state: FileState, canvasId: string) {
  const canvas = tableRows(state, "canvases").find(
    (row) =>
      row.id === canvasId && !row.deleted_at && row.canvas_type === "workflow",
  );
  if (!canvas) throw new Error("当前画布不可用。");
  return canvas;
}

export function writeOpenPencilCanvasCard(
  state: FileState,
  target: OpenPencilCanvasTarget,
  document: OpenPencilDocument,
  previewSize: { width: number; height: number } | undefined,
  create: boolean,
) {
  const canvas = openPencilCanvasFor(state, target.canvasId);
  const projects = tableRows(state, "projects");
  const project = projects.find(
    (row) => row.id === canvas.project_id && !row.deleted_at,
  );
  const owner = projects.find(
    (row) => row.id === document.projectId && !row.deleted_at,
  );
  if (!project || !owner || project.workspace_id !== owner.workspace_id)
    throw new Error("设计稿不属于当前画布的工作区。");
  const content = workflowCanvasContentSchema.parse(canvas.content);
  const data = {
    label: document.title,
    editorMode: "document" as const,
    designDocumentId: document.id,
    sourceRevision: document.revision,
    previewAssetId: document.previewAssetId ?? undefined,
    previewRevision: document.previewRevision,
    aspectRatio: previewSize
      ? `${previewSize.width}:${previewSize.height}`
      : undefined,
  };
  function sizeFor(longEdge: number) {
    const ratio = previewSize
      ? Math.min(3, Math.max(1 / 3, previewSize.width / previewSize.height))
      : 1;
    return {
      width: Math.round(longEdge * Math.min(1, ratio)),
      height: Math.round(longEdge * Math.min(1, 1 / ratio)),
    };
  }
  if (create) {
    const size = sizeFor(400);
    content.nodes.push({
      id: `open-pencil-${document.id}`,
      type: "open-pencil",
      ...size,
      position: generatedMediaPosition(content, size, {
        run_id: target.runId,
        ...(target.visibleBounds
          ? { visible_bounds: target.visibleBounds }
          : {}),
      }),
      data: { ...data, origin: "agent", originRunId: target.runId },
    });
  } else {
    let changed = false;
    for (const node of content.nodes) {
      if (
        node.type !== "open-pencil" ||
        node.data.designDocumentId !== document.id
      )
        continue;
      if ((node.data.sourceRevision ?? 0) > document.revision) continue;
      Object.assign(
        node,
        sizeFor(Math.max(node.width ?? 400, node.height ?? 400)),
      );
      Object.assign(node.data, data);
      changed = true;
    }
    if (!changed) return;
  }
  canvas.content = workflowCanvasContentSchema.parse(content);
  canvas.version = Number(canvas.version ?? 1) + 1;
  canvas.updated_at = new Date().toISOString();
}
