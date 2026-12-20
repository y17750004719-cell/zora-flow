import type { Edge, Viewport } from "@xyflow/react";
import {
  type WorkflowActions,
  type WorkflowCanvasContent,
  normalizeWorkflowActions,
} from "@zora/shared";
import type { WorkflowNode, WorkflowNodeData } from "../types";

function serializeNodeData(data: WorkflowNodeData) {
  const {
    imageUrl: _imageUrl,
    firstFrameUrl: _firstFrameUrl,
    lastFrameUrl: _lastFrameUrl,
    uploading: _uploading,
    outputs,
    ...persistent
  } = data;
  return {
    ...persistent,
    ...(outputs
      ? {
          outputs: outputs.map(
            ({ imageUrl: _outputUrl, videoUrl: _videoUrl, ...output }) =>
              output,
          ),
        }
      : {}),
  };
}

export function serializeGraph(
  nodes: WorkflowNode[],
  edges: Edge[],
  viewport: Viewport,
  backgroundColor?: string,
  actions?: WorkflowActions,
  layerHistoryAssetIds?: string[],
): WorkflowCanvasContent {
  const normalizedActions = normalizeWorkflowActions(actions);
  return {
    format: "zora-workflow",
    version: 1,
    nodes: nodes.map((node) => ({
      id: node.id,
      type: node.type ?? "image-input",
      position: node.position,
      ...(node.width !== undefined ? { width: node.width } : {}),
      ...(node.height !== undefined ? { height: node.height } : {}),
      data: serializeNodeData(node.data),
    })),
    edges: edges.map((edge) => ({
      id: edge.id,
      source: edge.source,
      target: edge.target,
      sourceHandle: edge.sourceHandle ?? "image",
      targetHandle: edge.targetHandle ?? "image",
      ...(edge.type ? { type: edge.type } : {}),
    })),
    viewport,
    ...(layerHistoryAssetIds?.length ? { layerHistoryAssetIds } : {}),
    ...(normalizedActions ? { actions: normalizedActions } : {}),
    ...(backgroundColor !== undefined ? { backgroundColor } : {}),
  };
}
