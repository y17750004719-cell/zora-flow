import { useWorkflowArrange } from "@/components/workflow/hooks/use-workflow-arrange";
import type { WorkflowGraph } from "@/components/workflow/hooks/use-workflow-graph";
import type { WorkflowNode } from "@/components/workflow/types";
import {
  applyBasicAlign,
  arrangeRectsGrid,
  arrangeRectsHorizontal,
  arrangeRectsVertical,
  getArrangeAnchorFromSelectionFrame,
} from "@/components/workflow/utils/canvas-alignment";
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const rects = [
  { id: "a", x: 0, y: 0, width: 70.5, height: 90.5 },
  { id: "b", x: 110, y: 10, width: 90, height: 85.1 },
  { id: "c", x: 25, y: 100, width: 155, height: 46 },
];

describe("canvas arrangement", () => {
  it("aligns all six axes and reserves measured row and column gaps", () => {
    const rounded = (value: number) => Math.round(value);
    expect(applyBasicAlign(rects, "align-left").map(({ x }) => x)).toEqual([
      0, 0, 0,
    ]);
    expect(
      applyBasicAlign(rects, "align-center-x").map(({ x, width }) =>
        rounded(x + width / 2),
      ),
    ).toEqual([100, 100, 101]);
    expect(
      applyBasicAlign(rects, "align-right").map(({ x, width }) =>
        rounded(x + width),
      ),
    ).toEqual([201, 200, 200]);
    expect(applyBasicAlign(rects, "align-top").map(({ y }) => y)).toEqual([
      0, 0, 0,
    ]);
    expect(applyBasicAlign(rects, "align-center-y").map(({ y }) => y)).toEqual([
      28, 30, 50,
    ]);
    expect(applyBasicAlign(rects, "align-bottom").map(({ y }) => y)).toEqual([
      56, 61, 100,
    ]);
    const anchor = getArrangeAnchorFromSelectionFrame(rects);
    const horizontal = arrangeRectsHorizontal(rects, anchor);
    const vertical = arrangeRectsVertical(rects, anchor);
    const grid = arrangeRectsGrid(rects, anchor);
    expect(horizontal.map(({ x }) => x)).toEqual([0, 113, 245]);
    expect(vertical.map(({ y }) => y)).toEqual([0, 155, 305]);
    expect(grid.map(({ y }) => y)).toEqual([0, 0, 155]);
  });

  it("orders staggered selections by anchored rows regardless of input order", () => {
    const a = { id: "a", x: 100, y: 0, width: 40, height: 40 };
    const b = { ...a, id: "b", x: 50, y: 20 };
    const c = { ...a, id: "c", x: 0, y: 40 };
    for (const selection of [
      [a, b, c],
      [c, b, a],
      [b, c, a],
    ]) {
      const anchor = getArrangeAnchorFromSelectionFrame(selection);
      for (const arrange of [
        arrangeRectsHorizontal,
        arrangeRectsVertical,
        arrangeRectsGrid,
      ]) {
        expect(arrange(selection, anchor).map(({ id }) => id)).toEqual([
          "b",
          "a",
          "c",
        ]);
      }
    }
    const tied = [{ ...a, id: "z" }, a];
    expect(
      arrangeRectsHorizontal(
        tied,
        getArrangeAnchorFromSelectionFrame(tied),
      ).map(({ id }) => id),
    ).toEqual(["a", "z"]);
  });

  it("returns a finite anchor and empty layouts for an empty selection", () => {
    const anchor = getArrangeAnchorFromSelectionFrame([]);
    expect(anchor).toEqual({ x: 0, y: 0, centerX: 0 });
    expect(arrangeRectsHorizontal([], anchor)).toEqual([]);
    expect(arrangeRectsVertical([], anchor)).toEqual([]);
    expect(arrangeRectsGrid([], anchor)).toEqual([]);
  });

  it("uses measured sizes, commits around the update, and skips unchanged operations", () => {
    const nodes: WorkflowNode[] = rects.map(({ id }) => ({
      id,
      type: "image-input",
      position: { x: 0, y: 0 },
      data: { label: id },
      selected: true,
    }));
    const nodesRef = { current: nodes };
    const snapshots: WorkflowNode[][] = [];
    const commit = vi.fn(() => snapshots.push(nodesRef.current));
    const setNodes = vi.fn();
    const lookup = new Map(
      rects.map(({ id, width, height }) => [
        id,
        { measured: { width, height } },
      ]),
    );
    const { result, unmount } = renderHook(() =>
      useWorkflowArrange({ nodesRef, setNodes } as unknown as WorkflowGraph, {
        commit,
      }),
    );
    act(() => result.current.alignSelected("align-left", lookup));
    expect(commit).not.toHaveBeenCalled();
    act(() => result.current.arrangeSelected("vertical", lookup));
    expect(snapshots).toEqual([nodes, nodesRef.current]);
    expect(nodesRef.current[1]?.position.y).toBe(155);
    expect(setNodes).toHaveBeenCalledOnce();
    act(() => result.current.arrangeSelected("vertical", lookup));
    expect(commit).toHaveBeenCalledTimes(2);
    unmount();
  });
});
