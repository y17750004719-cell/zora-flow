import { assetPreviewUrl } from "@/lib/local-media-url";
import type { Edge } from "@xyflow/react";
import {
  computeLayerCompositionSignature,
  connectedWorkflowTexts,
  isWorkflowTextEdge,
} from "@zora/shared";
import type { ImageReference, WorkflowNode } from "../types";
import { workflowInputMimeType } from "./canvas-images";

type ImageSource = Pick<
  ImageReference,
  "assetId" | "imageUrl" | "label" | "mimeType"
>;

export function resolveNodeReferenceImage(
  node: WorkflowNode,
): ImageSource | undefined {
  if (
    node.type === "image-input" ||
    (node.type === "layer-frame" &&
      computeLayerCompositionSignature(node.data) !== "empty")
  ) {
    const { assetId, fileName, label } = node.data;
    return assetId
      ? {
          assetId,
          imageUrl: assetPreviewUrl(assetId, 256),
          label: fileName ?? label,
          mimeType: workflowInputMimeType(node.data),
        }
      : undefined;
  }
  const output = node.data.outputs?.find(
    (item) => item.id === node.data.currentOutputId,
  );
  return output?.mimeType.startsWith("image/")
    ? {
        assetId: output.assetId,
        imageUrl: assetPreviewUrl(output.assetId, 256),
        label: "生成结果",
        mimeType: output.mimeType,
      }
    : undefined;
}

export function resolveIncomingNodeReferences(
  nodeId: string,
  nodes: readonly WorkflowNode[],
  edges: readonly Edge[],
  resolveImage = resolveNodeReferenceImage,
): ImageReference[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  return edges.flatMap((edge) => {
    if (edge.target !== nodeId || isWorkflowTextEdge(edge, byId)) return [];
    const source = byId.get(edge.source);
    const image = source && resolveImage(source);
    return image
      ? [
          {
            ...image,
            key: `edge:${edge.id}`,
            edgeId: edge.id,
            sourceNodeId: edge.source,
          },
        ]
      : [];
  });
}

export type OrderedTextReference = ReturnType<
  typeof connectedWorkflowTexts
>[number] & { summary: string };

export function resolveOrderedNodeTextReferences(
  nodeId: string,
  nodes: readonly WorkflowNode[],
  edges: readonly Edge[],
): OrderedTextReference[] {
  return connectedWorkflowTexts(nodes, edges, nodeId).map((reference) => ({
    ...reference,
    summary: reference.text.trim().slice(0, 120),
  }));
}

export function removeTextReferenceFromOrder(
  order: string[] | undefined,
  removed: ReadonlySet<string>,
) {
  return order?.filter(
    (key) => !key.startsWith("edge:") || !removed.has(key.slice(5)),
  );
}

export function resolveOrderedNodeReferences(
  node: WorkflowNode,
  nodes: readonly WorkflowNode[],
  edges: readonly Edge[],
): ImageReference[] {
  const connected = resolveIncomingNodeReferences(node.id, nodes, edges);
  const candidates: ImageReference[] = [];
  const { firstFrameAssetId, lastFrameAssetId, referenceImageOrder } =
    node.data;
  const video = node.type === "video-generator";
  if (video && firstFrameAssetId)
    candidates.push({
      key: "slot:first",
      assetId: firstFrameAssetId,
      slot: "first",
      label: "视频首帧素材",
      imageUrl: assetPreviewUrl(firstFrameAssetId, 256),
    });
  candidates.push(...connected);
  if (video && lastFrameAssetId)
    candidates.push({
      key: "slot:last",
      assetId: lastFrameAssetId,
      slot: "last",
      label: "视频尾帧素材",
      imageUrl: assetPreviewUrl(lastFrameAssetId, 256),
    });
  if (!referenceImageOrder?.length) return candidates;
  const byKey = new Map(candidates.map((image) => [image.key, image]));
  const ordered: ImageReference[] = [];
  for (const key of referenceImageOrder) {
    const image = byKey.get(key);
    if (!image) continue;
    ordered.push(image);
    byKey.delete(key);
  }
  return [...ordered, ...byKey.values()];
}

export function orderUploadedVideoFrame(
  node: WorkflowNode,
  nodes: readonly WorkflowNode[],
  edges: readonly Edge[],
  slot: "first" | "last",
) {
  const slotKey = `slot:${slot}`;
  const keys = [
    ...new Set([
      ...(node.data.referenceImageOrder ?? []),
      ...resolveOrderedNodeReferences(node, nodes, edges).map(({ key }) => key),
    ]),
  ].filter((key) => key !== slotKey);
  return slot === "first" ? [slotKey, ...keys] : [...keys, slotKey];
}
