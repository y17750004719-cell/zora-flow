import { isDeepStrictEqual } from "node:util";
import {
  jobResponseSchema,
  layerDecompositionRequestSchema,
  validateLayerDecompositionRequestForCapabilities,
} from "@zora/shared";
import type { FastifyInstance } from "fastify";
import { ZodError } from "zod";
import type { ServerEnv } from "../config/env.js";
import type { LocalClient, RequestAuthenticator } from "../database/user.js";
import type { ViewerService } from "../features/bootstrap/ensure-user-foundation.js";
import { CanvasServiceError } from "../features/canvas/canvas-service-error.js";
import type { WorkflowCanvasService } from "../features/canvas/workflow-canvas-service.js";
import { ownsWorkflowImage } from "../features/canvas/workflow-image-source.js";
import { eraseProvider } from "../features/jobs/image-erase.js";
import {
  type JobService,
  JobServiceError,
} from "../features/jobs/job-service.js";
import { layerFrameAssets } from "../features/jobs/layer-frame-assets.js";
import type { SettingsService } from "../features/settings/settings-service.js";
import { requireAuth } from "./route-helpers.js";

export async function registerLayerDecompositionRoutes(
  app: FastifyInstance,
  options: {
    auth: RequestAuthenticator;
    env: ServerEnv;
    createUserClient: (token: string) => LocalClient;
    viewerService: ViewerService;
    jobService: JobService;
    canvasService: WorkflowCanvasService;
    settingsService: Pick<SettingsService, "getWorkspaceSettings">;
  },
) {
  app.post("/api/jobs/layer-decomposition", async (request, reply) => {
    try {
      const user = await requireAuth(options.auth, request, reply, {
        message: "请先登录。",
      });
      if (!user) return reply;
      const input = layerDecompositionRequestSchema.parse(request.body);
      const canvas = await options.canvasService.getCanvas(
        user,
        input.canvasId,
      );
      const { workspace } = await options.viewerService.ensureViewer(user);
      const client = options.createUserClient(user.accessToken);
      const idempotencyKey = `decompose:${input.requestId}`;
      const { data: previous, error } = await client
        .from("background_jobs")
        .select("id, payload")
        .eq("workspace_id", workspace.id)
        .eq("canvas_id", canvas.id)
        .eq("created_by", user.id)
        .eq("job_type", "image_generation")
        .eq("idempotency_key", idempotencyKey)
        .maybeSingle();
      if (error) throw new Error(error.message);
      if (previous) {
        const original = layerDecompositionRequestSchema.safeParse(
          (previous.payload as { layer_decomposition?: unknown } | null)
            ?.layer_decomposition,
        );
        if (!original.success || !isDeepStrictEqual(original.data, input))
          throw new JobServiceError(
            "job_create_failed",
            "运行请求与已有请求冲突。",
            409,
          );
        const job = await options.jobService.getJob(user, previous.id);
        return reply.code(201).send(jobResponseSchema.parse({ job }));
      }
      const pending = canvas.content.nodes.find(
        (node) => node.id === input.nodeId,
      );
      const action = pending?.data.imageAction;
      const source = canvas.content.nodes.find(
        (node) => node.id === input.sourceNodeId,
      );
      const sourceNodes =
        source?.type === "image-preview"
          ? canvas.content.edges
              .filter((edge) => edge.target === source.id)
              .map((edge) =>
                canvas.content.nodes.find((node) => node.id === edge.source),
              )
          : [source];
      const settings = await options.settingsService.getWorkspaceSettings(
        user,
        workspace.id,
      );
      const bound = settings.imageActions?.decompose;
      if (
        pending?.type !== "layer-frame" ||
        pending.data.status !== "queued" ||
        pending.data.assetId ||
        action?.kind !== "decompose" ||
        action.requestId !== input.requestId ||
        action.sourceNodeId !== input.sourceNodeId ||
        action.imageAssetId !== input.imageAssetId ||
        (action.note ?? "").trim() !== input.note ||
        !isDeepStrictEqual(action.decomposeOptions, input.options) ||
        !sourceNodes.some((node) =>
          ownsWorkflowImage(node, input.imageAssetId),
        ) ||
        bound?.type !== "model" ||
        bound.connectionId !== input.binding.connectionId ||
        bound.modelId !== input.binding.modelId
      )
        throw new JobServiceError(
          "job_create_failed",
          "原图、拆图层模型或占位节点已改变，请重试。",
          409,
        );
      const { model, modelInfo } = eraseProvider(
        options.env,
        input.binding,
        "decompose",
      );
      const invalid = validateLayerDecompositionRequestForCapabilities(
        input,
        modelInfo.imageCapabilities,
      );
      if (invalid) throw new JobServiceError("job_create_failed", invalid, 400);
      await layerFrameAssets(client, options.env, {
        workspaceId: workspace.id,
        userId: user.id,
      }).read(input.imageAssetId);
      const job = await options.jobService.createJob(user, {
        workspaceId: workspace.id,
        projectId: canvas.projectId,
        canvasId: canvas.id,
        jobType: "image_generation",
        idempotencyKey,
        strictIdempotency: true,
        payload: { model, node_id: input.nodeId, layer_decomposition: input },
      });
      return reply.code(201).send(jobResponseSchema.parse({ job }));
    } catch (error) {
      if (error instanceof ZodError) {
        const issue = error.issues[0];
        const message =
          issue?.path[0] === "note" && issue.code === "too_big"
            ? "拆分说明最多 10000 字符。"
            : issue?.path[0] === "options"
              ? issue.code === "custom"
                ? issue.message
                : "拆图层进阶参数无效，请检查图层数量、描述、清晰度、比例或随机种子。"
              : "拆图层参数无效。";
        return reply.code(400).send({ message });
      }
      if (
        error instanceof JobServiceError ||
        error instanceof CanvasServiceError
      )
        return reply
          .code(error.statusCode)
          .send({ error: { code: error.code, message: error.message } });
      throw error;
    }
  });
}
