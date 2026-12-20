import type {
  CompareImage,
  ImageComparePair,
} from "@/components/chat/image-compare-lightbox";
import { localMediaUrl } from "@/lib/local-media-url";
import { getAddonNode } from "@/providers/addon-nodes";
import type { Edge } from "@xyflow/react";
import { computeLayerCompositionSignature } from "@zora/shared";
import type { WorkflowNode } from "../types";
import { resolveIncomingNodeReferences } from "./reference-order";

function isImageGenerator(node: WorkflowNode) {
  if (
    ["image-generator", "midjourney-generator", "midjourney-result"].includes(
      node.type,
    )
  )
    return true;
  const addon = getAddonNode(node.type);
  return (
    addon?.canvasFrame === "generation" &&
    (addon.descriptor?.produces === "image" ||
      addon.descriptor?.produces === "both")
  );
}

function compareImage(
  assetId: string,
  label: string,
  mimeType?: string,
): CompareImage {
  return { assetId, src: localMediaUrl("", assetId), label, mimeType };
}

export function resolveNodeComparableImage(
  node: WorkflowNode,
  nodes: readonly WorkflowNode[],
  edges: readonly Edge[],
): CompareImage | null {
  const seen = new Set<string>();
  function resolve(candidate: WorkflowNode): CompareImage | null {
    const { type, data } = candidate;
    if (data.uploading || data.status === "queued" || data.status === "running")
      return null;
    if (type === "image-input")
      return data.assetId &&
        (!data.mimeType || data.mimeType.startsWith("image/"))
        ? compareImage(
            data.assetId,
            data.fileName || data.label || "图片",
            data.mimeType,
          )
        : null;
    if (type === "layer-frame")
      return data.status === "succeeded" &&
        data.assetId &&
        computeLayerCompositionSignature(data) !== "empty"
        ? compareImage(data.assetId, data.label || "图层画板", data.mimeType)
        : null;
    if (type === "image-preview") {
      if (seen.has(candidate.id)) return null;
      seen.add(candidate.id);
      const incoming = edges.filter(({ target }) => target === candidate.id);
      if (incoming.length !== 1) return null;
      const [image] = resolveIncomingNodeReferences(
        candidate.id,
        nodes,
        incoming,
        (source) => resolve(source) ?? undefined,
      );
      return image
        ? compareImage(image.assetId, image.label, image.mimeType)
        : null;
    }
    if (!isImageGenerator(candidate)) return null;
    const output = data.outputs?.find(({ id }) => id === data.currentOutputId);
    return output?.assetId && output.mimeType.startsWith("image/")
      ? compareImage(output.assetId, data.label || "生成结果", output.mimeType)
      : null;
  }
  return resolve(node);
}

export function resolveNodeCompareSource(
  node: WorkflowNode,
  nodes: readonly WorkflowNode[],
  edges: readonly Edge[],
): ImageComparePair | null {
  const after = resolveNodeComparableImage(node, nodes, edges);
  if (!after) return null;
  const action = node.data.imageAction;
  if (action?.imageAssetId) {
    if (action.imageAssetId === after.assetId) return null;
    const sourceNode = nodes.find(({ id }) => id === action.sourceNodeId);
    const source =
      sourceNode && resolveNodeComparableImage(sourceNode, nodes, edges);
    const label =
      (source?.assetId === action.imageAssetId ? source.label : undefined) ||
      sourceNode?.data.fileName ||
      sourceNode?.data.label ||
      "原图";
    return {
      before: compareImage(
        action.imageAssetId,
        label,
        source?.assetId === action.imageAssetId ? source.mimeType : undefined,
      ),
      after,
    };
  }
  if (!isImageGenerator(node)) return null;
  const references = resolveIncomingNodeReferences(
    node.id,
    nodes,
    edges,
    (source) => resolveNodeComparableImage(source, nodes, edges) ?? undefined,
  );
  const originals = new Map(
    references
      .filter(({ assetId }) => assetId !== after.assetId)
      .map((image) => [image.assetId, image]),
  );
  const [original] = originals.values();
  return originals.size === 1 && original
    ? {
        before: compareImage(
          original.assetId,
          original.label,
          original.mimeType,
        ),
        after,
      }
    : null;
}

export function resolveDualSelectionCompare(
  nodes: readonly WorkflowNode[],
  edges: readonly Edge[],
): ImageComparePair | null {
  const selected = nodes.filter(({ selected }) => selected);
  const [a, b] = selected;
  if (
    selected.length !== 2 ||
    !a ||
    !b ||
    a.dragging ||
    b.dragging ||
    a.resizing ||
    b.resizing
  )
    return null;
  const first = resolveNodeComparableImage(a, nodes, edges);
  const second = resolveNodeComparableImage(b, nodes, edges);
  if (!first || !second || first.assetId === second.assetId) return null;

  const actionFromA = b.data.imageAction?.sourceNodeId === a.id;
  const actionFromB = a.data.imageAction?.sourceNodeId === b.id;
  const edgeFromA = edges.some(
    ({ source, target }) => source === a.id && target === b.id,
  );
  const edgeFromB = edges.some(
    ({ source, target }) => source === b.id && target === a.id,
  );
  const dx = a.position.x - b.position.x;
  const dy = a.position.y - b.position.y;
  const aFirst =
    actionFromA !== actionFromB
      ? actionFromA
      : edgeFromA !== edgeFromB
        ? edgeFromA
        : (Math.abs(dx) > 24 ? dx : dy || dx) < 0 ||
          (dx === 0 && dy === 0 && a.id < b.id);
  return aFirst
    ? { before: first, after: second }
    : { before: second, after: first };
}
