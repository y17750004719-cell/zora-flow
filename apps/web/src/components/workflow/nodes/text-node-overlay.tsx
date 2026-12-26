"use client";
import { ComposerBoundaryContext } from "@/components/canvas/composer-boundary";
import { type InternalNode, useViewport } from "@xyflow/react";
import { useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";
import { TextGeneratorComposer } from "../nodes/text-generator-composer";
import { textNodeSize } from "../nodes/text-node";
import { TextSelectionToolbar } from "../nodes/text-selection-toolbar";
import { workflowToolbarAnchorTop } from "../nodes/workflow-node-label";
import type { WorkflowNode } from "../types";
import { useWorkflowCanvas } from "../workflow-context";
export function TextNodeOverlay({
  node,
  hidden,
}: { node: InternalNode<WorkflowNode>; hidden: boolean }) {
  const {
    composerBoundaryRef,
    editingTextNodeId,
    setEditingTextNodeId,
    updateTextNodeContent,
    textGeneration,
  } = useWorkflowCanvas();
  const [boundary, setBoundary] = useState<HTMLDivElement | null>(null);
  useLayoutEffect(
    () => setBoundary(composerBoundaryRef?.current ?? null),
    [composerBoundaryRef],
  );
  const viewport = useViewport();
  if (!boundary || hidden || editingTextNodeId === node.id) return null;
  const { x, y } = node.internals.positionAbsolute;
  const width = node.width ?? node.measured.width ?? textNodeSize.width;
  const height = node.height ?? node.measured.height ?? textNodeSize.height;
  const center = viewport.x + (x + width / 2) * viewport.zoom;
  const top = viewport.y + y * viewport.zoom;
  return createPortal(
    <ComposerBoundaryContext.Provider
      value={composerBoundaryRef ? { boundaryRef: composerBoundaryRef } : null}
    >
      <TextSelectionToolbar
        x={center}
        top={workflowToolbarAnchorTop(top, viewport.zoom)}
        text={node.data.text ?? ""}
        onEdit={() => setEditingTextNodeId?.(node.id)}
        onClear={() => {
          textGeneration?.cancel(node.id);
          updateTextNodeContent?.(node.id, "");
        }}
      />
      <TextGeneratorComposer
        id={node.id}
        data={node.data}
        position={{ x: center, y: top + height * viewport.zoom + 8 }}
      />
    </ComposerBoundaryContext.Provider>,
    boundary,
  );
}
