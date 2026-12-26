"use client";
import type { AddWebImageToCanvas } from "@/components/chat/chat-canvas-actions-context";
import { webImageCanvasKey } from "@/components/chat/chat-canvas-actions-context";
import { sanitizeErrorMessage } from "@/lib/error-message";
import { imageDownloadFilename } from "@/lib/image-download-filename";
import { persistWebImage } from "@/lib/server-api";
import { useCallback, useEffect, useRef, useState } from "react";
import type { WorkflowNode } from "../types";
export function useWebImageCanvasImport({
  accessToken,
  canvas,
  nodesRef,
  nodes,
  insertPersistedImageNode,
  focusNode,
  persistNow,
  toast,
}: {
  accessToken: string;
  canvas: { id: string; projectId: string };
  nodesRef: React.MutableRefObject<WorkflowNode[]>;
  nodes: WorkflowNode[];
  insertPersistedImageNode: (input: {
    assetId: string;
    mimeType: string;
    width: number;
    height: number;
    label: string;
    fileName: string;
  }) => WorkflowNode;
  focusNode: (node: WorkflowNode) => void;
  persistNow: () => Promise<unknown>;
  toast?:
    | ((message: string, variant?: "info" | "success" | "error") => void)
    | undefined;
}) {
  const webImageRequests = useRef(new Map<string, Promise<void>>());
  const webImageNodes = useRef(new Map<string, string>());
  const unsavedWebImageNodeIds = useRef(new Set<string>());
  const [addedWebImages, setAddedWebImages] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  useEffect(() => {
    const tracked = webImageNodes.current;
    const present = new Set(nodes.map((node) => node.id));
    const next = new Set<string>();
    for (const [key, id] of tracked) {
      if (present.has(id)) next.add(key);
    }
    setAddedWebImages((previous) =>
      previous.size === next.size && [...previous].every((key) => next.has(key))
        ? previous
        : next,
    );
  }, [nodes]);
  const handleAddWebImageToCanvas = useCallback<AddWebImageToCanvas>(
    (image) => {
      const key = webImageCanvasKey(image);
      const existing = webImageRequests.current.get(key);
      if (existing) return existing;
      const request = (async () => {
        try {
          const existingId = webImageNodes.current.get(key);
          let node = nodesRef.current.find((item) => item.id === existingId);
          let usedFallback = false;
          if (!node) {
            if (nodesRef.current.length >= 500)
              throw new Error("画布最多容纳 500 个节点。");
            const saved = await persistWebImage(accessToken, {
              proxyToken: image.proxyToken,
              projectId: canvas.projectId,
              canvasId: canvas.id,
              title: image.title,
            });
            usedFallback = saved.fallback === "thumbnail";
            node = insertPersistedImageNode({
              assetId: saved.asset.id,
              mimeType: saved.mimeType,
              width: saved.width,
              height: saved.height,
              label: image.title || "参考图",
              fileName: imageDownloadFilename(
                image.title || "参考图",
                saved.mimeType,
              ),
            });
            // Retain the inserted node on a save failure so retrying cannot insert a duplicate.
            webImageNodes.current.set(key, node.id);
            unsavedWebImageNodeIds.current.add(node.id);
          }
          focusNode(node);
          if (!unsavedWebImageNodeIds.current.has(node.id)) {
            toast?.("已在画布中，已为你定位", "info");
            return;
          }
          await persistNow();
          unsavedWebImageNodeIds.current.delete(node.id);
          toast?.(
            usedFallback ? "原图源站受限，已将预览图加入画布" : "已加入画布",
            usedFallback ? "info" : "success",
          );
        } catch (error) {
          const message = sanitizeErrorMessage(error, "加入画布失败，请重试。");
          console.warn("Adding web reference image to canvas failed", {
            canvasId: canvas.id,
            error: message,
          });
          toast?.(message, "error");
          throw error;
        }
      })();
      webImageRequests.current.set(key, request);
      void request
        .finally(() => webImageRequests.current.delete(key))
        .catch(() => undefined);
      return request;
    },
    [
      accessToken,
      canvas.projectId,
      canvas.id,
      nodesRef,
      insertPersistedImageNode,
      focusNode,
      persistNow,
      toast,
    ],
  );
  return { addedWebImages, handleAddWebImageToCanvas };
}
