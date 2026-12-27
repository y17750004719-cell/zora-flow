import { workflowCanvasContentSchema } from "@zora/shared";
import { tableRows } from "../../database/file-store.js";
import type { LocalClient } from "../../database/user.js";
import { structuredLogger } from "../../utils/structured-logger.js";
import {
  type MediaResult,
  createGeneratedWorkflowNode,
} from "./generated-workflow-node.js";

type Placement = {
  canvas_node_id?: string;
  canvas_insert_error?: string;
};

export async function insertExternalGeneratedMedia(
  client: LocalClient,
  canvasId: string,
  externalId: string,
  result: MediaResult,
  payload: Record<string, unknown>,
): Promise<Placement> {
  return client.database.transaction(
    (state) => {
      const canvas = tableRows(state, "canvases").find(
        (row) => row.id === canvasId,
      );
      if (!canvas || canvas.deleted_at || canvas.canvas_type !== "workflow")
        return { canvas_insert_error: "素材已保存，画布已不可用。" };
      const parsed = workflowCanvasContentSchema.safeParse(canvas.content);
      if (!parsed.success)
        return {
          canvas_insert_error: "素材已保存，画布内容异常，暂时无法添加。",
        };
      const content = parsed.data;
      const nodeId = `agent-${externalId}`;
      if (content.nodes.some((node) => node.id === nodeId))
        return { canvas_node_id: nodeId };
      if (content.nodes.length >= 500)
        return {
          canvas_insert_error:
            "素材已保存，画布已达到 500 个节点，请删除部分节点后重试添加。",
        };
      const node = createGeneratedWorkflowNode(
        content,
        externalId,
        result,
        payload,
      );
      const next = workflowCanvasContentSchema.safeParse({
        ...content,
        nodes: [...content.nodes, node],
      });
      if (!next.success)
        return {
          canvas_insert_error: "素材已保存，生成参数无法转换为画布节点。",
        };
      canvas.content = next.data;
      canvas.version = Number(canvas.version ?? 1) + 1;
      canvas.updated_at = new Date().toISOString();
      return { canvas_node_id: nodeId };
    },
    ["canvases"],
    { table: "canvases", ids: [canvasId] },
  );
}

export async function insertGeneratedMedia(
  client: LocalClient,
  canvasId: string,
  jobId: string,
  result: MediaResult,
  payload: Record<string, unknown>,
): Promise<Placement> {
  const placement = await client.database.transaction(
    (state) => {
      const canvas = tableRows(state, "canvases").find(
        (row) => row.id === canvasId,
      );
      const job = tableRows(state, "background_jobs").find(
        (row) => row.id === jobId,
      );
      if (!job || job.canvas_id !== canvasId)
        throw new Error("Generation job does not belong to this canvas.");
      const previous = (job.result ?? {}) as Placement;
      // The receipt outlives node deletion, so replay can never resurrect a deleted result.
      if (previous.canvas_node_id)
        return { canvas_node_id: previous.canvas_node_id };
      if (job.status === "canceled" || job.cancel_requested) return {};
      const fail = (message: string) => {
        job.result = { ...result, canvas_insert_error: message };
        return { canvas_insert_error: message };
      };
      if (!canvas || canvas.deleted_at || canvas.canvas_type !== "workflow")
        return fail("素材已保存，画布已不可用。");
      const parsed = workflowCanvasContentSchema.safeParse(canvas.content);
      if (!parsed.success)
        return fail("素材已保存，画布内容异常，暂时无法添加。");
      const content = parsed.data;
      const nodeId = `agent-${jobId}`;
      if (content.nodes.some((node) => node.id === nodeId)) {
        job.result = { ...result, canvas_node_id: nodeId };
        return { canvas_node_id: nodeId };
      }
      if (content.nodes.length >= 500)
        return fail(
          "素材已保存，画布已达到 500 个节点，请删除部分节点后重试添加。",
        );
      const node = createGeneratedWorkflowNode(content, jobId, result, payload);
      const next = workflowCanvasContentSchema.safeParse({
        ...content,
        nodes: [...content.nodes, node],
      });
      if (!next.success)
        return fail("素材已保存，生成参数无法转换为画布节点。");
      canvas.content = next.data;
      canvas.version = Number(canvas.version ?? 1) + 1;
      canvas.updated_at = new Date().toISOString();
      job.result = { ...result, canvas_node_id: nodeId };
      return { canvas_node_id: nodeId };
    },
    ["canvases", "background_jobs"],
    {
      table: "canvases",
      ids: [canvasId],
      related: { background_jobs: [jobId] },
    },
  );
  structuredLogger.info("workflow_generated_media_placement", {
    canvasId,
    jobId,
    ...placement,
  });
  return placement;
}
