import { getAddonNode } from "@/providers/addon-nodes";
import { OPEN_PENCIL_NODE_TYPE, parseImageRatio } from "@zora/shared";
import type { WorkflowNode } from "../types";

export function constrainGenerationDimensions(
  node: WorkflowNode,
): WorkflowNode {
  const isOpenPencil = node.type === OPEN_PENCIL_NODE_TYPE;
  if (
    !isOpenPencil &&
    node.type !== "image-input" &&
    node.type !== "layer-frame" &&
    node.type !== "image-generator" &&
    node.type !== "video-generator" &&
    getAddonNode(node.type ?? "")?.canvasFrame !== "generation"
  )
    return node;

  const output =
    isOpenPencil || node.type === "image-input"
      ? undefined
      : node.data.outputs?.find(
          (item) => item.id === node.data.currentOutputId,
        );
  let ratio = node.type === "video-generator" ? 16 / 9 : 1;
  try {
    if (!isOpenPencil || node.data.previewAssetId)
      ratio = parseImageRatio(node.data.aspectRatio ?? String(ratio));
  } catch {
    // Incomplete custom ratio input keeps the node at its default ratio.
  }
  if (
    node.type === "layer-frame" &&
    node.data.canvasWidth &&
    node.data.canvasHeight
  )
    ratio = node.data.canvasWidth / node.data.canvasHeight;
  if (
    output &&
    output.width > 0 &&
    output.height > 0 &&
    Number.isFinite(output.width / output.height)
  )
    ratio = output.width / output.height;

  if (isOpenPencil) ratio = Math.min(3, Math.max(1 / 3, ratio));
  const currentLongSide = Math.max(node.width ?? 0, node.height ?? 0) || 400;
  const longSide = isOpenPencil
    ? currentLongSide
    : Math.max(currentLongSide, 80 * Math.max(ratio, 1 / ratio));
  const width = ratio >= 1 ? longSide : longSide * ratio;
  const height = ratio >= 1 ? longSide / ratio : longSide;
  if (
    node.width !== undefined &&
    node.height !== undefined &&
    Math.abs(node.width - width) < 0.000001 &&
    Math.abs(node.height - height) < 0.000001
  )
    return node;
  return { ...node, width, height };
}
