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

/** Only background Agent append operations can be merged over dirty local edits. */
export function mergeWorkflowRemote(
  base: WorkflowCanvasContent,
  local: WorkflowCanvasContent,
  remote: WorkflowCanvasContent,
): WorkflowCanvasContent {
  if (workflowContentKey(base) === workflowContentKey(local)) return remote;
  const baseIds = new Set(base.nodes.map((node) => node.id));
  const additions = remote.nodes.filter((node) => !baseIds.has(node.id));
  if (
    !equal(
      remote.nodes.filter((node) => baseIds.has(node.id)),
      base.nodes,
    ) ||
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
      ...local.nodes,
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
