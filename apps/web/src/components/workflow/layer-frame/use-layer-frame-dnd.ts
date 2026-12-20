import {
  type LayerFrameItem,
  MAX_LAYERS_PER_FRAME,
  isLayerFrameCompositeFresh,
  parseImageRatio,
} from "@zora/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import type { WorkflowGraph } from "../hooks/use-workflow-graph";
import type { WorkflowNode } from "../types";
import { containsCenter, nodeRect } from "./layer-frame-geometry";

export type SelectedLayer = { frameNodeId: string; layerId: string };

function rasterImage(mimeType: string) {
  return mimeType.startsWith("image/") && mimeType !== "image/svg+xml";
}

function dragImage(node: WorkflowNode) {
  const { data } = node;
  if (data.uploading || data.status === "queued" || data.status === "running")
    return;
  if (node.type === "image-input" || node.type === "layer-frame") {
    if (!data.assetId || !rasterImage(data.mimeType ?? "image/png")) return;
    if (
      node.type === "layer-frame" &&
      (data.status !== "succeeded" || !isLayerFrameCompositeFresh(data))
    )
      return;
    return {
      assetId: data.assetId,
      width: data.canvasWidth,
      height: data.canvasHeight,
    };
  }
  const valid = (output: NonNullable<typeof data.outputs>[number]) =>
    Boolean(output.assetId) && rasterImage(output.mimeType);
  const current = data.outputs?.find(
    (output) => output.id === data.currentOutputId,
  );
  return current
    ? valid(current)
      ? current
      : undefined
    : data.outputs?.filter(valid).at(-1);
}

