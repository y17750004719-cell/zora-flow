import { assetPreviewUrl } from "@/lib/local-media-url";
import { getImageDisplayDimensions } from "@/lib/media-display-dimensions";
import { getVideoDisplayDimensions } from "@/lib/media-display-dimensions";
import {
  addonNodes,
  getAddonNode,
  nodeDescriptors,
} from "@/providers/addon-nodes";
import {
  type Connection,
  type Edge,
  type EdgeChange,
  type NodeChange,
  type Viewport,
  type XYPosition,
  addEdge,
  applyEdgeChanges,
  applyNodeChanges,
  useEdgesState,
  useNodesState,
  useReactFlow,
} from "@xyflow/react";
import {
  OPEN_PENCIL_APP_ID,
  OPEN_PENCIL_NODE_TYPE,
  PHOTOCRAFT_APP_ID,
  PHOTOCRAFT_NODE_TYPE,
  type WorkflowCanvasDetail,
  isValidWorkflowConnection,
} from "@zora/shared";
import { useCallback, useMemo, useRef, useState } from "react";
import { openPencilNodeSize } from "../nodes/open-pencil-node";
import { photoCraftNodeSize } from "../nodes/photocraft-node";
import { textNodeSize } from "../nodes/text-node";
import type {
  WorkflowNode,
  WorkflowNodeData,
  WorkflowNodeType,
} from "../types";
import { constrainGenerationDimensions } from "../utils/generation-dimensions";
import {
  removeTextReferenceFromOrder,
  resolveIncomingNodeReferences,
  resolveNodeReferenceImage,
  resolveOrderedNodeReferences,
  resolveOrderedNodeTextReferences,
} from "../utils/reference-order";

import { normalizeWorkflowEdges } from "../utils/sync";

export const groupedImageHandle = "__canvas_image_input__";

export function connectWorkflowImageReference(
  nodes: WorkflowNode[],
  edges: Edge[],
  source: string,
  target: string,
  portId: string,
): Edge[] | undefined {
  const targetType = nodes.find((node) => node.id === target)?.type;
  const otherEdges =
    targetType === "text" ||
    targetType === "image-generator" ||
    targetType === "midjourney-generator"
      ? edges
      : edges.filter(
          (edge) => edge.target !== target || edge.targetHandle !== portId,
        );
  const connection = {
    source,
    target,
    sourceHandle: "image",
    targetHandle: portId,
  };
  if (
    !isValidWorkflowConnection(nodes, otherEdges, connection, nodeDescriptors)
  ) {
    return undefined;
  }
  return addEdge(connection, otherEdges);
}

