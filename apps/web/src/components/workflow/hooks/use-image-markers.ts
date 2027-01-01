// Adapted from zhengxinlan1995-code/Atelier-Canvas@7119127ddabfbdb87dcce78c0bacb833fa6b9521 (MIT License, Copyright (c) 2026 桥豆麻衣酱工作室).
import type { ImageMarker } from "@zora/shared";
import { useRef } from "react";
import type { WorkflowCanvasContextValue, WorkflowNode } from "../types";
import {
  MAX_IMAGE_MARKERS,
  normalizeMarkerCoord,
} from "../utils/image-markers";

const empty: ImageMarker[] = [];

export function useImageMarkers(
  node: WorkflowNode,
  update: WorkflowCanvasContextValue["updateNodeData"],
  commit?: () => void,
) {
  const markers = node.data.markers ?? empty;
  const visible = node.data.markersVisible !== false;
  const latest = useRef(markers);
  latest.current = markers;
  function save(next: ImageMarker[], reveal = false) {
    latest.current = next;
    update(node.id, {
      markers: next,
      ...(reveal ? { markersVisible: true } : {}),
    });
  }
  function transact(action: () => void) {
    commit?.();
    action();
    commit?.();
  }
  return {
    markers,
    visible,
    add(x: number, y: number) {
      if (latest.current.length >= MAX_IMAGE_MARKERS)
        throw new Error("每张图片最多添加 20 个标记点。");
      const id = crypto.randomUUID();
      transact(() =>
        save(
          [
            ...latest.current,
            {
              id,
              x: normalizeMarkerCoord(x),
              y: normalizeMarkerCoord(y),
              instruction: "",
            },
          ],
          true,
        ),
      );
      return id;
    },
    move(id: string, x: number, y: number) {
      transact(() =>
        save(
          latest.current.map((marker) =>
            marker.id === id
              ? {
                  ...marker,
                  x: normalizeMarkerCoord(x),
                  y: normalizeMarkerCoord(y),
                }
              : marker,
          ),
        ),
      );
    },
    instruct(id: string, instruction: string) {
      transact(() =>
        save(
          latest.current.map((marker) =>
            marker.id === id ? { ...marker, instruction } : marker,
          ),
        ),
      );
    },
    remove(id: string) {
      transact(() => save(latest.current.filter((marker) => marker.id !== id)));
    },
    clear() {
      transact(() => save([]));
    },
    toggle() {
      transact(() => update(node.id, { markersVisible: !visible }));
    },
  };
}
