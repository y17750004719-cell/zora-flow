// Adapted from zhengxinlan1995-code/Atelier-Canvas@7119127ddabfbdb87dcce78c0bacb833fa6b9521 (MIT License, Copyright (c) 2026 桥豆麻衣酱工作室).
"use client";

import {
  ImageCompareLightbox,
  type ImageComparePair,
} from "@/components/chat/image-compare-lightbox";
import { getNodesBounds, useStore, useViewport } from "@xyflow/react";
import type { Edge } from "@xyflow/react";
import {
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignStartHorizontal,
  AlignStartVertical,
  SplitSquareHorizontal,
} from "lucide-react";
import { useLayoutEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import type { WorkflowNode } from "../types";
import type { AlignMode, ArrangeMode } from "../utils/canvas-alignment";
import { resolveDualSelectionCompare } from "../utils/image-compare";
import { useWorkflowCanvas } from "../workflow-context";
import {
  WORKFLOW_TOOLBAR_GAP,
  workflowToolbarAnchorTop,
} from "./workflow-node-label";

export function MultiSelectionCompareBar({
  edges,
  hideToolbar,
  nodeDragging,
}: {
  edges: readonly Edge[];
  hideToolbar: boolean;
  nodeDragging: boolean;
}) {
  const { composerBoundaryRef, overlayBlocked, layerFrames } =
    useWorkflowCanvas();
  const nodes = useStore((state) =>
    state.userSelectionActive ? undefined : (state.nodes as WorkflowNode[]),
  );
  const [boundary, setBoundary] = useState<HTMLDivElement | null>(null);
  const [comparison, setComparison] = useState<ImageComparePair>();
  useLayoutEffect(() => {
    setBoundary(composerBoundaryRef?.current ?? null);
  }, [composerBoundaryRef]);

  const available =
    !overlayBlocked &&
    !hideToolbar &&
    !nodeDragging &&
    !layerFrames?.editingFrameId;
  const pair = useMemo(
    () =>
      available && nodes ? resolveDualSelectionCompare(nodes, edges) : null,
    [available, nodes, edges],
  );

  const selected = nodes?.filter((node) => node.selected) ?? [];
  return (
    <>
      {available &&
        selected.length >= 2 &&
        !selected.some((node) => node.dragging || node.resizing) &&
        boundary && (
          <MultiSelectionCompareButton
            boundary={boundary}
            nodes={selected}
            onCompare={pair ? () => setComparison(pair) : undefined}
          />
        )}
      {comparison && (
        <ImageCompareLightbox
          {...comparison}
          onClose={() => setComparison(undefined)}
        />
      )}
    </>
  );
}

const alignButtons = [
  ["align-left", "左对齐", AlignStartVertical],
  ["align-center-x", "水平居中", AlignCenterVertical],
  ["align-right", "右对齐", AlignEndVertical],
  ["align-top", "顶对齐", AlignStartHorizontal],
  ["align-center-y", "垂直居中", AlignCenterHorizontal],
  ["align-bottom", "底对齐", AlignEndHorizontal],
] as const satisfies readonly (readonly [
  AlignMode,
  string,
  typeof AlignStartVertical,
])[];
const arrangeButtons = [
  ["horizontal", "横排"],
  ["vertical", "竖排"],
  ["grid", "宫格"],
] as const satisfies readonly (readonly [ArrangeMode, string])[];
const buttonClass =
  "flex h-7 shrink-0 items-center gap-1 rounded-md px-1.5 text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

function MultiSelectionCompareButton({
  boundary,
  nodes,
  onCompare,
}: {
  boundary: HTMLDivElement;
  nodes: WorkflowNode[];
  onCompare: (() => void) | undefined;
}) {
  const { alignSelected, arrangeSelected } = useWorkflowCanvas();
  const nodeLookup = useStore((state) => state.nodeLookup);
  const { x, y, zoom } = useViewport();
  const bounds = getNodesBounds(nodes, {
    nodeLookup,
  });
  const left = x + bounds.x * zoom;
  const top = y + bounds.y * zoom;
  const right = left + bounds.width * zoom;
  const bottom = top + bounds.height * zoom;
  if (
    top >= boundary.clientHeight ||
    bottom <= 0 ||
    left >= boundary.clientWidth ||
    right <= 0
  )
    return null;

  const width = Math.min(
    onCompare ? 424 : 320,
    Math.max(0, boundary.clientWidth - 16),
  );
  const half = width / 2;
  return createPortal(
    <div
      role="toolbar"
      aria-label="多选对齐与整理"
      data-workflow-neutral-menu=""
      className="nodrag nopan nowheel pointer-events-auto absolute z-[101] flex h-[42px] -translate-x-1/2 items-center gap-0.5 overflow-x-auto rounded-xl border border-border bg-card/95 px-1.5 text-xs shadow-card backdrop-blur-lg"
      style={{
        width,
        left: Math.max(
          half + 8,
          Math.min((left + right) / 2, boundary.clientWidth - half - 8),
        ),
        top: workflowToolbarAnchorTop(top, zoom) - 42 - WORKFLOW_TOOLBAR_GAP,
      }}
      onPointerDown={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") event.stopPropagation();
      }}
      onWheel={(event) => event.stopPropagation()}
    >
      {alignButtons.map(([mode, label, Icon]) => (
        <button
          key={mode}
          type="button"
          className={buttonClass}
          aria-label={label}
          title={label}
          onClick={() => alignSelected?.(mode, nodeLookup)}
        >
          <Icon size={15} aria-hidden="true" />
        </button>
      ))}
      <span className="mx-1 h-3 w-px shrink-0 bg-border" />
      {arrangeButtons.map(([mode, label]) => (
        <button
          key={mode}
          type="button"
          className={buttonClass}
          onClick={() => arrangeSelected?.(mode, nodeLookup)}
        >
          {label}
        </button>
      ))}
      {onCompare && (
        <>
          <span className="mx-1 h-3 w-px shrink-0 bg-border" />
          <button type="button" className={buttonClass} onClick={onCompare}>
            <SplitSquareHorizontal size={16} aria-hidden="true" />
            对比两张图
          </button>
        </>
      )}
    </div>,
    boundary,
  );
}
