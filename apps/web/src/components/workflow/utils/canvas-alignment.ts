// Adapted from zhengxinlan1995-code/Atelier-Canvas@7119127ddabfbdb87dcce78c0bacb833fa6b9521 (MIT License, Copyright (c) 2026 桥豆麻衣酱工作室).
export type AlignMode =
  | "align-left"
  | "align-center-x"
  | "align-right"
  | "align-top"
  | "align-center-y"
  | "align-bottom";
export type ArrangeMode = "horizontal" | "vertical" | "grid";
export type AlignedRect = {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
};
type Anchor = { x: number; y: number; centerX: number };
const H_SPACING = 42;
const V_SPACING = 64;

export function getArrangeAnchorFromSelectionFrame(
  rects: readonly AlignedRect[],
): Anchor {
  if (rects.length === 0) return { x: 0, y: 0, centerX: 0 };
  const x = Math.min(...rects.map((rect) => rect.x));
  const y = Math.min(...rects.map((rect) => rect.y));
  const right = Math.max(...rects.map((rect) => rect.x + rect.width));
  return { x, y, centerX: (x + right) / 2 };
}

function sortSelectedReadingOrder(rects: readonly AlignedRect[]) {
  const sorted = [...rects].sort(
    (a, b) =>
      a.y - b.y || a.x - b.x || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  const rows: AlignedRect[][] = [];
  let rowTop = Number.NEGATIVE_INFINITY;
  for (const rect of sorted) {
    const row = rows.at(-1);
    if (row && rect.y - rowTop <= 24) {
      row.push(rect);
    } else {
      rows.push([rect]);
      rowTop = rect.y;
    }
  }
  return rows.flatMap((row) => row.sort((a, b) => a.x - b.x));
}

export function applyBasicAlign(
  rects: readonly AlignedRect[],
  mode: AlignMode,
) {
  const { x, y, centerX } = getArrangeAnchorFromSelectionFrame(rects);
  const right = Math.max(...rects.map((rect) => rect.x + rect.width));
  const bottom = Math.max(...rects.map((rect) => rect.y + rect.height));
  return rects.map((rect) => {
    switch (mode) {
      case "align-left":
        return { ...rect, x: Math.round(x) };
      case "align-center-x":
        return { ...rect, x: Math.round(centerX - rect.width / 2) };
      case "align-right":
        return { ...rect, x: Math.round(right - rect.width) };
      case "align-top":
        return { ...rect, y: Math.round(y) };
      case "align-center-y":
        return { ...rect, y: Math.round((y + bottom - rect.height) / 2) };
      case "align-bottom":
        return { ...rect, y: Math.round(bottom - rect.height) };
    }
  });
}

export function arrangeRectsHorizontal(
  rects: readonly AlignedRect[],
  anchor: Anchor,
  gap = H_SPACING,
) {
  let x = Math.round(anchor.x);
  return sortSelectedReadingOrder(rects).map((rect) => {
    const next = { ...rect, x, y: Math.round(anchor.y) };
    x += Math.ceil(rect.width + gap);
    return next;
  });
}

export function arrangeRectsVertical(
  rects: readonly AlignedRect[],
  anchor: Anchor,
  gap = V_SPACING,
) {
  let y = Math.round(anchor.y);
  return sortSelectedReadingOrder(rects).map((rect) => {
    const next = { ...rect, x: Math.round(anchor.centerX - rect.width / 2), y };
    y += Math.ceil(rect.height + gap);
    return next;
  });
}

export function arrangeRectsGrid(
  rects: readonly AlignedRect[],
  anchor: Anchor,
  gap = H_SPACING,
  rowGap = V_SPACING,
) {
  const selected = sortSelectedReadingOrder(rects);
  const columns = Math.ceil(Math.sqrt(selected.length));
  const widths = Array.from({ length: columns }, () => 0);
  const heights = Array.from(
    { length: Math.ceil(selected.length / columns) },
    () => 0,
  );
  selected.forEach(({ width, height }, index) => {
    const column = index % columns;
    const row = Math.floor(index / columns);
    widths[column] = Math.max(widths[column] ?? 0, Math.ceil(width));
    heights[row] = Math.max(heights[row] ?? 0, Math.ceil(height));
  });
  let x = Math.round(anchor.x);
  let y = Math.round(anchor.y);
  const columnStarts = widths.map((width) => {
    const start = x;
    x += width + gap;
    return start;
  });
  const rowStarts = heights.map((height) => {
    const start = y;
    y += height + rowGap;
    return start;
  });
  return selected.map((rect, index) => ({
    ...rect,
    x: columnStarts[index % columns] ?? anchor.x,
    y: rowStarts[Math.floor(index / columns)] ?? anchor.y,
  }));
}
