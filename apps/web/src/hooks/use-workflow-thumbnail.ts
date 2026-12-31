import { assetPreviewUrl } from "@/lib/local-media-url";
import { uploadThumbnail } from "@/lib/server-api";
import {
  type WorkflowCanvasContent,
  isLayerFrameCompositeFresh,
} from "@zora/shared";
import { useCallback, useEffect, useRef } from "react";

export function thumbnailAssetId(nodes: WorkflowCanvasContent["nodes"]) {
  for (const node of nodes) {
    if (
      (node.type === "image-input" ||
        (node.type === "layer-frame" &&
          isLayerFrameCompositeFresh(node.data))) &&
      node.data.assetId
    )
      return node.data.assetId;
    if (node.type !== "image-generator") continue;
    const output =
      node.data.outputs?.find(
        (item) => item.id === node.data.currentOutputId,
      ) ?? node.data.outputs?.[0];
    if (output?.mimeType.startsWith("image/")) return output.assetId;
  }
  return (
    nodes.find(
      (node) =>
        (node.type === "open-pencil" || node.type === "photocraft") &&
        node.data.previewAssetId &&
        node.data.previewRevision === node.data.sourceRevision,
    )?.data.previewAssetId ?? undefined
  );
}

export async function workflowThumbnail(accessToken: string, assetId?: string) {
  const response = assetId
    ? await fetch(assetPreviewUrl(assetId, 768), {
        headers: { Authorization: `Bearer ${accessToken}` },
      })
    : await fetch("/workflow-placeholder.png");
  if (!response.ok) throw new Error("Thumbnail image unavailable");
  const image = await createImageBitmap(await response.blob());
  try {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 400;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Thumbnail rendering unavailable");
    context.fillStyle = "#f5f5f5";
    context.fillRect(0, 0, 400, 400);
    const scale = Math.min(400 / image.width, 400 / image.height);
    const width = image.width * scale;
    const height = image.height * scale;
    context.drawImage(
      image,
      (400 - width) / 2,
      (400 - height) / 2,
      width,
      height,
    );
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (blob) =>
          blob ? resolve(blob) : reject(new Error("Thumbnail encoding failed")),
        "image/webp",
      ),
    );
  } finally {
    image.close();
  }
}

export function useWorkflowThumbnail(
  projectId: string,
  accessToken: string,
  nodes: WorkflowCanvasContent["nodes"],
) {
  const assetId = thumbnailAssetId(nodes);
  const uploaded = useRef<string | null>(null);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const generateAndUpload = useCallback(
    (nextAssetId = assetId) => {
      const key = nextAssetId ?? "placeholder";
      const next = queue.current
        .catch(() => undefined)
        .then(async () => {
          if (uploaded.current === key) return;
          try {
            const blob = await workflowThumbnail(accessToken, nextAssetId);
            await uploadThumbnail(accessToken, projectId, blob);
            uploaded.current = key;
          } catch {
            // The project list falls back to its asset or static placeholder if thumbnail rendering fails.
          }
        });
      queue.current = next;
      return next;
    },
    [projectId, accessToken, assetId],
  );
  useEffect(() => {
    const timer = window.setTimeout(
      () => void generateAndUpload(assetId),
      10_000,
    );
    return () => window.clearTimeout(timer);
  }, [assetId, generateAndUpload]);
  useEffect(() => {
    const onPageHide = () => void generateAndUpload(assetId);
    window.addEventListener("pagehide", onPageHide);
    return () => window.removeEventListener("pagehide", onPageHide);
  }, [assetId, generateAndUpload]);
  return generateAndUpload;
}
