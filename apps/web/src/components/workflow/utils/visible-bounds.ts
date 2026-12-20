import type { Viewport } from "@xyflow/react";
import type { CanvasVisibleBounds } from "@zora/shared";

export function computeCanvasVisibleBounds(
  { x, y, zoom }: Viewport,
  containerWidth: number,
  containerHeight: number,
  rightInset = 0,
): CanvasVisibleBounds | undefined {
  if (
    ![x, y, zoom, containerWidth, containerHeight, rightInset].every(
      Number.isFinite,
    ) ||
    zoom <= 0
  )
    return undefined;
  const usableWidth = containerWidth - Math.max(0, rightInset);
  if (usableWidth <= 0 || containerHeight <= 0) return undefined;
  const bounds = {
    x: -x / zoom || 0,
    y: -y / zoom || 0,
    width: usableWidth / zoom,
    height: containerHeight / zoom,
  };
  if (
    Object.values(bounds).every(Number.isFinite) &&
    bounds.width > 0 &&
    bounds.height > 0
  )
    return bounds;
}
