"use client";
import { sanitizeErrorMessage } from "@/lib/error-message";
import { cancelJob as cancelBackgroundJob } from "@/lib/server-api";
import {
  addonNodes,
  useDiscoveredCanvasContexts,
} from "@/providers/addon-nodes";
import type { Edge } from "@xyflow/react";
import { connectedWorkflowImages, connectedWorkflowTexts } from "@zora/shared";
import { useCallback, useMemo } from "react";
import type { WorkflowCanvasContextValue, WorkflowNode } from "../types";
export function useWorkflowAddonHost({
  accessToken,
  canvas,
  nodesRef,
  edgesRef,
  setEdges,
  updateNodeData,
  availableImages,
  runNodeRef,
  selectOutput,
  persistNow,
}: {
  accessToken: string;
  canvas: { id: string; projectId: string };
  nodesRef: React.MutableRefObject<WorkflowNode[]>;
  edgesRef: WorkflowCanvasContextValue["edgesRef"];
  setEdges: (edges: Edge[]) => void;
  updateNodeData: WorkflowCanvasContextValue["updateNodeData"];
  availableImages: WorkflowCanvasContextValue["availableImages"];
  runNodeRef: React.MutableRefObject<WorkflowCanvasContextValue["runNode"]>;
  selectOutput: WorkflowCanvasContextValue["selectOutput"];
  persistNow: NonNullable<WorkflowCanvasContextValue["persistNow"]>;
}) {
  const runNode = useCallback(
    (nodeId: string) => runNodeRef.current(nodeId),
    [runNodeRef],
  );
  const addonHost = useMemo(
    () => ({
      accessToken,
      canvas: { id: canvas.id, projectId: canvas.projectId },
      nodesRef: nodesRef,
      edgesRef: edgesRef,
      setEdges: setEdges,
      updateNodeData: (nodeId: string, patch: Record<string, unknown>) =>
        updateNodeData(nodeId, patch),
      cancelJob: async (jobId: string) => {
        await cancelBackgroundJob(accessToken, jobId);
      },
      availableImages,
      runNode,
      selectOutput: (nodeId: string, outputId: string) => {
        void selectOutput(nodeId, outputId);
      },
      persistNow,
      sanitizeErrorMessage,
      resolveIncomingValues: (nodeId: string, allowMissing = false) => {
        const values = connectedWorkflowImages(
          nodesRef.current,
          edgesRef.current,
          nodeId,
          allowMissing,
        );
        const edgesById = new Map(
          edgesRef.current.map((edge) => [edge.id, edge]),
        );
        for (const reference of connectedWorkflowTexts(
          nodesRef.current,
          edgesRef.current,
          nodeId,
        )) {
          const port = edgesById.get(reference.edgeId)?.targetHandle;
          if (port) values[port] = reference.text;
        }
        return values;
      },
    }),
    [
      accessToken,
      canvas.id,
      canvas.projectId,
      nodesRef,
      edgesRef,
      setEdges,
      updateNodeData,
      availableImages,
      runNode,
      selectOutput,
      persistNow,
    ],
  );
  const addonCanvasContexts = useDiscoveredCanvasContexts(addonHost);
  const enabledAddonNodes = addonNodes.filter((node) => {
    const context = addonCanvasContexts[node.manifest.id];
    return !node.isEnabled || node.isEnabled(context);
  });
  return { addonHost, addonCanvasContexts, enabledAddonNodes };
}
