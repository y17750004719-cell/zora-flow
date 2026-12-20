import type {
  Json,
  WorkflowCanvasContent,
  WorkflowCanvasDetail,
} from "@zora/shared";
import {
  createWorkflowCanvasContentSchema,
  workflowCanvasDetailSchema,
} from "@zora/shared";

import { getNodeDescriptors } from "../../addons/registry.js";
import type { AuthenticatedUser, LocalClient } from "../../database/user.js";
import { CanvasServiceError } from "./canvas-service-error.js";
import { recoverWorkflowJobs } from "./workflow-job-recovery.js";

const workflowCanvasContentSchema = createWorkflowCanvasContentSchema(
  getNodeDescriptors(),
);

const emptyWorkflowContent = {
  format: "zora-workflow",
  version: 1,
  nodes: [],
  edges: [],
  viewport: { x: 0, y: 0, zoom: 1 },
} satisfies WorkflowCanvasContent;

export type WorkflowCanvasService = {
  getCanvas(
    user: AuthenticatedUser,
    canvasId: string,
    recoverJobs?: boolean,
  ): Promise<WorkflowCanvasDetail>;
  saveCanvasContent(
    user: AuthenticatedUser,
    canvasId: string,
    content: unknown,
    expectedVersion?: number,
  ): Promise<{ version: number }>;
};

export function createWorkflowCanvasService(options: {
  createUserClient: (accessToken: string) => LocalClient;
}): WorkflowCanvasService {
  return {
    async getCanvas(user, canvasId, recoverJobs = false) {
      const client = options.createUserClient(user.accessToken);
      const { data, error } = await client
        .from("canvases")
        .select("id, name, project_id, content, version, canvas_type")
        .eq("id", canvasId)
        .single();

      if (error || !data) {
        throw new CanvasServiceError(
          "canvas_not_found",
          "Canvas not found.",
          404,
        );
      }
      if (data.canvas_type !== "workflow") {
        throw new CanvasServiceError(
          "invalid_content",
          "Unsupported canvas format.",
          409,
        );
      }

      const content = workflowCanvasContentSchema.safeParse(data.content);
      if (!content.success) {
        throw new CanvasServiceError(
          "invalid_content",
          "Workflow canvas content is invalid.",
          500,
        );
      }

      if (recoverJobs)
        await recoverWorkflowJobs(client, canvasId, content.data);

      return workflowCanvasDetailSchema.parse({
        id: data.id,
        name: data.name,
        projectId: data.project_id,
        canvasType: "workflow",
        version: data.version ?? 1,
        content: content.data,
      });
    },

    async saveCanvasContent(user, canvasId, rawContent, expectedVersion) {
      const parsed = workflowCanvasContentSchema.safeParse(rawContent);
      if (!parsed.success) {
        throw new CanvasServiceError(
          "invalid_content",
          `Invalid workflow canvas content: ${parsed.error.issues[0]?.message ?? "Invalid content"}`,
          400,
        );
      }

      const client = options.createUserClient(user.accessToken);
      const { data: canvas, error: canvasError } = await client
        .from("canvases")
        .select("version, canvas_type")
        .eq("id", canvasId)
        .single();
      if (canvasError || !canvas) {
        throw new CanvasServiceError(
          "canvas_not_found",
          "Canvas not found.",
          404,
        );
      }
      if (canvas.canvas_type !== "workflow") {
        throw new CanvasServiceError(
          "invalid_content",
          "Unsupported canvas format.",
          409,
        );
      }

      const currentVersion = canvas.version ?? 1;
      if (expectedVersion !== undefined && currentVersion !== expectedVersion) {
        throw new CanvasServiceError(
          "canvas_version_conflict",
          "Canvas has been modified by another user. Please reload before saving.",
          409,
        );
      }

      const content = parsed.data;
      const newVersion = currentVersion + 1;
      const { data, error } = await client
        .from("canvases")
        .update({
          content: JSON.parse(JSON.stringify(content)) as Json,
          version: newVersion,
          updated_at: new Date().toISOString(),
        })
        .eq("id", canvasId)
        .eq("canvas_type", "workflow")
        .eq("version", currentVersion)
        .select("version")
        .single();

      if (error || !data) {
        if (error?.code === "PGRST116") {
          throw new CanvasServiceError(
            "canvas_version_conflict",
            "Canvas was modified by another user during save.",
            409,
          );
        }
        throw new CanvasServiceError(
          "canvas_save_failed",
          "Failed to save workflow canvas.",
          500,
        );
      }
      return { version: newVersion };
    },
  };
}

export { emptyWorkflowContent };
