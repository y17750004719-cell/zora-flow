import { z } from "zod";
import { agentAvatarConfigSchema } from "./agent-avatar.js";
import { agentEngineIdSchema } from "./agent-runners.js";
import {
  compactionDetailsSchema,
  contextStatusSchema,
  modelContextSchema,
} from "./context.js";
import {
  expandPaddingSchema,
  imageEraseBindingSchema,
  upscaleResolutionSchema,
} from "./image-erase.js";
import {
  imageExactSizeFields,
  imageOutputFields,
  imageOutputFormatField,
  imageThinkingLevelField,
} from "./image-option-fields.js";
import {
  type LayerFrameItem,
  isLayerFrameCompositeFresh,
  layerCompositeRequestSchema,
  layerDecompositionOptionsSchema,
} from "./layer-frame.js";
import { mjParamsSchema, mjResultSchema } from "./midjourney/schema.js";

import { toolArtifactSchema } from "./artifacts.js";
import { brandKitAssetTypeSchema } from "./brand-kit-contracts.js";
import {
  chatModelThinkingCapabilitySchema,
  thinkingEffortSchema,
} from "./providers/thinking.js";

import {
  imageGenerationPreferenceSchema,
  videoGenerationPreferenceSchema,
} from "./media-preferences.js";

export const identifierSchema = z.string().min(1);
export const timestampSchema = z.string().datetime({ offset: true });

export const sessionIdSchema = identifierSchema;
export const conversationIdSchema = identifierSchema;
export const runIdSchema = identifierSchema;
export const messageIdSchema = identifierSchema;
export const toolCallIdSchema = identifierSchema;
export const userIdSchema = identifierSchema;
export const workspaceIdSchema = identifierSchema;
export const projectIdSchema = identifierSchema;
export const canvasIdSchema = identifierSchema;

export const workspaceTypeSchema = z.enum(["personal", "team"]);
export const workspaceRoleSchema = z.enum(["owner", "admin", "member"]);

export const runStatusSchema = z.enum([
  "accepted",
  "running",
  "completed",
  "failed",
]);

export const imageAttachmentSchema = z.object({
  assetId: z.string().min(1),
  url: z.string().url(),
  mimeType: z.string().min(1),
  name: z.string().min(1).optional(),
});

export const imageModelMentionSchema = z.object({
  mentionType: z.literal("image-model"),
  id: z.string().min(1),
  label: z.string().min(1),
});

export const brandKitAssetMentionSchema = z.object({
  mentionType: z.literal("brand-kit-asset"),
  id: z.string().min(1),
  label: z.string().min(1),
  assetType: brandKitAssetTypeSchema,
  textContent: z.string().nullable().optional(),
  fileUrl: z.string().url().nullable().optional(),
});

export const skillMentionSchema = z.object({
  mentionType: z.literal("skill"),
  id: z.string().min(1),
  label: z.string().min(1),
  slug: z.string().min(1),
});

export const messageMentionSchema = z.discriminatedUnion("mentionType", [
  imageModelMentionSchema,
  brandKitAssetMentionSchema,
  skillMentionSchema,
]);

export const canvasVisibleBoundsSchema = z
  .object({
    x: z.number().finite(),
    y: z.number().finite(),
    width: z.number().finite().positive(),
    height: z.number().finite().positive(),
  })
  .strict();
export type CanvasVisibleBounds = z.infer<typeof canvasVisibleBoundsSchema>;

export const runCreateRequestSchema = z.object({
  agentEngine: agentEngineIdSchema.optional(),
  agentAccountId: z.string().min(1).optional(),
  sessionId: sessionIdSchema,
  conversationId: conversationIdSchema,
  prompt: z.string(),
  canvasId: canvasIdSchema.optional(),
  canvasVisibleBounds: canvasVisibleBoundsSchema.optional(),
  attachments: z.array(imageAttachmentSchema).optional(),
  imageGenerationPreference: imageGenerationPreferenceSchema.optional(),
  videoGenerationPreference: videoGenerationPreferenceSchema.optional(),
  mentions: z.array(messageMentionSchema).optional(),
  accessToken: z.string().optional(),
  model: z.string().optional(),
  thinkingEffort: thinkingEffortSchema.optional(),
});

