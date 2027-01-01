import { sanitizeErrorMessage } from "@/lib/error-message";
import { getImageDisplayDimensions } from "@/lib/media-display-dimensions";
import { uploadFile } from "@/lib/server-api";
import { useReactFlow } from "@xyflow/react";
import { isWorkflowTextEdge } from "@zora/shared";
import { useCallback } from "react";
import type {
  WorkflowCanvasContextValue,
  WorkflowCanvasProps,
  WorkflowNode,
} from "../types";
import { constrainGenerationDimensions } from "../utils/generation-dimensions";
import { orderUploadedVideoFrame } from "../utils/reference-order";
import {
  type WorkflowGraph,
  connectWorkflowImageReference,
} from "./use-workflow-graph";

export const MAX_WORKFLOW_IMAGE_FILE_SIZE = 10 * 1024 * 1024;

function normalizeImageMimeType(value: string | null | undefined) {
  const mime = value?.split(";", 1)[0]?.trim().toLowerCase();
  return mime && /^image\/[a-z0-9.+-]+$/.test(mime) ? mime : undefined;
}

// Moving downward preserves the preferred horizontal placement in the visible canvas.
function moveBelowOverlappingNodes(
  position: WorkflowNode["position"],
  size: { width: number; height: number },
  nodes: WorkflowNode[],
  gap = 0,
) {
  for (const node of [...nodes].sort((a, b) => a.position.y - b.position.y)) {
    const fallback = getImageDisplayDimensions(node.data.aspectRatio ?? "1:1");
    const width = node.measured?.width ?? node.width ?? fallback.width;
    const height = node.measured?.height ?? node.height ?? fallback.height;
    if (
      node.position.x < position.x + size.width + gap &&
      node.position.x + width + gap > position.x &&
      node.position.y < position.y + size.height + gap &&
      node.position.y + height + gap > position.y
    ) {
      position.y = node.position.y + height + 32;
    }
  }
}

