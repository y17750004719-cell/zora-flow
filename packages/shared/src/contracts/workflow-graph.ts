import {
  type LayerFrameItem,
  isLayerFrameCompositeFresh,
} from "../layer-frame.js";
import type { MjResult } from "../midjourney/schema.js";
import { OPEN_PENCIL_NODE_TYPE } from "./open-pencil.js";
import { PHOTOCRAFT_NODE_TYPE } from "./photocraft.js";
import type {
  WorkflowCanvasEdge,
  WorkflowCanvasNode,
} from "./workflow-nodes.js";

export function isWorkflowTextEdge(
  edge: Pick<WorkflowCanvasEdge, "source" | "sourceHandle">,
  nodesById: ReadonlyMap<string, { type?: string | undefined }>,
): boolean {
  return (
    edge.sourceHandle === "text" || nodesById.get(edge.source)?.type === "text"
  );
}

export interface WorkflowTextReferenceInput {
  label?: string;
  text: string;
}

export function workflowMidjourneyOutput(data: {
  outputs?:
    | readonly {
        id: string;
        jobId: string;
        mjResult?: MjResult | undefined;
      }[]
    | undefined;
  currentOutputId?: string | undefined;
  originJobId?: string | undefined;
  mjResult?: MjResult | undefined;
}) {
  const output =
    data.outputs?.find(({ id }) => id === data.currentOutputId) ??
    data.outputs?.at(-1);
  const jobId = output?.jobId ?? data.originJobId;
  const result =
    output?.mjResult ??
    (jobId === data.originJobId ? data.mjResult : undefined);
  return jobId && result ? { jobId, result } : undefined;
}

export function composeWorkflowPrompt(
  upstreamTexts: readonly WorkflowTextReferenceInput[],
  ownPrompt?: string,
): string {
  const parts = upstreamTexts.map(({ text }) => text.trim()).filter(Boolean);
  const own = ownPrompt?.trim();
  if (own) parts.push(own);
  return parts.join("\n\n");
}

export function connectedWorkflowTexts(
  nodes: readonly {
    id: string;
    type?: string | undefined;
    data: Pick<
      WorkflowCanvasNode["data"],
      "label" | "text" | "referenceTextOrder"
    >;
  }[],
  edges: readonly Pick<
    WorkflowCanvasEdge,
    "id" | "source" | "sourceHandle" | "target"
  >[],
  nodeId: string,
) {
  const nodesById = new Map(nodes.map((node) => [node.id, node]));
  const order = nodesById.get(nodeId)?.data.referenceTextOrder ?? [];
  const ranks = new Map(order.map((key, index) => [key, index]));
  return edges
    .filter(
      (edge) => edge.target === nodeId && isWorkflowTextEdge(edge, nodesById),
    )
    .map((edge) => {
      const source = nodesById.get(edge.source);
      return {
        key: `edge:${edge.id}`,
        edgeId: edge.id,
        nodeId: edge.source,
        label: source?.data.label || "文本",
        text: source?.data.text ?? "",
      };
    })
    .sort(
      (a, b) =>
        (ranks.get(a.key) ?? Number.POSITIVE_INFINITY) -
        (ranks.get(b.key) ?? Number.POSITIVE_INFINITY),
    );
}

export function connectedWorkflowImages(
  nodes: readonly {
    id: string;
    type?: string;
    data: {
      assetId?: string | undefined;
      canvasWidth?: number | undefined;
      canvasHeight?: number | undefined;
      layers?: readonly LayerFrameItem[] | undefined;
      compositeSignature?: string | undefined;
      currentOutputId?: string | undefined;
      outputs?:
        | readonly { id: string; assetId: string; mimeType: string }[]
        | undefined;
    };
  }[],
  edges: readonly {
    source: string;
    sourceHandle?: string | null | undefined;
    target: string;
    targetHandle?: string | null | undefined;
  }[],
  nodeId: string,
  allowMissing = false,
): Record<string, string> {
  const bound: Record<string, string> = {};
  const nodesById = new Map(nodes.map((node) => [node.id, node]));
  for (const edge of edges.filter((e) => e.target === nodeId)) {
    if (isWorkflowTextEdge(edge, nodesById)) continue;
    const source = nodesById.get(edge.source);
    const output = source?.data.outputs?.find(
      (o) => o.id === source.data.currentOutputId,
    );
    const asset =
      source?.type === "image-input"
        ? source.data.assetId
        : source?.type === "layer-frame"
          ? isLayerFrameCompositeFresh(source.data)
            ? source.data.assetId
            : undefined
          : output?.mimeType.startsWith("image/")
            ? output.assetId
            : undefined;
    if (!edge.targetHandle || !asset) {
      if (allowMissing) continue;
      throw new Error("上游节点需要选择一张图片。");
    }
    bound[edge.targetHandle] = asset;
  }
  return bound;
}