export const runCreateResponseSchema = z.object({
  runId: runIdSchema,
  sessionId: sessionIdSchema,
  conversationId: conversationIdSchema,
  status: z.literal("accepted"),
});

export const viewerProfileSchema = z.object({
  id: userIdSchema,
  email: z.string().email(),
  displayName: z.string().min(1),
  avatarUrl: z.string().url().nullable().optional(),
});

export const workspaceSummarySchema = z.object({
  id: workspaceIdSchema,
  name: z.string().min(1),
  type: workspaceTypeSchema,
  ownerUserId: userIdSchema,
});

export const workspaceMembershipSchema = z.object({
  workspaceId: workspaceIdSchema,
  userId: userIdSchema,
  role: workspaceRoleSchema,
});

export const canvasTypeSchema = z.literal("workflow");

export const canvasSummarySchema = z.object({
  id: canvasIdSchema,
  name: z.string().min(1),
  isPrimary: z.boolean(),
  canvasType: canvasTypeSchema.default("workflow"),
});

export const projectSummarySchema = z.object({
  id: projectIdSchema,
  name: z.string().min(1),
  slug: z.string().min(1),
  description: z.string().nullable(),
  thumbnailUrl: z.string().nullable().optional(),
  workspace: workspaceSummarySchema,
  primaryCanvas: canvasSummarySchema,
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});

const workflowImageSettings = z.object({
  aspectRatio: z.string().optional(),
  ...imageExactSizeFields,
  quality: z.string().optional(),
  thinkingLevel: imageThinkingLevelField,
  resolution: z.string().optional(),
  outputFormat: imageOutputFormatField,
  ...imageOutputFields,
});

export const workflowCanvasNodeSchema = z.object({
  id: identifierSchema,
  width: z.number().finite().positive().optional(),
  height: z.number().finite().positive().optional(),
  type: identifierSchema.max(64),
  position: z.object({ x: z.number().finite(), y: z.number().finite() }),
  data: z
    .object({
      label: z.string().default("图片"),
      origin: z.literal("agent").optional(),
      assetId: identifierSchema.optional(),
      canvasWidth: layerCompositeRequestSchema.shape.canvasWidth.optional(),
      canvasHeight: layerCompositeRequestSchema.shape.canvasHeight.optional(),
      layers: layerCompositeRequestSchema.shape.layers.optional(),
      compositeSignature: z.string().optional(),
      fileName: z.string().optional(),
      mimeType: z.string().min(1).max(128).optional(),
      mjParams: mjParamsSchema.optional(),
      mjResult: mjResultSchema.optional(),
      mjAction: z
        .object({
          sourceNodeId: identifierSchema,
          sourceJobId: identifierSchema.optional(),
          customId: z.string(),
          remixPrompt: z.string().optional(),
        })
        .passthrough()
        .optional(),
      mjRunKey: z.string().max(200).optional(),
      mjProgress: z.string().max(64).optional(),
      prompt: z.string().optional(),
      text: z.string().max(100_000).optional(),
      model: z.string().optional(),
      ...workflowImageSettings.shape,
      duration: z.number().int().positive().optional(),
      enableAudio: z.boolean().optional(),
      firstFrameAssetId: identifierSchema.optional(),
      lastFrameAssetId: identifierSchema.optional(),
      referenceImageOrder: z.array(identifierSchema).optional(),
      referenceTextOrder: z.array(identifierSchema).optional(),
      n: z.number().int().min(1).max(10).optional(),
      imageSettingsByModel: z
        .record(z.string().min(1).max(512), workflowImageSettings)
        .refine((settings) => Object.keys(settings).length <= 24)
        .optional(),
      status: z
        .enum(["idle", "queued", "running", "succeeded", "failed"])
        .optional(),
      jobId: identifierSchema.optional(),
      uncertainJobId: identifierSchema.optional(),
      recoverableDownloadJobId: z.string().uuid().optional(),
      originJobId: identifierSchema.optional(),
      originRunId: identifierSchema.optional(),
      imageAction: z
        .object({
          kind: z.enum([
            "cutout",
            "erase",
            "repaint",
            "expand",
            "upscale",
            "decompose",
          ]),
          expand: expandPaddingSchema.optional(),
          resolution: upscaleResolutionSchema.optional(),
          params: z
            .record(
              z.string().min(1).max(256),
              z.union([
                z.string().max(10_000),
                z.number().finite(),
                z.boolean(),
              ]),
            )
            .optional(),
          decomposeOptions: layerDecompositionOptionsSchema.optional(),
          requestId: z.string().uuid().optional(),
          note: z.string().trim().max(10_000).optional(),
          sourceNodeId: identifierSchema,
          imageAssetId: z.string().uuid(),
          maskAssetId: z.string().uuid().optional(),
          source: z
            .object({ type: z.string().min(1).max(128) })
            .passthrough()
            .optional(),
        })
        .passthrough()
        .refine(
          ({ kind, resolution }) => kind === "upscale" || resolution !== "8k",
          { path: ["resolution"], message: "仅高清任务支持 8K。" },
        )
        .refine(
          ({ kind, note }) =>
            kind === "decompose" || (note?.length ?? 0) <= 2000,
          { path: ["note"], message: "说明最多 2000 字符。" },
        )
        .optional(),
      error: z.string().optional(),
      currentOutputId: identifierSchema.optional(),
      outputs: z
        .array(
          z.object({
            id: identifierSchema,
            assetId: identifierSchema,
            width: z.number().positive(),
            height: z.number().positive(),
            mimeType: z.string(),
            createdAt: z.string(),
            jobId: identifierSchema,
            mjResult: mjResultSchema.optional(),
            durationSeconds: z.number().nonnegative().optional(),
            sourceModel: z.string().optional(),
            providerOptions: z.record(z.string(), z.unknown()).optional(),
            providerMetadata: z.record(z.string(), z.unknown()).optional(),
          }),
        )
        .optional(),
    })
    .passthrough(),
});

