import { z } from "zod";
import { canvasIdSchema, projectIdSchema } from "./primitives.js";
import type { WorkflowConnectionDescriptor } from "./workflow-graph.js";
import { isValidWorkflowConnection } from "./workflow-graph.js";
import {
  normalizeWorkflowActions,
  workflowActionsSchema,
  workflowCanvasEdgeSchema,
  workflowCanvasNodeSchema,
} from "./workflow-nodes.js";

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

export type WorkflowCanvasContent = z.infer<typeof workflowCanvasContentSchema>;

export type WorkflowCanvasDetail = z.infer<typeof workflowCanvasDetailSchema>;
