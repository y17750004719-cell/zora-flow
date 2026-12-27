import type { CanvasImageItem } from "@/lib/canvas-transform";
import { assetPreviewUrl, localMediaUrl } from "@/lib/local-media-url";
import type { Edge } from "@xyflow/react";
import { computeLayerCompositionSignature } from "@zora/shared";
import type { WorkflowNode, WorkflowNodeData } from "../types";

const mimeTypeByExtension: Record<string, string> = {
  avif: "image/avif",
  gif: "image/gif",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  png: "image/png",
  svg: "image/svg+xml",
  webp: "image/webp",
};

export function workflowInputMimeType(data: WorkflowNodeData) {
  const extension = data.fileName?.includes(".")
    ? data.fileName.split(".").at(-1)?.toLowerCase()
    : undefined;
  return (
    data.mimeType ??
    data.outputs?.find((output) => output.assetId === data.assetId)?.mimeType ??
    (extension && Object.hasOwn(mimeTypeByExtension, extension)
      ? mimeTypeByExtension[extension]
      : undefined)
  );
}

export function getWorkflowImageItems(
  nodes: WorkflowNode[],
): CanvasImageItem[] {
  const items: CanvasImageItem[] = [];
  for (const node of nodes) {
    const outputs =
      (node.type === "image-input" ||
        (node.type === "layer-frame" &&
          computeLayerCompositionSignature(node.data) !== "empty")) &&
      node.data.assetId
        ? [
            {
              id: node.id,
              assetId: node.data.assetId,
              mimeType: workflowInputMimeType(node.data) ?? "image/png",
            },
          ]
        : node.data.outputs
          ? (node.data.outputs ?? [])
          : [];
    for (const output of outputs) {
      if (!output.mimeType.startsWith("image/")) continue;
      items.push({
        kind: "canvas-image",
        id: `${node.id}:${output.id}`,
        nodeId: node.id,
        assetId: output.assetId,
        name: node.data.fileName ?? node.data.label,
        thumbnailUrl: assetPreviewUrl(output.assetId, 256),
        url: localMediaUrl("", output.assetId),
        mimeType: output.mimeType,
      });
    }
  }
  return [...new Map(items.map((item) => [item.assetId, item])).values()];
}

export function selectedWorkflowImageIds(
  nodes: WorkflowNode[],
  edges: Edge[],
): string[] {
  const assetFor = (node: WorkflowNode | undefined) =>
    node?.type === "image-input" ||
    (node?.type === "layer-frame" &&
      computeLayerCompositionSignature(node.data) !== "empty")
      ? node.data.assetId
      : node?.data.outputs
        ? node.data.outputs?.find(
            (output) =>
              output.id === node.data.currentOutputId &&
              output.mimeType.startsWith("image/"),
          )?.assetId
        : undefined;
  return [
    ...new Set(
      nodes
        .filter((node) => node.selected)
        .map((node) =>
          node.type === "image-preview"
            ? assetFor(
                nodes.find(
                  (source) =>
                    source.id ===
                    edges.find((edge) => edge.target === node.id)?.source,
                ),
              )
            : assetFor(node),
        )
        .filter((id): id is string => Boolean(id)),
    ),
  ];
}
