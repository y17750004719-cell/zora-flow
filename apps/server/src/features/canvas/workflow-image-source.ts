import {
  type WorkflowCanvasContent,
  isLayerFrameCompositeFresh,
} from "@zora/shared";

export function ownsWorkflowImage(
  node: WorkflowCanvasContent["nodes"][number] | undefined,
  id: string,
  compositeOnly = false,
): boolean {
  if (!node) return false;
  if (node.type === "image-input") return node.data.assetId === id;
  if (node.type === "layer-frame")
    return (
      (node.data.assetId === id && isLayerFrameCompositeFresh(node.data)) ||
      (!compositeOnly &&
        Boolean(node.data.layers?.some((layer) => layer.assetId === id)))
    );
  if (node.type === "video-generator") return false;
  return Boolean(
    node.data.outputs?.some(
      (output) =>
        output.id === node.data.currentOutputId &&
        output.assetId === id &&
        output.mimeType.startsWith("image/"),
    ),
  );
}
