import {
  isLayerFrameCompositeFresh,
  workflowCanvasContentSchema,
} from "@zora/shared";

export function workflowThumbnailAssetId(content: unknown): string | undefined {
  const parsed = workflowCanvasContentSchema.safeParse(content);
  if (!parsed.success) return;
  for (const node of parsed.data.nodes) {
    if (
      (node.type === "image-input" ||
        (node.type === "layer-frame" &&
          isLayerFrameCompositeFresh(node.data))) &&
      node.data.assetId
    )
      return node.data.assetId;
    if (node.type !== "image-generator") continue;
    const outputs = node.data.outputs ?? [];
    const output =
      outputs.find((item) => item.id === node.data.currentOutputId) ??
      outputs[0];
    if (output?.mimeType.startsWith("image/")) return output.assetId;
  }
  return (
    parsed.data.nodes.find(
      (node) =>
        (node.type === "open-pencil" || node.type === "photocraft") &&
        node.data.previewAssetId &&
        node.data.previewRevision === node.data.sourceRevision,
    )?.data.previewAssetId ?? undefined
  );
}
