// Adapted from zhengxinlan1995-code/Atelier-Canvas@7119127ddabfbdb87dcce78c0bacb833fa6b9521 (MIT License, Copyright (c) 2026 桥豆麻衣酱工作室).
import { useCallback } from "react";
import type { WorkflowNode } from "../types";
import {
  type AlignMode,
  type AlignedRect,
  type ArrangeMode,
  applyBasicAlign,
  arrangeRectsGrid,
  arrangeRectsHorizontal,
  arrangeRectsVertical,
  getArrangeAnchorFromSelectionFrame,
} from "../utils/canvas-alignment";
import type { WorkflowGraph } from "./use-workflow-graph";
import type { useWorkflowHistory } from "./use-workflow-history";

export type ArrangeNodeLookup = ReadonlyMap<
  string,
  { measured?: WorkflowNode["measured"] }
>;

function selectedRects(
  nodes: readonly WorkflowNode[],
  lookup: ArrangeNodeLookup,
) {
  return nodes
    .filter((node) => node.selected)
    .map((node) => {
      const measured = lookup.get(node.id)?.measured;
      const width =
        measured?.width ??
        node.measured?.width ??
        node.width ??
        (node.type === "text" ? 280 : 320);
      const height =
        measured?.height ??
        node.measured?.height ??
        node.height ??
        (node.type === "text"
          ? 160
          : node.type === "video-generator"
            ? (width * 9) / 16
            : width);
      return { id: node.id, ...node.position, width, height };
    });
}

const arrange = {
  horizontal: arrangeRectsHorizontal,
  vertical: arrangeRectsVertical,
  grid: arrangeRectsGrid,
};

export function useWorkflowArrange(
  { nodesRef, setNodes }: WorkflowGraph,
  { commit }: Pick<ReturnType<typeof useWorkflowHistory>, "commit">,
) {
  const apply = useCallback(
    (
      lookup: ArrangeNodeLookup,
      layout: (rects: AlignedRect[]) => AlignedRect[],
    ) => {
      const nodes = nodesRef.current;
      const rects = selectedRects(nodes, lookup);
      if (
        rects.length < 2 ||
        nodes.some((node) => node.selected && (node.dragging || node.resizing))
      )
        return;
      const positions = new Map(
        layout(rects).map(({ id, x, y }) => [id, { x, y }]),
      );
      let changed = false;
      const next = nodes.map((node) => {
        const position = positions.get(node.id);
        if (
          !position ||
          (Math.abs(position.x - node.position.x) < 0.5 &&
            Math.abs(position.y - node.position.y) < 0.5)
        )
          return node;
        changed = true;
        return { ...node, position };
      });
      if (!changed) return;
      commit();
      nodesRef.current = next;
      setNodes(next);
      commit();
    },
    [commit, nodesRef, setNodes],
  );

  const alignSelected = useCallback(
    (mode: AlignMode, lookup: ArrangeNodeLookup) =>
      apply(lookup, (rects) => applyBasicAlign(rects, mode)),
    [apply],
  );
  const arrangeSelected = useCallback(
    (mode: ArrangeMode, lookup: ArrangeNodeLookup) =>
      apply(lookup, (rects) =>
        arrange[mode](rects, getArrangeAnchorFromSelectionFrame(rects)),
      ),
    [apply],
  );
  return { alignSelected, arrangeSelected };
}
