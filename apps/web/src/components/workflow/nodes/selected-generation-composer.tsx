"use client";
import { type InternalNode, useStore } from "@xyflow/react";
import type { WorkflowNode } from "../types";
import { useWorkflowCanvas } from "../workflow-context";
import { GenerationComposerOverlay } from "./generation-composer-overlay";
import { TextNodeOverlay } from "./text-node-overlay";
export function SelectedGenerationComposer({
  hideToolbar = false,
  nodeDragging = false,
}: { hideToolbar?: boolean; nodeDragging?: boolean }) {
  const { overlayBlocked, layerFrames } = useWorkflowCanvas();
  const node = useStore((state) => {
    if (layerFrames?.editingFrameId)
      return state.nodeLookup.get(layerFrames.editingFrameId) as
        | InternalNode<WorkflowNode>
        | undefined;
    if (state.userSelectionActive) return;
    let selected: WorkflowNode | undefined;
    for (const candidate of state.nodes as WorkflowNode[]) {
      if (!candidate.selected) continue;
      if (selected) return;
      selected = candidate;
    }
    if (selected)
      return state.nodeLookup.get(selected.id) as InternalNode<WorkflowNode>;
  });
  if (
    !node ||
    overlayBlocked ||
    node.type === "open-pencil" ||
    node.type === "photocraft"
  )
    return null;
  if (node.type === "text") {
    return (
      <TextNodeOverlay
        key={node.id}
        node={node}
        hidden={
          hideToolbar || nodeDragging || !!node.dragging || !!node.resizing
        }
      />
    );
  }
  return (
    <GenerationComposerOverlay
      key={node.id}
      node={node}
      hideToolbar={hideToolbar}
      dragging={nodeDragging || node.dragging === true}
    />
  );
}
