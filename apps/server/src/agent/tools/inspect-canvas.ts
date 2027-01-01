import type { ToolRuntime } from "@langchain/core/tools";
import {
  isLayerFrameCompositeFresh,
  workflowCanvasContentSchema,
} from "@zora/shared";
import { tool } from "langchain";
import { z } from "zod";
import type { LocalClient } from "../../database/user.js";

import { getAgentConfigurable } from "../agent-config.js";

export async function runInspectCanvas(client: LocalClient, canvasId: string) {
  const { data, error } = await client
    .from("canvases")
    .select("name, content, version")
    .eq("id", canvasId)
    .maybeSingle();

  if (error || !data) {
    return { error: "Canvas is unavailable for this user." };
  }

  const parsed = workflowCanvasContentSchema.safeParse(data.content);
  if (!parsed.success) return { error: "Workflow canvas content is invalid." };
  return {
    canvasType: "workflow",
    name: data.name,
    version: data.version,
    nodeCount: parsed.data.nodes.length,
    nodes: parsed.data.nodes.map((node) => ({
      id: node.id,
      type: node.type,
      position: node.position,
      width: node.width,
      height: node.height,
      label: node.data.label,
      prompt: node.data.prompt,
      model: node.data.model,
      status: node.data.status,
      ...(node.type === "text" && {
        text: (node.data.text ?? "").slice(0, 4_000),
        textLength: node.data.text?.length ?? 0,
        truncated: (node.data.text?.length ?? 0) > 4_000,
      }),
      assetId:
        node.type === "layer-frame" && !isLayerFrameCompositeFresh(node.data)
          ? undefined
          : node.data.assetId,
      ...(node.type === "layer-frame"
        ? {
            layerCount: node.data.layers?.length ?? 0,
            canvasWidth: node.data.canvasWidth,
            canvasHeight: node.data.canvasHeight,
          }
        : {}),
      ...(node.type === "open-pencil" && {
        designDocumentId: node.data.designDocumentId,
        sourceRevision: node.data.sourceRevision,
        previewAssetId: node.data.previewAssetId,
        previewRevision: node.data.previewRevision,
        aspectRatio: node.data.aspectRatio,
      }),
      currentOutputId: node.data.currentOutputId,
      outputs: node.data.outputs?.map(({ id, assetId, mimeType }) => ({
        id,
        assetId,
        mimeType,
      })),
    })),
    edges: parsed.data.edges,
  };
}

export function createInspectCanvasTool(deps: {
  createUserClient: (accessToken: string) => LocalClient;
}) {
  return tool(
    async (_input: Record<string, never>, runtime: ToolRuntime) => {
      const { access_token, canvas_id } = getAgentConfigurable(runtime);
      if (!access_token || !canvas_id) {
        return { error: "Canvas context is unavailable for this run." };
      }
      return runInspectCanvas(deps.createUserClient(access_token), canvas_id);
    },
    {
      name: "inspect_canvas",
      description:
        "Read the current canvas name, version, and concise summaries of its nodes and edges. This tool never changes canvas content.",
      schema: z.object({}),
    },
  );
}