export function isValidWorkflowConnection(
  nodes: readonly {
    id: string;
    type: string;
    data?: Record<string, unknown> & {
      outputs?: readonly { id: string; mimeType: string }[] | undefined;
      currentOutputId?: string | undefined;
    };
  }[],
  edges: readonly {
    source: string;
    sourceHandle?: string | null | undefined;
    target: string;
    targetHandle?: string | null | undefined;
  }[],
  connection: {
    source: string;
    target: string;
    targetHandle?: string | null | undefined;
    sourceHandle?: string | null | undefined;
  },
  descriptors: readonly WorkflowConnectionDescriptor[] = [],
): boolean {
  const nodesById = new Map(nodes.map((node) => [node.id, node]));
  const source = nodesById.get(connection.source);
  const target = nodesById.get(connection.target);
  if (!source || !target || source.id === target.id) return false;
  const incoming = edges.filter((edge) => edge.target === target.id);
  if (source.type === "video-generator" || target.type === "image-input") {
    return (
      source.type === "video-generator" &&
      target.type === "image-input" &&
      connection.sourceHandle === "frame" &&
      connection.targetHandle === "lineage" &&
      incoming.length === 0 &&
      !wouldCreateCycle(edges, source.id, target.id)
    );
  }
  if (
    source.type === OPEN_PENCIL_NODE_TYPE ||
    target.type === OPEN_PENCIL_NODE_TYPE ||
    source.type === PHOTOCRAFT_NODE_TYPE ||
    target.type === PHOTOCRAFT_NODE_TYPE ||
    source.type === "image-preview" ||
    target.type === "layer-frame"
  )
    return false;
  if (
    target.type === "midjourney-result" &&
    (connection.targetHandle !== "lineage" ||
      ![
        "image-generator",
        "midjourney-generator",
        "midjourney-result",
      ].includes(source.type) ||
      incoming.length > 0)
  )
    return false;
  if (
    target.type === "midjourney-generator" &&
    source.type !== "text" &&
    incoming.filter((edge) => nodesById.get(edge.source)?.type !== "text")
      .length >= 5
  )
    return false;
  const isText = source.type === "text";
  const targetDescriptor = descriptors.find(
    (descriptor) => descriptor.type === target.type,
  );
  const targetPorts =
    targetDescriptor?.getPorts?.(target) ?? targetDescriptor?.ports;
  const targetPort = targetPorts?.find(
    (port) => port.input === connection.targetHandle,
  );
  const isTextTarget = target.type === "text";
  const targetHasPorts = Boolean(
    targetDescriptor?.getPorts ||
      targetDescriptor?.ports ||
      targetDescriptor?.dynamicInputs ||
      (!targetDescriptor &&
        connection.targetHandle &&
        connection.targetHandle !== "image" &&
        !isTextTarget),
  );
  const targetHasFixedInputs =
    target.type === "image-preview" ||
    target.type === "image-generator" ||
    target.type === "video-generator";
  const acceptsTargetHandle =
    target.type === "midjourney-result"
      ? connection.targetHandle === "lineage"
      : target.type === "image-generator" ||
          target.type === "midjourney-generator"
        ? isText
          ? connection.targetHandle === "text" ||
            connection.targetHandle === "image"
          : connection.targetHandle === "image"
        : isTextTarget
          ? connection.targetHandle === "input"
          : targetHasFixedInputs
            ? connection.targetHandle === "image"
            : targetPort
              ? targetPort.kind === "any" ||
                targetPort.kind === (isText ? "text" : "image")
              : targetDescriptor
                ? !isText &&
                  !targetDescriptor.getPorts &&
                  (targetDescriptor.dynamicInputs ||
                    connection.targetHandle === "image")
                : true;
  const inputLimit = isText
    ? 10
    : (targetDescriptor?.maxInputs ??
      (isTextTarget
        ? 8
        : target.type === "image-preview"
          ? 1
          : target.type === "video-generator"
            ? 2
            : target.type === "image-generator"
              ? 14
              : 128));
  if (
    (isText
      ? connection.sourceHandle !== "text"
      : connection.sourceHandle && connection.sourceHandle !== "image") ||
    (isTextTarget && !acceptsTargetHandle) ||
    (isText && (target.type === "image-preview" || !connection.targetHandle)) ||
    (connection.targetHandle == null && targetHasPorts) ||
    (connection.targetHandle && !acceptsTargetHandle) ||
    incoming.some((edge) => {
      return connection.targetHandle && targetHasPorts
        ? target.type === "midjourney-generator" ||
          target.type === "image-generator"
          ? edge.source === source.id
          : edge.targetHandle === connection.targetHandle
        : edge.source === source.id;
    }) ||
    incoming.filter((edge) => isWorkflowTextEdge(edge, nodesById) === isText)
      .length >= inputLimit ||
    (() => {
      const descriptor = descriptors.find((item) => item.type === source.type);
      const output = source.data?.outputs?.find(
        (item) => item.id === source.data?.currentOutputId,
      );
      return (
        descriptor?.produces === "none" ||
        descriptor?.produces === "video" ||
        (descriptor?.produces === "both" &&
          Boolean(output) &&
          !output?.mimeType.startsWith("image/"))
      );
    })()
  )
    return false;
  return !wouldCreateCycle(edges, source.id, target.id);
}

function wouldCreateCycle(
  edges: readonly { source: string; target: string }[],
  sourceId: string,
  targetId: string,
): boolean {
  const pending = [targetId];
  const visited = new Set<string>();
  while (pending.length) {
    const id = pending.pop() as string;
    if (id === sourceId) return true;
    if (visited.has(id)) continue;
    visited.add(id);
    pending.push(
      ...edges.filter((edge) => edge.source === id).map((edge) => edge.target),
    );
  }
  return false;
}

export type WorkflowConnectionDescriptor = {
  type: string;
  produces?: "image" | "video" | "both" | "none";
  dynamicInputs?: boolean;
  ports?: readonly {
    input: string;
    kind: "image" | "text" | "any";
    required: boolean;
  }[];
  getPorts?: (node: {
    type: string;
    data?: Record<string, unknown>;
  }) => readonly {
    input: string;
    kind: "image" | "text" | "any";
    required: boolean;
  }[];
  maxInputs?: number;
};