export const workflowCanvasEdgeSchema = z.object({
  id: identifierSchema,
  source: identifierSchema,
  target: identifierSchema,
  sourceHandle: z.string().min(1).max(256).nullable().optional(),
  targetHandle: z.string().min(1).max(256).nullable().optional(),
  type: z.string().optional(),
});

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

export const generateCanvasTextRequestSchema = z
  .object({
    model: z.string().min(1).optional(),
    instruction: z.string().max(20_000).default(""),
    currentText: z.string().max(100_000).optional(),
    upstreamTexts: z
      .array(
        z
          .object({
            label: z.string().max(120).optional(),
            text: z.string().max(100_000),
          })
          .strict(),
      )
      .max(10)
      .optional(),
    inputImageAssetIds: z.array(z.string().uuid()).max(8).optional(),
  })
  .strict();

export const generateCanvasTextResponseSchema = z.object({
  text: z.string().min(1).max(100_000),
});
export type GenerateCanvasTextRequest = z.input<
  typeof generateCanvasTextRequestSchema
>;

export function workflowMidjourneyOutput(data: {
  outputs?:
    | readonly {
        id: string;
        jobId: string;
        mjResult?: import("./midjourney/schema.js").MjResult | undefined;
      }[]
    | undefined;
  currentOutputId?: string | undefined;
  originJobId?: string | undefined;
  mjResult?: import("./midjourney/schema.js").MjResult | undefined;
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
  if (
    !source ||
    !target ||
    source.id === target.id ||
    source.type === "image-preview" ||
    source.type === "video-generator" ||
    target.type === "image-input" ||
    target.type === "layer-frame"
  )
    return false;
  const incoming = edges.filter((edge) => edge.target === target.id);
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
  const pending = [target.id];
  const visited = new Set<string>();
  while (pending.length) {
    const id = pending.pop() as string;
    if (id === source.id) return false;
    if (visited.has(id)) continue;
    visited.add(id);
    pending.push(
      ...edges.filter((edge) => edge.source === id).map((edge) => edge.target),
    );
  }
  return true;
}

type WorkflowConnectionDescriptor = {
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

export const workflowModelActionSourceSchema = imageEraseBindingSchema
  .partial({ connectionId: true })
  .extend({ type: z.literal("model") });
export const workflowActionSourceSchema = z.union([
  workflowModelActionSourceSchema,
  z
    .object({
      type: z
        .string()
        .min(1)
        .max(128)
        .refine((type) => type !== "model"),
    })
    .passthrough(),
]);
export type WorkflowActionSource = z.infer<typeof workflowActionSourceSchema>;
const optionalImageActionSource = workflowActionSourceSchema.optional();
export const workflowActionsSchema = z.object({
  decompose: workflowModelActionSourceSchema.optional(),
  cutout: optionalImageActionSource,
  erase: optionalImageActionSource,
  repaint: optionalImageActionSource,
  expand: optionalImageActionSource,
  upscale: optionalImageActionSource,
});
export type WorkflowActions = z.infer<typeof workflowActionsSchema>;

export function normalizeWorkflowActions(
  actions: WorkflowActions | null | undefined,
): WorkflowActions | undefined {
  if (!actions) return undefined;
  const normalized: WorkflowActions = {};
  if (actions.decompose?.type === "model")
    normalized.decompose = actions.decompose;
  if (actions.cutout !== undefined) normalized.cutout = actions.cutout;
  if (actions.erase !== undefined) normalized.erase = actions.erase;
  if (actions.repaint !== undefined) normalized.repaint = actions.repaint;
  if (actions.expand !== undefined) normalized.expand = actions.expand;
  if (actions.upscale !== undefined) normalized.upscale = actions.upscale;
  return Object.keys(normalized).length ? normalized : undefined;
}

export const WORKFLOW_CANVAS_FORMAT = "zora-workflow" as const;
export const LEGACY_WORKFLOW_CANVAS_FORMAT = "loomic-workflow" as const;

export function createWorkflowCanvasContentSchema(
  descriptors: readonly WorkflowConnectionDescriptor[] = [],
) {
  return z
    .object({
      format: z
        .enum([WORKFLOW_CANVAS_FORMAT, LEGACY_WORKFLOW_CANVAS_FORMAT])
        .transform(() => WORKFLOW_CANVAS_FORMAT),
      version: z.literal(1),
      nodes: z.array(workflowCanvasNodeSchema).max(500),
      edges: z.array(workflowCanvasEdgeSchema).max(2000),
      layerHistoryAssetIds: z.array(z.string().uuid()).optional(),
      viewport: z.object({
        x: z.number().finite(),
        y: z.number().finite(),
        zoom: z.number().finite().positive(),
      }),
      // Read legacy per-canvas tool sources for compatibility.
      actions: workflowActionsSchema
        .nullish()
        .transform((value) => normalizeWorkflowActions(value)),
      backgroundColor: z
        .union([
          z.literal("transparent"),
          z.string().regex(/^#[0-9a-fA-F]{6}$/),
        ])
        .optional(),
    })
    .superRefine((content, context) => {
      const nodeIds = new Set(content.nodes.map((node) => node.id));
      if (nodeIds.size !== content.nodes.length) {
        context.addIssue({
          code: "custom",
          path: ["nodes"],
          message: "Workflow node IDs must be unique",
        });
      }
      const edgeIds = new Set(content.edges.map((edge) => edge.id));
      if (edgeIds.size !== content.edges.length) {
        context.addIssue({
          code: "custom",
          path: ["edges"],
          message: "Workflow edge IDs must be unique",
        });
      }
      content.edges.forEach((edge, index) => {
        if (!nodeIds.has(edge.source) || !nodeIds.has(edge.target)) {
          context.addIssue({
            code: "custom",
            path: ["edges", index],
            message: "Workflow edges must reference existing nodes",
          });
        }
        if (
          !isValidWorkflowConnection(
            content.nodes,
            content.edges.slice(0, index),
            edge,
            descriptors,
          )
        ) {
          context.addIssue({
            code: "custom",
            path: ["edges", index],
            message:
              "Invalid workflow connection: check direction, duplicates, image limits, and cycles",
          });
        }
      });
    });
}

export const workflowCanvasContentSchema = createWorkflowCanvasContentSchema();

export const workflowCanvasDetailSchema = z.object({
  id: canvasIdSchema,
  name: z.string().min(1),
  projectId: projectIdSchema,
  canvasType: z.literal("workflow"),
  version: z.number().int().positive(),
  content: workflowCanvasContentSchema,
});

export const profileUpdateRequestSchema = z.object({
  displayName: z.string().trim().min(1).max(100),
});

export const workspaceSettingsSchema = z.object({
  defaultModel: z.string().min(1),
  imageActions: workflowActionsSchema.optional(),
  agentAvatar: agentAvatarConfigSchema.optional(),
});

export const modelInfoSchema = z.object({
  context: modelContextSchema.optional(),
  thinking: chatModelThinkingCapabilitySchema.optional(),
  id: z.string().min(1),
  name: z.string().min(1),
  displayName: z.string().min(1).optional(),
  model: z.string().min(1).optional(),
  provider: z.string().min(1),
  providerId: z.string().min(1).optional(),
  connectionId: z.string().min(1).optional(),
  protocol: z.string().min(1).optional(),
  capabilities: z.array(z.string().min(1)).optional(),
});

export const chatSessionIdSchema = identifierSchema;

export const chatSessionSummarySchema = z.object({
  agentEngine: agentEngineIdSchema.optional(),
  agentAccountId: z.string().min(1).nullish(),
  agentModel: z.string().nullish(),
  reasoningEffort: thinkingEffortSchema.nullish(),
  id: chatSessionIdSchema,
  title: z.string(),
  updatedAt: timestampSchema,
});

export const textBlockSchema = z.object({
  type: z.literal("text"),
  text: z.string(),
});

export const thinkingBlockSchema = z.object({
  type: z.literal("thinking"),
  thinking: z.string(),
  startedAt: z.number().nonnegative().optional(),
  durationMs: z.number().nonnegative().optional(),
});

export const systemNoticeBlockSchema = z.object({
  details: compactionDetailsSchema.optional(),
  type: z.literal("system_notice"),
  noticeType: z.enum(["compaction", "account_switched"]),
  message: z.string().min(1),
  timestamp: timestampSchema,
});

export const toolBlockSchema = z.object({
  type: z.literal("tool"),
  toolCallId: z.string().min(1),
  toolName: z.string().min(1),
  status: z.enum(["running", "completed"]),
  startedAt: z.number().nonnegative().optional(),
  completedAt: z.number().nonnegative().optional(),
  durationMs: z.number().nonnegative().optional(),
  input: z.record(z.unknown()).optional(),
  output: z.record(z.unknown()).optional(),
  outputSummary: z.string().optional(),
  artifacts: z.array(toolArtifactSchema).optional(),
});

export const imageBlockSchema = z.object({
  type: z.literal("image"),
  assetId: z.string().min(1),
  url: z.string().url(),
  mimeType: z.string().min(1),
  source: z.enum(["upload", "canvas-ref", "generated"]),
  name: z.string().min(1).optional(),
});

export const imageModelMentionBlockSchema = z.object({
  type: z.literal("mention"),
  mentionType: z.literal("image-model"),
  id: z.string().min(1),
  label: z.string().min(1),
});

export const brandKitAssetMentionBlockSchema = z.object({
  type: z.literal("mention"),
  mentionType: z.literal("brand-kit-asset"),
  id: z.string().min(1),
  label: z.string().min(1),
  assetType: brandKitAssetTypeSchema,
  textContent: z.string().nullable().optional(),
  fileUrl: z.string().url().nullable().optional(),
});

export const skillMentionBlockSchema = z.object({
  type: z.literal("mention"),
  mentionType: z.literal("skill"),
  id: z.string().min(1),
  label: z.string().min(1),
  slug: z.string().min(1),
});

export const mentionBlockSchema = z.union([
  imageModelMentionBlockSchema,
  brandKitAssetMentionBlockSchema,
  skillMentionBlockSchema,
]);

export const contentBlockSchema = z.union([
  z.object({ type: z.literal("context_status"), status: contextStatusSchema }),
  textBlockSchema,
  thinkingBlockSchema,
  systemNoticeBlockSchema,
  toolBlockSchema,
  imageBlockSchema,
  mentionBlockSchema,
]);

export const activityMetaSchema = z.object({
  startedAt: z.number().nonnegative().optional(),
  completedAt: z.number().nonnegative().optional(),
  durationMs: z.number().nonnegative().optional(),
  status: z.enum(["completed", "canceled", "failed"]).optional(),
});

export type ActivityMeta = z.infer<typeof activityMetaSchema>;

export const chatMessageSchema = z.object({
  id: identifierSchema,
  role: z.enum(["user", "assistant"]),
  content: z.string(),
  contentBlocks: z.array(contentBlockSchema).nullable().optional(),
  createdAt: timestampSchema,
  activityMeta: activityMetaSchema.optional(),
});

export const chatMessageCreateRequestSchema = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.string(),
  contentBlocks: z.array(contentBlockSchema).nullable().optional(),
});

export const assetBucketSchema = z.enum(["project-assets", "user-avatars"]);

export const assetObjectSchema = z.object({
  id: identifierSchema,
  bucket: assetBucketSchema,
  objectPath: z.string().min(1),
  mimeType: z.string().min(1).nullable(),
  byteSize: z.number().int().nonnegative().nullable(),
  workspaceId: workspaceIdSchema,
  projectId: projectIdSchema.nullable(),
  createdAt: timestampSchema,
});

export type AssetBucket = z.infer<typeof assetBucketSchema>;
export type AssetObject = z.infer<typeof assetObjectSchema>;

export type TextBlock = z.infer<typeof textBlockSchema>;
export type ThinkingBlock = z.infer<typeof thinkingBlockSchema>;
export type SystemNoticeBlock = z.infer<typeof systemNoticeBlockSchema>;
export type ToolBlock = z.infer<typeof toolBlockSchema>;
export type ImageBlock = z.infer<typeof imageBlockSchema>;
export type MessageMention = z.infer<typeof messageMentionSchema>;
export type MentionBlock = z.infer<typeof mentionBlockSchema>;
export type ImageAttachment = z.infer<typeof imageAttachmentSchema>;
export type ContentBlock = z.infer<typeof contentBlockSchema>;
export type ChatSessionSummary = z.infer<typeof chatSessionSummarySchema>;
export type ChatMessage = z.infer<typeof chatMessageSchema>;
export type ChatMessageCreateRequest = z.infer<
  typeof chatMessageCreateRequestSchema
>;
export type ProfileUpdateRequest = z.infer<typeof profileUpdateRequestSchema>;
export type WorkspaceSettings = z.infer<typeof workspaceSettingsSchema>;
export type ModelInfo = z.infer<typeof modelInfoSchema>;
export type RunCreateRequest = z.infer<typeof runCreateRequestSchema>;
export type RunCreateResponse = z.infer<typeof runCreateResponseSchema>;
export type ViewerProfile = z.infer<typeof viewerProfileSchema>;
export type WorkspaceSummary = z.infer<typeof workspaceSummarySchema>;
export type WorkspaceMembership = z.infer<typeof workspaceMembershipSchema>;
export type CanvasType = z.infer<typeof canvasTypeSchema>;
export type CanvasSummary = z.infer<typeof canvasSummarySchema>;
export type ProjectSummary = z.infer<typeof projectSummarySchema>;
export type WorkflowCanvasNode = z.infer<typeof workflowCanvasNodeSchema>;
export type WorkflowCanvasEdge = z.infer<typeof workflowCanvasEdgeSchema>;
export type WorkflowCanvasContent = z.infer<typeof workflowCanvasContentSchema>;
export type WorkflowCanvasDetail = z.infer<typeof workflowCanvasDetailSchema>;