export function useWorkflowGraph(canvas: WorkflowCanvasDetail, rightInset = 0) {
  const initialNodes = useMemo<WorkflowNode[]>(
    () =>
      canvas.content.nodes.map(({ width, height, ...node }) => ({
        ...node,
        ...(width !== undefined ? { width } : {}),
        ...(height !== undefined ? { height } : {}),
        type: node.type,
        data: node.data as WorkflowNodeData,
      })),
    [canvas.content.nodes],
  );
  const [nodeState, setNodes, applyNodeStateChanges] =
    useNodesState<WorkflowNode>(initialNodes);
  const nodes = useMemo(
    () => nodeState.map(constrainGenerationDimensions),
    [nodeState],
  );
  const [edges, setEdges, applyEdgeStateChanges] = useEdgesState<Edge>(
    normalizeWorkflowEdges(canvas.content.edges as Edge[], initialNodes),
  );
  const [viewport, setViewport] = useState<Viewport>(canvas.content.viewport);
  const [backgroundColor, setBackgroundColor] = useState(
    canvas.content.backgroundColor,
  );
  const [editError, setEditError] = useState<string | null>(null);
  const nodesRef = useRef(nodes);
  const edgesRef = useRef(edges);
  const viewportRef = useRef(viewport);
  const backgroundColorRef = useRef(backgroundColor);
  const {
    screenToFlowPosition,
    getViewport,
    setViewport: moveViewport,
  } = useReactFlow<WorkflowNode, Edge>();
  nodesRef.current = nodes;
  edgesRef.current = edges;
  viewportRef.current = viewport;
  backgroundColorRef.current = backgroundColor;
  const updateNodeData = useCallback(
    (nodeId: string, patch: Partial<WorkflowNodeData>) => {
      const next = nodesRef.current.map((node) =>
        node.id === nodeId &&
        Object.entries(patch).some(([key, value]) => node.data[key] !== value)
          ? constrainGenerationDimensions({
              ...node,
              data: { ...node.data, ...patch },
            })
          : node,
      );
      nodesRef.current = next;
      setNodes(next);
    },
    [setNodes],
  );

  const resolveIncomingImages = (nodeId: string) =>
    resolveIncomingNodeReferences(nodeId, nodesRef.current, edgesRef.current);

  const onEdgesChange = useCallback(
    (changes: EdgeChange[]) => {
      const removed = new Set(
        changes.flatMap((change) =>
          change.type === "remove" ? [change.id] : [],
        ),
      );
      if (removed.size) {
        const targets = new Set(
          edgesRef.current
            .filter(({ id }) => removed.has(id))
            .map(({ target }) => target),
        );
        edgesRef.current = applyEdgeChanges(changes, edgesRef.current);
        for (const { id, data } of nodesRef.current) {
          if (
            !targets.has(id) ||
            !data.referenceTextOrder?.some((key) => removed.has(key.slice(5)))
          )
            continue;
          updateNodeData(id, {
            referenceTextOrder: removeTextReferenceFromOrder(
              data.referenceTextOrder,
              removed,
            ),
          });
        }
      }
      applyEdgeStateChanges(changes);
    },
    [applyEdgeStateChanges, updateNodeData],
  );

  const onNodesChange = useCallback(
    (changes: NodeChange<WorkflowNode>[]) => {
      const removed = new Set(
        changes.flatMap((change) =>
          change.type === "remove" ? [change.id] : [],
        ),
      );
      if (removed.size) {
        onEdgesChange(
          edgesRef.current.flatMap(({ id, source, target }) =>
            removed.has(source) || removed.has(target)
              ? [{ type: "remove", id }]
              : [],
          ),
        );
        nodesRef.current = applyNodeChanges(changes, nodesRef.current);
      }
      applyNodeStateChanges(changes);
    },
    [applyNodeStateChanges, onEdgesChange],
  );

  const reorderNodeTextReferences = useCallback(
    (nodeId: string, from: number, to: number) => {
      const order = resolveOrderedNodeTextReferences(
        nodeId,
        nodesRef.current,
        edgesRef.current,
      ).map(({ key }) => key);
      const key = order[from];
      if (!key || !order[to] || from === to) return;
      order.splice(from, 1);
      order.splice(to, 0, key);
      updateNodeData(nodeId, { referenceTextOrder: order });
    },
    [updateNodeData],
  );

  const removeNodeTextReference = useCallback(
    (nodeId: string, key: string) => {
      const reference = resolveOrderedNodeTextReferences(
        nodeId,
        nodesRef.current,
        edgesRef.current,
      ).find((item) => item.key === key);
      if (reference) onEdgesChange([{ type: "remove", id: reference.edgeId }]);
    },
    [onEdgesChange],
  );

  const reorderNodeReferences = useCallback(
    (nodeId: string, fromKey: string, toKey: string) => {
      const node = nodesRef.current.find(({ id }) => id === nodeId);
      if (!node) return;
      const keys = resolveOrderedNodeReferences(
        node,
        nodesRef.current,
        edgesRef.current,
      ).map(({ key }) => key);
      const from = keys.indexOf(fromKey);
      const to = keys.indexOf(toKey);
      if (from < 0 || to < 0 || from === to) return;
      keys.splice(from, 1);
      keys.splice(to, 0, fromKey);
      updateNodeData(nodeId, { referenceImageOrder: keys });
    },
    [updateNodeData],
  );

  const removeNodeReference = useCallback(
    (nodeId: string, key: string) => {
      const node = nodesRef.current.find(({ id }) => id === nodeId);
      if (!node) return;
      const reference = resolveOrderedNodeReferences(
        node,
        nodesRef.current,
        edgesRef.current,
      ).find((item) => item.key === key);
      if (!reference) return;
      const { edgeId, slot } = reference;
      if (edgeId) {
        edgesRef.current = edgesRef.current.filter(
          (edge) => edge.id !== edgeId,
        );
        setEdges((edges) => edges.filter((edge) => edge.id !== edgeId));
      }
      updateNodeData(nodeId, {
        referenceImageOrder: node.data.referenceImageOrder?.filter(
          (item) => item !== key,
        ),
        ...(slot === "first"
          ? { firstFrameAssetId: undefined, firstFrameUrl: undefined }
          : {}),
        ...(slot === "last"
          ? { lastFrameAssetId: undefined, lastFrameUrl: undefined }
          : {}),
      });
    },
    [setEdges, updateNodeData],
  );

  const availableImages = useMemo(
    () =>
      Array.from(
        new Map(
          nodes
            .flatMap((node) =>
              node.data.outputs
                ? node.data.outputs.map((output, index) => ({
                    assetId: output.assetId,
                    ...(output.mimeType.startsWith("image/") && {
                      imageUrl: assetPreviewUrl(output.assetId, 256),
                    }),
                    label: `生成结果 ${index + 1}`,
                  }))
                : [resolveNodeReferenceImage(node)].filter(
                    (image) => image !== undefined,
                  ),
            )
            .map((image) => [image.assetId, image]),
        ).values(),
      ),
    [nodes],
  );

  const [pendingImageConnection, setPendingImageConnection] =
    useState<Connection | null>(null);
  const imageConnectionTargets = useCallback(
    (connection: Connection | Edge) => {
      const target = nodesRef.current.find(
        (node) => node.id === connection.target,
      );
      const addon = target?.type ? getAddonNode(target.type) : undefined;
      if (!target || addon?.canvasFrame !== "generation") return [];
      const descriptor = addon.descriptor;
      const ports =
        descriptor?.getPorts?.({ type: addon.type, data: target.data }) ??
        descriptor?.ports;
      return (ports ?? [])
        .filter(
          (port) =>
            port.kind === "image" &&
            isValidWorkflowConnection(
              nodesRef.current,
              edgesRef.current,
              { ...connection, targetHandle: port.input },
              nodeDescriptors,
            ),
        )
        .map((port) => port.input);
    },
    [],
  );
  const isValidConnection = useCallback(
    (connection: Connection | Edge) => {
      if (connection.targetHandle === groupedImageHandle) {
        return imageConnectionTargets(connection).length > 0;
      }
      return isValidWorkflowConnection(
        nodesRef.current,
        edgesRef.current,
        connection,
        nodeDescriptors,
      );
    },
    [imageConnectionTargets],
  );
  const selectConnectionTarget = useCallback(
    (targetId: string) => {
      setNodes((current) =>
        current.map((node) => {
          const selected = node.id === targetId;
          return node.selected === selected ? node : { ...node, selected };
        }),
      );
    },
    [setNodes],
  );
  const addConnection = useCallback(
    (connection: Connection) => {
      if (!isValidConnection(connection)) return;
      setEdges((current) =>
        isValidWorkflowConnection(
          nodesRef.current,
          current,
          connection,
          nodeDescriptors,
        )
          ? addEdge(connection, current)
          : current,
      );
      const target = nodesRef.current.find(
        ({ id }) => id === connection.target,
      );
      if (
        target &&
        (target.type === "image-generator" ||
          target.type === "video-generator" ||
          target.type === "midjourney-generator" ||
          target.type === "text" ||
          getAddonNode(target.type)?.canvasFrame === "generation")
      ) {
        selectConnectionTarget(target.id);
      }
    },
    [isValidConnection, selectConnectionTarget, setEdges],
  );
  const onConnect = useCallback(
    (connection: Connection) => {
      setPendingImageConnection(null);
      if (connection.targetHandle !== groupedImageHandle) {
        addConnection(connection);
        return;
      }
      const [first, second] = imageConnectionTargets(connection);
      if (second) {
        selectConnectionTarget(connection.target);
        setPendingImageConnection(connection);
      } else if (first) {
        addConnection({ ...connection, targetHandle: first });
      }
    },
    [addConnection, imageConnectionTargets, selectConnectionTarget],
  );
  const finishImageConnection = useCallback(
    (portId?: string) => {
      if (
        pendingImageConnection &&
        portId &&
        imageConnectionTargets(pendingImageConnection).includes(portId)
      ) {
        addConnection({ ...pendingImageConnection, targetHandle: portId });
      }
      setPendingImageConnection(null);
    },
    [addConnection, imageConnectionTargets, pendingImageConnection],
  );

  const addNode = useCallback(
    (
      type: WorkflowNodeType,
      atPosition?: XYPosition,
      initialData?: Partial<WorkflowNodeData>,
    ) => {
      if (nodesRef.current.length >= 500) {
        setEditError("画布已达到 500 个节点，请先删除部分节点。");
        return null;
      }
      setEditError(null);
      const data: WorkflowNodeData = addonNodes
        .find((n) => n.type === type)
        ?.initialData() ?? {
        label:
          type === OPEN_PENCIL_NODE_TYPE
            ? "OpenPencil"
            : type === PHOTOCRAFT_NODE_TYPE
              ? "未命名图像"
              : type === "midjourney-generator" || type === "midjourney-result"
                ? "Midjourney"
                : type === "image-input"
                  ? "图片素材"
                  : type === "image-generator"
                    ? "图片生成"
                    : type === "video-generator"
                      ? "视频生成"
                      : type === "text"
                        ? "文本"
                        : "图片预览",
        ...(type === "midjourney-generator"
          ? {
              mjParams: {
                version: "v7" as const,
                raw: true,
                aspectRatio: "1:1",
                speedMode: "default" as const,
                imageRefs: [],
                srefItems: [],
                consistencyRefs: [],
              },
              prompt: "",
              outputs: [],
              status: "idle" as const,
            }
          : {}),
        ...(type === OPEN_PENCIL_NODE_TYPE
          ? { appId: OPEN_PENCIL_APP_ID, editorMode: "launcher" as const }
          : {}),
        ...(type === PHOTOCRAFT_NODE_TYPE
          ? { appId: PHOTOCRAFT_APP_ID, editorMode: "document" as const }
          : {}),
        ...(type === "text" ? { text: "", prompt: "" } : {}),
        ...(type === "image-generator" || type === "video-generator"
          ? {
              prompt: "",
              ...(type === "image-generator" ? { aspectRatio: "1:1" } : {}),
              outputs: [],
              status: "idle" as const,
            }
          : {}),
      };
      const size =
        type === OPEN_PENCIL_NODE_TYPE
          ? openPencilNodeSize
          : type === PHOTOCRAFT_NODE_TYPE
            ? photoCraftNodeSize
            : type === "text"
              ? textNodeSize
              : type === "video-generator"
                ? getVideoDisplayDimensions("16:9")
                : getImageDisplayDimensions(
                    (atPosition && data.aspectRatio) || "1:1",
                  );
      let position: XYPosition;
      if (atPosition) {
        position = {
          x: Math.round(atPosition.x - size.width / 2),
          y: Math.round(atPosition.y - size.height / 2),
        };
      } else {
        const x = (window.innerWidth - rightInset) / 2 - 140;
        const y = 160;
        position = screenToFlowPosition({ x, y });
        while (
          nodesRef.current.some(
            (node) =>
              Math.abs(node.position.x - position.x) < 480 &&
              Math.abs(node.position.y - position.y) < 120,
          )
        ) {
          position.x += 480;
        }
      }
      const next: WorkflowNode = {
        id: crypto.randomUUID(),
        type,
        position,
        data: { ...data, ...initialData },
        ...(type === "text" ||
        type === OPEN_PENCIL_NODE_TYPE ||
        type === PHOTOCRAFT_NODE_TYPE
          ? size
          : {}),
      };
      next.selected = true;
      const updated = [
        ...nodesRef.current.map((node) => ({ ...node, selected: false })),
        next,
      ];
      nodesRef.current = updated;
      setNodes(updated);
      if (atPosition) return next.id;

      const view = getViewport();
      if (
        (position.x + size.width) * view.zoom + view.x >
        window.innerWidth - rightInset - 24
      ) {
        const nextView = {
          ...view,
          x:
            (window.innerWidth - rightInset) / 2 -
            (position.x + size.width / 2) * view.zoom,
        };
        viewportRef.current = nextView;
        setViewport(nextView);
        void moveViewport(nextView);
      }
      return next.id;
    },
    [screenToFlowPosition, setNodes, rightInset, getViewport, moveViewport],
  );

  return {
    nodes,
    edges,
    viewport,
    backgroundColor,
    nodesRef,
    edgesRef,
    viewportRef,
    backgroundColorRef,
    setNodes,
    setEdges,
    setViewport,
    setBackgroundColor,
    onNodesChange,
    onEdgesChange,
    updateNodeData,
    resolveIncomingImages,
    reorderNodeReferences,
    reorderNodeTextReferences,
    removeNodeTextReference,
    removeNodeReference,
    availableImages,
    onConnect,
    imageConnection: pendingImageConnection
      ? {
          nodeId: pendingImageConnection.target,
          ports: imageConnectionTargets(pendingImageConnection),
          finish: finishImageConnection,
        }
      : null,
    addNode,
    isValidConnection,
    editError,
    setEditError,
  };
}
export type WorkflowGraph = ReturnType<typeof useWorkflowGraph>;