export function useLayerFrameDnd(
  graph: WorkflowGraph,
  commit: () => void,
  notify: (message: string) => void,
  selectingReference = false,
) {
  const [editingFrameId, setEditingFrameId] = useState<string | null>(null);
  const [selectedLayer, selectLayer] = useState<SelectedLayer | null>(null);
  const [dropTargetFrameId, setDropTargetFrameId] = useState<string>();
  const { nodes, nodesRef, setNodes, edgesRef, setEdges } = graph;
  const dragStart = useRef<{ id: string; position: WorkflowNode["position"] }>(
    undefined,
  );
  const previousStatuses = useRef(
    new Map<string, WorkflowNode["data"]["status"]>(),
  );
  const enterEdit = useCallback(
    (frameNodeId: string) => {
      const frame = nodesRef.current.find(({ id }) => id === frameNodeId);
      if (frame?.type !== "layer-frame" || frame.data.status !== "succeeded")
        return;
      setEditingFrameId(frameNodeId);
      selectLayer((current) =>
        current?.frameNodeId === frameNodeId ? current : null,
      );
      const next = nodesRef.current.map((node) => {
        const selected = node.id === frameNodeId;
        return Boolean(node.selected) === selected
          ? node
          : { ...node, selected };
      });
      nodesRef.current = next;
      setNodes(next);
    },
    [nodesRef, setNodes],
  );

  const exitEdit = useCallback(() => {
    setEditingFrameId(null);
    selectLayer(null);
  }, []);

  useEffect(() => {
    const statuses = new Map<string, WorkflowNode["data"]["status"]>();
    let completedFrameId: string | undefined;
    for (const { id, type, data } of nodes) {
      if (type !== "layer-frame") continue;
      statuses.set(id, data.status);
      const previous = previousStatuses.current.get(id);
      if (
        data.status === "succeeded" &&
        (previous === "queued" || previous === "running")
      )
        completedFrameId = id;
    }
    previousStatuses.current = statuses;
    if (editingFrameId) {
      if (statuses.get(editingFrameId) !== "succeeded") exitEdit();
    } else if (
      completedFrameId &&
      !selectingReference &&
      !document.querySelector("dialog[open], [data-workflow-local-editor]")
    ) {
      enterEdit(completedFrameId);
    }
  }, [nodes, editingFrameId, enterEdit, exitEdit, selectingReference]);

  function sourceFor(node: WorkflowNode) {
    if (node.type === "layer-frame") return;
    const incoming =
      node.type === "image-preview"
        ? edgesRef.current.find((edge) => edge.target === node.id)
        : undefined;
    const upstream =
      node.type === "image-preview"
        ? nodesRef.current.find((item) => item.id === incoming?.source)
        : node;
    if (!upstream) return;
    const image = dragImage(upstream);
    if (!image) return;
    return { image, upstream, move: node.type === "image-input" };
  }

  function target(
    node: WorkflowNode,
    source: NonNullable<ReturnType<typeof sourceFor>>,
    point?: WorkflowNode["position"],
  ) {
    const hit =
      !source.move && point
        ? { ...point, width: 0, height: 0 }
        : nodeRect(node);
    return nodesRef.current
      .slice()
      .reverse()
      .find(
        (frame) =>
          frame.type === "layer-frame" &&
          frame.id !== source.upstream.id &&
          frame.data.status === "succeeded" &&
          frame.data.canvasWidth &&
          frame.data.canvasHeight &&
          containsCenter(nodeRect(frame), hit),
      );
  }

  function startDrag(node: WorkflowNode) {
    dragStart.current = { id: node.id, position: { ...node.position } };
  }

  function absorb(
    node: WorkflowNode,
    single = true,
    point?: WorkflowNode["position"],
  ) {
    setDropTargetFrameId(undefined);
    const start = dragStart.current;
    dragStart.current = undefined;
    if (!single) return;
    const source = sourceFor(node);
    if (!source) return;
    const frame = target(node, source, point);
    const canvasWidth = frame?.data.canvasWidth;
    const canvasHeight = frame?.data.canvasHeight;
    if (!frame || !canvasWidth || !canvasHeight) return;
    const { image, move, upstream } = source;
    if (!move && start?.id !== node.id) return;
    const layers = frame.data.layers ?? [];
    if (layers.length >= MAX_LAYERS_PER_FRAME) {
      notify("图层画板最多容纳 50 个图层。");
      return;
    }
    const frameRect = nodeRect(frame);
    const rect = nodeRect(node);
    const scaleX = canvasWidth / frameRect.width;
    const scaleY = move ? scaleX : canvasHeight / frameRect.height;
    let width = rect.width * scaleX;
    let height = rect.height * scaleY;
    let naturalWidth = rect.width;
    let naturalHeight = rect.height;
    if (!move) {
      if (image.width && image.width > 0 && image.height && image.height > 0) {
        naturalWidth = image.width;
        naturalHeight = image.height;
      } else if (upstream.data.aspectRatio) {
        try {
          naturalWidth =
            naturalHeight * parseImageRatio(upstream.data.aspectRatio);
        } catch {
          // Legacy nodes can lack valid image dimensions.
        }
      }
      const fit = Math.min(
        width / naturalWidth,
        height / naturalHeight,
        canvasWidth / naturalWidth,
        canvasHeight / naturalHeight,
      );
      width = naturalWidth * fit;
      height = naturalHeight * fit;
    }
    const center =
      !move && point
        ? point
        : {
            x: rect.x + rect.width / 2,
            y: rect.y + rect.height / 2,
          };
    const layer: LayerFrameItem = {
      id: crypto.randomUUID(),
      assetId: image.assetId,
      name: (
        upstream.data.fileName?.trim() ||
        node.data.label.trim() ||
        "图片"
      ).slice(0, 64),
      x: (center.x - frameRect.x) * scaleX - width / 2,
      y: (center.y - frameRect.y) * scaleY - height / 2,
      width,
      height,
      naturalWidth: Math.max(1, Math.round(naturalWidth)),
      naturalHeight: Math.max(1, Math.round(naturalHeight)),
      zIndex: Math.max(-1, ...layers.map((item) => item.zIndex)) + 1,
      visible: true,
      locked: false,
    };
    const nextNodes = nodesRef.current
      .filter((item) => !move || item.id !== node.id)
      .map((item) =>
        item.id === frame.id
          ? {
              ...item,
              selected: true,
              dragging: false,
              data: { ...item.data, layers: [...layers, layer] },
            }
          : {
              ...item,
              selected: false,
              ...(item.id === start?.id && {
                dragging: false,
                position: start.position,
              }),
            },
      );
    if (move) {
      const nextEdges = edgesRef.current.filter(
        (edge) => edge.source !== node.id && edge.target !== node.id,
      );
      if (nextEdges.length < edgesRef.current.length)
        notify("已移除原图连线。");
      edgesRef.current = nextEdges;
      setEdges(nextEdges);
    }
    nodesRef.current = nextNodes;
    setNodes(nextNodes);
    setEditingFrameId(frame.id);
    selectLayer({ frameNodeId: frame.id, layerId: layer.id });
    commit();
  }

  function finishLayerDrag(
    frameId: string,
    layer: LayerFrameItem,
    detach: boolean,
  ) {
    const frame = nodesRef.current.find((item) => item.id === frameId);
    if (
      !frame?.data.canvasWidth ||
      !frame.data.layers?.some((item) => item.id === layer.id && !item.locked)
    )
      return;
    if (!detach) {
      graph.updateNodeData(frameId, {
        layers: frame.data.layers.map((item) =>
          item.id === layer.id ? layer : item,
        ),
      });
      commit();
      return;
    }
    if (nodesRef.current.length >= 500) {
      notify("画布最多容纳 500 个节点。");
      return;
    }
    const rect = nodeRect(frame);
    const scale = rect.width / frame.data.canvasWidth;
    const displayScale = Math.max(
      scale,
      80 / Math.min(layer.width, layer.height),
    );
    const next = nodesRef.current.map((item) => ({
      ...item,
      selected: false,
      data:
        item.id === frameId
          ? {
              ...item.data,
              layers: frame.data.layers?.filter(
                (current) => current.id !== layer.id,
              ),
            }
          : item.data,
    }));
    next.push({
      id: crypto.randomUUID(),
      type: "image-input",
      selected: true,
      position: { x: rect.x + layer.x * scale, y: rect.y + layer.y * scale },
      width: layer.width * displayScale,
      height: layer.height * displayScale,
      data: {
        label: layer.name,
        assetId: layer.assetId,
        mimeType: "image/png",
        aspectRatio: `${layer.width}:${layer.height}`,
      },
    });
    nodesRef.current = next;
    setNodes(next);
    selectLayer(null);
    commit();
  }

  return {
    editingFrameId,
    enterEdit,
    exitEdit,
    selectedLayer,
    selectLayer,
    dropTargetFrameId,
    finishLayerDrag,
    startDrag,
    absorb,
    highlight: (
      node: WorkflowNode,
      single = true,
      point?: WorkflowNode["position"],
    ) => {
      const source = single && sourceFor(node);
      setDropTargetFrameId(
        source ? target(node, source, point)?.id : undefined,
      );
    },
  };
}
