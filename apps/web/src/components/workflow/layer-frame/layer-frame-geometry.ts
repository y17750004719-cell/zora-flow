import type { LayerFrameItem } from "@zora/shared";
import type { WorkflowNode } from "../types";

export function nodeRect(node: WorkflowNode) {
  const { width = 0, height = 0 } = node;
  const { width: measuredWidth = 0, height: measuredHeight = 0 } =
    node.measured ?? {};
  return {
    ...node.position,
    width: width > 0 ? width : measuredWidth > 0 ? measuredWidth : 320,
    height: height > 0 ? height : measuredHeight > 0 ? measuredHeight : 320,
  };
}

export function containsCenter(
  bounds: { x: number; y: number; width: number; height: number },
  item: { x: number; y: number; width: number; height: number },
) {
  const x = item.x + item.width / 2;
  const y = item.y + item.height / 2;
  return (
    x >= bounds.x &&
    x < bounds.x + bounds.width &&
    y >= bounds.y &&
    y < bounds.y + bounds.height
  );
}

export function orderedLayers(layers: readonly LayerFrameItem[]) {
  return [...layers].sort((a, b) => a.zIndex - b.zIndex);
}
