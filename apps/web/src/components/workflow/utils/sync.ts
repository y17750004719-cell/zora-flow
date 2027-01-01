import {
  type WorkflowCanvasContent,
  workflowCanvasContentSchema,
} from "@zora/shared";
import type { WorkflowNode } from "../types";
import { constrainGenerationDimensions } from "./generation-dimensions";
export const stableKey = (value: unknown) =>
  JSON.stringify(value, (_key, item) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(
          Object.entries(item).sort(([a], [b]) => a.localeCompare(b)),
        )
      : item,
  );
export const workflowContentKey = ({
  actions,
  ...content
}: WorkflowCanvasContent) => stableKey(content);
const equal = (a: unknown, b: unknown) => stableKey(a) === stableKey(b);

export function normalizeWorkflowEdges<
  T extends { target: string; targetHandle?: string | null | undefined },
>(
  edges: readonly T[],
  nodes: readonly { id: string; type?: string | undefined }[],
): T[] {
  const generators = new Set(
    nodes
      .filter(
        ({ type }) =>
          type === "image-generator" || type === "midjourney-generator",
      )
      .map(({ id }) => id),
  );
  return edges.map((edge) =>
    edge.targetHandle === "text" && generators.has(edge.target)
      ? { ...edge, targetHandle: "image" }
      : edge,
  );
}

type CanvasNode = WorkflowCanvasContent["nodes"][number];

function withOpenPencilPreview(
  node: CanvasNode,
  updated: CanvasNode,
): CanvasNode {
  return {
    ...node,
    width: updated.width,
    height: updated.height,
    data: {
      ...node.data,
      label: updated.data.label,
      editorMode: updated.data.editorMode,
      sourceRevision: updated.data.sourceRevision,
      previewAssetId: updated.data.previewAssetId,
      previewRevision: updated.data.previewRevision,
      aspectRatio: updated.data.aspectRatio,
    },
  };
}

/** Merge agent results and newer design previews over independent local edits. */
export function mergeWorkflowRemote(
  base: WorkflowCanvasContent,
  local: WorkflowCanvasContent,
  remote: WorkflowCanvasContent,
): WorkflowCanvasContent {
  if (workflowContentKey(base) === workflowContentKey(local)) return remote;
  const baseNodes = new Map(base.nodes.map((node) => [node.id, node]));
  const previews = new Map<string, CanvasNode>();
  const existing = remote.nodes.filter((node) => baseNodes.has(node.id));
  const additions = remote.nodes.filter((node) => !baseNodes.has(node.id));
  const unchanged = existing.map((node) => {
    const prior = baseNodes.get(node.id);
    if (
      prior?.type !== "open-pencil" ||
      !prior.data.designDocumentId ||
      prior.data.designDocumentId !== node.data.designDocumentId ||
      (node.data.sourceRevision ?? 0) <= (prior.data.sourceRevision ?? 0) ||
      !equal(withOpenPencilPreview(prior, node), node)
    )
      return node;
    previews.set(node.id, node);
    return prior;
  });
  if (
    !equal(unchanged, base.nodes) ||
    !equal(remote.edges, base.edges) ||
    !equal(remote.viewport, base.viewport) ||
    remote.backgroundColor !== base.backgroundColor ||
    additions.some(
      (node) =>
        node.data.origin !== "agent" ||
        !node.id.startsWith("agent-") ||
        !node.data.outputs?.some(
          (output) => node.id === `agent-${output.jobId}`,
        ),
    )
  ) {
    throw new Error(
      "画布存在其他修改，已保留当前编辑。请先保存副本或核对冲突，勿直接刷新。",
    );
  }
  const localIds = new Set(local.nodes.map((node) => node.id));
  const parsed = workflowCanvasContentSchema.safeParse({
    ...local,
    actions: remote.actions,
    nodes: [
      ...local.nodes.map((node) => {
        const preview = previews.get(node.id);
        const prior = baseNodes.get(node.id);
        if (
          !preview ||
          !prior ||
          node.type !== "open-pencil" ||
          node.data.designDocumentId !== preview.data.designDocumentId ||
          (node.data.sourceRevision ?? 0) > (preview.data.sourceRevision ?? 0)
        )
          return node;
        const updated = withOpenPencilPreview(node, preview);
        if (node.data.label !== prior.data.label)
          updated.data.label = node.data.label;
        const previousSize = Math.max(prior.width ?? 0, prior.height ?? 0);
        const localSize = Math.max(node.width ?? 0, node.height ?? 0);
        if (
          localSize &&
          localSize !== previousSize &&
          preview.width &&
          preview.height
        ) {
          const scale = localSize / Math.max(preview.width, preview.height);
          updated.width = Math.max(1, Math.round(preview.width * scale));
          updated.height = Math.max(1, Math.round(preview.height * scale));
        }
        return updated;
      }),
      ...additions.filter((node) => !localIds.has(node.id)),
    ],
  });
  if (!parsed.success)
    throw new Error(
      "生成结果已保存，但合并后超过画布限制。请先减少节点，再重试同步。",
    );
  return parsed.data;
}

export function reconcileWorkflowNodes(
  nodes: WorkflowCanvasContent["nodes"],
  current: WorkflowNode[],
): WorkflowNode[] {
  const existing = new Map(current.map((node) => [node.id, node]));
  return nodes.map((node) => {
    const previous = existing.get(node.id);
    return constrainGenerationDimensions({
      ...previous,
      ...node,
      data: {
        ...node.data,
        ...(previous?.data.assetId === node.data.assetId &&
        previous?.data.imageUrl
          ? { imageUrl: previous.data.imageUrl }
          : {}),
        ...(previous?.data.firstFrameAssetId === node.data.firstFrameAssetId &&
        previous?.data.firstFrameUrl
          ? { firstFrameUrl: previous.data.firstFrameUrl }
          : {}),
        ...(previous?.data.lastFrameAssetId === node.data.lastFrameAssetId &&
        previous?.data.lastFrameUrl
          ? { lastFrameUrl: previous.data.lastFrameUrl }
          : {}),
        ...(previous?.data.uploading ? { uploading: true } : {}),
        ...(node.data.outputs
          ? {
              outputs: node.data.outputs.map((output) => ({
                ...previous?.data.outputs?.find(
                  (item) =>
                    item.id === output.id && item.assetId === output.assetId,
                ),
                ...output,
              })),
            }
          : {}),
      },
    } as WorkflowNode);
  });
}