export function useWorkflowUpload(
  {
    accessToken,
    canvas,
    imageModels,
    videoModels,
  }: Pick<
    WorkflowCanvasProps,
    "canvas" | "accessToken" | "imageModels" | "videoModels"
  >,
  graph: WorkflowGraph,
  commit: () => void,
  rightInset = 0,
) {
  const { screenToFlowPosition } = useReactFlow();
  const { nodesRef, edgesRef, updateNodeData, setNodes, setEdges } = graph;
  const uploadImage = useCallback<WorkflowCanvasContextValue["uploadImage"]>(
    async (nodeId, file, slot) => {
      const node = nodesRef.current.find((item) => item.id === nodeId);
      if (
        !node ||
        node.data.uploading ||
        node.data.status === "queued" ||
        node.data.status === "running"
      )
        return;
      if (!file.type.startsWith("image/")) {
        updateNodeData(nodeId, { error: "请选择图片文件。" });
        return;
      }
      if (file.size > MAX_WORKFLOW_IMAGE_FILE_SIZE) {
        updateNodeData(nodeId, { error: "图片不能超过 10 MB。" });
        return;
      }
      const incomingImageCount = () => {
        const nodesById = new Map(
          nodesRef.current.map((item) => [item.id, item]),
        );
        return edgesRef.current.filter(
          (edge) =>
            edge.target === nodeId && !isWorkflowTextEdge(edge, nodesById),
        ).length;
      };
      const hasImageCapacity = (target: WorkflowNode, imageEdges: number) => {
        const { data, type } = target;
        let incoming = imageEdges;
        let limit: number;
        if (type === "text") limit = 8;
        else if (type === "image-generator") {
          limit =
            imageModels.find(
              ({ id }) => id === (data.model ?? imageModels[0]?.id),
            )?.imageCapabilities?.maxInputImages ?? 14;
        } else if (type === "video-generator" && typeof slot === "string") {
          limit =
            videoModels?.find(
              ({ id }) => id === (data.model ?? videoModels[0]?.id),
            )?.limits?.maxInputImages ?? 2;
          incoming += Number(
            slot !== "first" && Boolean(data.firstFrameAssetId),
          );
          incoming += Number(slot !== "last" && Boolean(data.lastFrameAssetId));
        } else return true;
        if (incoming < limit) return true;
        updateNodeData(nodeId, { error: `最多可以连接 ${limit} 张参考图片。` });
        return false;
      };
      if (!hasImageCapacity(node, incomingImageCount())) return;
      updateNodeData(nodeId, {
        uploading: true,
        error: undefined,
      });
      try {
        const uploaded = await uploadFile(
          accessToken,
          file,
          canvas.projectId,
          canvas.id,
        );
        const currentNode = nodesRef.current.find((item) => item.id === nodeId);
        if (currentNode?.type !== node.type) return;
        const incoming = incomingImageCount();
        if (!hasImageCapacity(currentNode, incoming)) return;
        const mimeType =
          normalizeImageMimeType(uploaded.asset.mimeType) ??
          normalizeImageMimeType(file.type);
        if (typeof slot === "string") {
          updateNodeData(nodeId, {
            referenceImageOrder: orderUploadedVideoFrame(
              currentNode,
              nodesRef.current,
              edgesRef.current,
              slot,
            ),
            ...(slot === "first"
              ? {
                  firstFrameAssetId: uploaded.asset.id,
                  firstFrameUrl: undefined,
                }
              : {
                  lastFrameAssetId: uploaded.asset.id,
                  lastFrameUrl: undefined,
                }),
          });
        } else if (
          slot ||
          node.type === "image-generator" ||
          node.type === "text"
        ) {
          if (nodesRef.current.length >= 500) {
            updateNodeData(nodeId, { error: "画布最多容纳 500 个节点。" });
            return;
          }
          const input = constrainGenerationDimensions({
            id: crypto.randomUUID(),
            type: "image-input",
            position: {
              x: currentNode.position.x - 340,
              y: currentNode.position.y + 120 * incoming,
            },
            data: {
              label: "图片素材",
              assetId: uploaded.asset.id,
              fileName: file.name,
              ...(mimeType ? { mimeType } : {}),
            },
          });
          const nextNodes = [...nodesRef.current, input];
          const nextEdges = connectWorkflowImageReference(
            nextNodes,
            edgesRef.current,
            input.id,
            nodeId,
            slot?.portId ?? (node.type === "text" ? "input" : "image"),
          );
          if (!nextEdges) {
            updateNodeData(nodeId, { error: "图片输入位已更改，请重新选择。" });
            return;
          }
          commit();
          nodesRef.current = nextNodes;
          edgesRef.current = nextEdges;
          setNodes(nextNodes);
          setEdges(nextEdges);
          commit();
        } else {
          updateNodeData(nodeId, {
            assetId: uploaded.asset.id,
            imageUrl: undefined,
            aspectRatio: undefined,
            fileName: file.name,
            mimeType,
            status: "idle",
            error: undefined,
          });
        }
      } catch (error) {
        updateNodeData(nodeId, {
          ...(node.type === "image-input" ? { status: "failed" as const } : {}),
          error: sanitizeErrorMessage(error, "图片上传失败，请重试。"),
        });
      } finally {
        updateNodeData(nodeId, { uploading: false });
      }
    },
    [
      nodesRef,
      edgesRef,
      accessToken,
      canvas.id,
      canvas.projectId,
      updateNodeData,
      setNodes,
      setEdges,
      imageModels,
      videoModels,
      commit,
    ],
  );

  const uploadAsset = useCallback(
    async (file: File, signal?: AbortSignal) =>
      (await uploadFile(accessToken, file, canvas.projectId, canvas.id, signal))
        .asset.id,
    [accessToken, canvas.projectId, canvas.id],
  );
  const appendImage = useCallback(
    (
      sourceId: string,
      data: WorkflowNode["data"],
      type = "image-input",
      gap = 0,
    ) => {
      const source = nodesRef.current.find((node) => node.id === sourceId);
      if (!source) throw new Error("原图节点已不存在。");
      if (nodesRef.current.length >= 500)
        throw new Error("画布最多容纳 500 个节点。");
      const position = {
        x:
          source.position.x +
          (source.measured?.width ?? source.width ?? 320) +
          32,
        y: source.position.y,
      };
      const size = getImageDisplayDimensions(data.aspectRatio ?? "1:1");
      const id = crypto.randomUUID();
      const node = constrainGenerationDimensions({
        id,
        type,
        position,
        data,
        ...(type === "layer-frame" ? size : {}),
      });
      moveBelowOverlappingNodes(
        position,
        {
          width: node.width ?? size.width,
          height: node.height ?? size.height,
        },
        nodesRef.current,
        gap,
      );
      const next = [...nodesRef.current, node];
      nodesRef.current = next;
      setNodes(next);
      return id;
    },
    [nodesRef, setNodes],
  );

  const insertPersistedImageNode = useCallback(
    (image: {
      assetId: string;
      mimeType: string;
      width: number;
      height: number;
      label: string;
      fileName: string;
    }) => {
      if (nodesRef.current.length >= 500)
        throw new Error("画布最多容纳 500 个节点。");
      const aspectRatio = `${String(image.width)}:${image.height}`;
      const size = getImageDisplayDimensions(aspectRatio);
      const position = screenToFlowPosition({
        x: Math.max(24, (window.innerWidth - rightInset - size.width) / 2),
        y: 160,
      });
      moveBelowOverlappingNodes(position, size, nodesRef.current, 32);
      const node: WorkflowNode = {
        id: crypto.randomUUID(),
        type: "image-input",
        position,
        selected: true,
        ...size,
        data: {
          assetId: image.assetId,
          mimeType: image.mimeType,
          label: image.label,
          fileName: image.fileName,
          aspectRatio,
          status: "idle",
        },
      };
      commit();
      const next = [
        ...nodesRef.current.map((item) => ({ ...item, selected: false })),
        node,
      ];
      nodesRef.current = next;
      setNodes(next);
      commit();
      return node;
    },
    [nodesRef, setNodes, commit, screenToFlowPosition, rightInset],
  );

  return { uploadImage, uploadAsset, appendImage, insertPersistedImageNode };
}
