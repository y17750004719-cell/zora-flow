import { isDeepStrictEqual } from "node:util";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { ownsWorkflowImage } from "../features/canvas/workflow-image-source.js";
import { GenerationError } from "../generation/utils.js";
import {
  fromVideoJobPayload,
  prepareCanonicalVideoRequest,
  toVideoJobPayload,
} from "../generation/video-request-service.js";
import { isZodError, requireAuth, sendDomainError } from "./route-helpers.js";

import type { BackgroundJobStatus, BackgroundJobType } from "@zora/shared";
import {
  createImageJobRequestSchema,
  createVideoJobRequestSchema,
  expandResolutionSupport,
  imageEraseRequestSchema,
  imageToolRequestSchema,
  isUpscaleResolutionSupported,
  jobListResponseSchema,
  jobResponseSchema,
  storedImageToolRequestSchema,
} from "@zora/shared";

import type { ServerEnv } from "../config/env.js";
import type { LocalClient, RequestAuthenticator } from "../database/user.js";
import type { ViewerService } from "../features/bootstrap/ensure-user-foundation.js";
import { CanvasServiceError } from "../features/canvas/canvas-service-error.js";
import type { WorkflowCanvasService } from "../features/canvas/workflow-canvas-service.js";
import {
  eraseProvider,
  readEraseAssets,
  readImageToolAsset,
  validateExpandAssets,
  validateRegionEditAssets,
  validateUpscaleAsset,
} from "../features/jobs/image-erase.js";
import {
  type JobService,
  JobServiceError,
} from "../features/jobs/job-service.js";
import type { SettingsService } from "../features/settings/settings-service.js";

import {
  prepareCanonicalImageRequest,
  toImageJobPayload,
} from "../generation/image-request-service.js";
import { getDefaultImageModelId } from "../generation/providers/registry.js";

export async function registerJobRoutes(
  app: FastifyInstance,
  options: {
    auth: RequestAuthenticator;
    jobService: JobService;
    viewerService: ViewerService;
    erase?: {
      env: ServerEnv;
      createUserClient: (accessToken: string) => LocalClient;
      canvasService: WorkflowCanvasService;
      settingsService: Pick<SettingsService, "getWorkspaceSettings">;
    };
  },
) {
  const erase = options.erase;
  if (erase) {
    const submitRegionEdit = async (
      request: FastifyRequest,
      reply: FastifyReply,
    ) => {
      try {
        const user = await requireAuth(options.auth, request, reply);
        if (!user) return reply;
        const payload =
          request.routeOptions.url === "/api/jobs/image-erase"
            ? {
                ...imageEraseRequestSchema.parse(request.body),
                operation: "erase" as const,
              }
            : imageToolRequestSchema.parse(request.body);
        const label = {
          cutout: "抠图",
          erase: "擦除",
          repaint: "重绘",
          expand: "扩图",
          upscale: "高清",
        }[payload.operation];
        const canvas = await erase.canvasService.getCanvas(
          user,
          payload.canvasId,
        );
        const { workspace } = await options.viewerService.ensureViewer(user);
        const client = erase.createUserClient(user.accessToken);
        const idempotencyKey = `${payload.operation}:${payload.requestId}`;
        const { data: previous, error: lookupError } = await client
          .from("background_jobs")
          .select("id, payload")
          .eq("workspace_id", workspace.id)
          .eq("canvas_id", canvas.id)
          .eq("created_by", user.id)
          .eq("job_type", "image_generation")
          .eq("idempotency_key", idempotencyKey)
          .maybeSingle();
        if (lookupError)
          throw new Error("Unable to check image region edit receipt.");
        if (previous) {
          const saved = storedImageToolRequestSchema.safeParse(
            (previous.payload as { region_edit?: unknown } | null)?.region_edit,
          );
          if (!saved.success || !isDeepStrictEqual(saved.data, payload)) {
            throw new JobServiceError(
              "job_create_failed",
              "运行请求与已有请求冲突。",
              409,
            );
          }
          const job = await options.jobService.getJob(user, previous.id);
          return reply.code(201).send(jobResponseSchema.parse({ job }));
        }
        const source = canvas.content.nodes.find(
          (node) => node.id === payload.sourceNodeId,
        );
        const sourceNodes =
          source?.type === "image-preview"
            ? canvas.content.edges
                .filter((edge) => edge.target === source.id)
                .map((edge) =>
                  canvas.content.nodes.find((node) => node.id === edge.source),
                )
            : [source];
        const settings = await erase.settingsService.getWorkspaceSettings(
          user,
          workspace.id,
        );
        const bound = settings.imageActions?.[payload.operation];
        if (
          bound?.type !== "model" ||
          bound.connectionId !== payload.binding.connectionId ||
          bound.modelId !== payload.binding.modelId ||
          !sourceNodes.some((node) =>
            ownsWorkflowImage(
              node,
              payload.imageAssetId,
              payload.operation === "upscale",
            ),
          )
        ) {
          throw new JobServiceError(
            "job_create_failed",
            `原图或${label}绑定已经改变，请重新打开${label}。`,
            409,
          );
        }
        const usesPlaceholder =
          payload.operation === "expand" || payload.operation === "upscale";
        const nodeId = usesPlaceholder ? payload.nodeId : undefined;
        if (nodeId) {
          const pending = canvas.content.nodes.find(
            (node) => node.id === nodeId,
          );
          const action = pending?.data.imageAction;
          if (
            pending?.type !== "image-input" ||
            pending.data.assetId ||
            action?.kind !== payload.operation ||
            action.sourceNodeId !== payload.sourceNodeId ||
            action.imageAssetId !== payload.imageAssetId ||
            action.requestId !== payload.requestId ||
            (payload.operation === "expand" &&
              (!isDeepStrictEqual(action.expand, payload.expand) ||
                action.resolution !== payload.resolution)) ||
            (payload.operation === "upscale" &&
              (pending.id === payload.sourceNodeId ||
                action.maskAssetId !== undefined ||
                action.expand !== undefined ||
                action.resolution !== payload.resolution ||
                (action.source !== undefined &&
                  (action.source.type !== "model" ||
                    action.source.connectionId !==
                      payload.binding.connectionId ||
                    action.source.modelId !== payload.binding.modelId)))) ||
            (action.note ?? "") !== payload.note
          )
            throw new JobServiceError(
              "job_create_failed",
              payload.operation === "upscale"
                ? "高清占位节点已改变，请重新点击高清。"
                : "扩图占位节点已改变，请重新打开扩图。",
              409,
            );
        } else if (canvas.content.nodes.length >= 500) {
          throw new JobServiceError(
            "job_create_failed",
            "画布最多容纳 500 个节点。",
            409,
          );
        }
        const { model, modelInfo } = eraseProvider(
          erase.env,
          payload.binding,
          payload.operation,
        );
        if (
          payload.operation === "expand" &&
          payload.resolution === "4k" &&
          !expandResolutionSupport(modelInfo.imageCapabilities).supports4k
        )
          throw new JobServiceError(
            "job_create_failed",
            "当前扩图模型不支持 4K 清晰度。",
            400,
          );
        if (
          payload.operation === "upscale" &&
          payload.resolution &&
          !isUpscaleResolutionSupported(
            modelInfo.imageCapabilities,
            payload.resolution,
          )
        )
          throw new JobServiceError(
            "job_create_failed",
            `当前高清模型不支持 ${payload.resolution.toUpperCase()} 清晰度。`,
            400,
          );
        const scope = { workspaceId: workspace.id, userId: user.id };
        if (!("selectionAssetId" in payload)) {
          const original = await readImageToolAsset(
            client,
            erase.env,
            payload.imageAssetId,
            scope,
          );
          if (payload.operation === "expand")
            await validateExpandAssets(
              original,
              payload.expand,
              payload.resolution,
            );
          else if (payload.operation === "upscale")
            await validateUpscaleAsset(original);
        } else
          await validateRegionEditAssets(
            ...(await readEraseAssets(client, erase.env, payload, scope)),
          );
        const job = await options.jobService.createJob(user, {
          workspaceId: workspace.id,
          projectId: canvas.projectId,
          canvasId: canvas.id,
          jobType: "image_generation",
          idempotencyKey,
          strictIdempotency: true,
          payload: {
            model,
            ...(nodeId ? { node_id: nodeId } : {}),
            region_edit: payload,
          },
        });
        return reply.code(201).send(jobResponseSchema.parse({ job }));
      } catch (error) {
        if (isZodError(error))
          return reply
            .code(400)
            .send({ message: "Invalid image region edit request" });
        if (error instanceof CanvasServiceError)
          return reply.code(error.statusCode).send({ message: error.message });
        return sendJobError(error, reply, "job_create_failed");
      }
    };
    app.post("/api/jobs/image-erase", submitRegionEdit);
    app.post("/api/jobs/image-region-edit", submitRegionEdit);
  }

  // POST /api/jobs/image-generation — create image generation job
  app.post(
    "/api/jobs/image-generation",
    { bodyLimit: 32 * 1024 * 1024 },
    async (request, reply) => {
      try {
        const user = await requireAuth(options.auth, request, reply);
        if (!user) return reply;

        const payload = createImageJobRequestSchema.parse(request.body);
        const model = payload.model ?? getDefaultImageModelId();
        let prepared: ReturnType<typeof prepareCanonicalImageRequest>;
        try {
          prepared = prepareCanonicalImageRequest({ ...payload, model });
        } catch (error) {
          if (isZodError(error)) throw error;
          return sendDomainError(reply, 400, {
            code: "invalid_request",
            message:
              error instanceof Error ? error.message : "Invalid image options.",
          });
        }
        const viewer = await options.viewerService.ensureViewer(user);

        const job = await options.jobService.createJob(user, {
          ...(payload.idempotency_key
            ? { idempotencyKey: payload.idempotency_key }
            : {}),
          workspaceId: viewer.workspace.id,
          ...(payload.project_id !== undefined
            ? { projectId: payload.project_id }
            : {}),
          ...(payload.canvas_id !== undefined
            ? { canvasId: payload.canvas_id }
            : {}),
          ...(payload.session_id !== undefined
            ? { sessionId: payload.session_id }
            : {}),
          ...(payload.thread_id !== undefined
            ? { threadId: payload.thread_id }
            : {}),
          jobType: "image_generation",
          payload: toImageJobPayload(prepared, {
            ...(payload.node_id !== undefined
              ? { node_id: payload.node_id }
              : {}),
          }),
        });

        return reply.code(201).send(jobResponseSchema.parse({ job }));
      } catch (error) {
        if (isZodError(error)) {
          const firstIssue = error.issues[0];
          return reply.code(400).send({
            issues: error.issues,
            message:
              firstIssue &&
              typeof firstIssue === "object" &&
              "message" in firstIssue &&
              typeof firstIssue.message === "string"
                ? firstIssue.message
                : "Invalid request body",
          });
        }
        return sendJobError(error, reply, "job_create_failed");
      }
    },
  );

  // POST /api/jobs/video-generation — create video generation job
  app.post(
    "/api/jobs/video-generation",
    { bodyLimit: 32 * 1024 * 1024 },
    async (request, reply) => {
      try {
        const user = await requireAuth(options.auth, request, reply);
        if (!user) return reply;

        const payload = createVideoJobRequestSchema.parse(request.body);
        const prepared = prepareCanonicalVideoRequest(
          fromVideoJobPayload(payload),
        );
        const viewer = await options.viewerService.ensureViewer(user);

        const job = await options.jobService.createJob(user, {
          ...(payload.idempotency_key
            ? { idempotencyKey: payload.idempotency_key }
            : {}),
          workspaceId: viewer.workspace.id,
          ...(payload.project_id !== undefined
            ? { projectId: payload.project_id }
            : {}),
          ...(payload.canvas_id !== undefined
            ? { canvasId: payload.canvas_id }
            : {}),
          ...(payload.session_id !== undefined
            ? { sessionId: payload.session_id }
            : {}),
          ...(payload.thread_id !== undefined
            ? { threadId: payload.thread_id }
            : {}),
          jobType: "video_generation",
          payload: toVideoJobPayload(
            prepared,
            payload.node_id ? { node_id: payload.node_id } : {},
          ),
        });

        return reply.code(201).send(jobResponseSchema.parse({ job }));
      } catch (error) {
        if (isZodError(error)) {
          return reply
            .code(400)
            .send({ issues: error.issues, message: "Invalid request body" });
        }
        if (error instanceof GenerationError)
          return reply.code(400).send({
            error: { code: "invalid_request", message: error.message },
          });
        return sendJobError(error, reply, "job_create_failed");
      }
    },
  );

  // GET /api/jobs/:jobId — get job status
  app.get("/api/jobs/:jobId", async (request, reply) => {
    try {
      const user = await requireAuth(options.auth, request, reply);
      if (!user) return reply;

      const { jobId } = request.params as { jobId: string };
      const job = await options.jobService.getJob(user, jobId);

      return reply.code(200).send(jobResponseSchema.parse({ job }));
    } catch (error) {
      return sendJobError(error, reply, "job_query_failed");
    }
  });

  // GET /api/jobs — list jobs
  app.get("/api/jobs", async (request, reply) => {
    try {
      const user = await requireAuth(options.auth, request, reply);
      if (!user) return reply;

      const query = request.query as { status?: string; job_type?: string };
      const filters: {
        status?: BackgroundJobStatus;
        jobType?: BackgroundJobType;
      } = {};
      if (query.status) filters.status = query.status as BackgroundJobStatus;
      if (query.job_type) filters.jobType = query.job_type as BackgroundJobType;
      const jobs = await options.jobService.listJobs(user, filters);

      return reply.code(200).send(jobListResponseSchema.parse({ jobs }));
    } catch (error) {
      return sendJobError(error, reply, "job_query_failed");
    }
  });

  // POST /api/jobs/:jobId/cancel — cancel job
  app.post("/api/jobs/:jobId/cancel", async (request, reply) => {
    try {
      const user = await requireAuth(options.auth, request, reply);
      if (!user) return reply;

      const { jobId } = request.params as { jobId: string };
      const job = await options.jobService.cancelJob(user, jobId);

      return reply.code(200).send(jobResponseSchema.parse({ job }));
    } catch (error) {
      return sendJobError(error, reply, "job_cancel_failed");
    }
  });
}

type JobErrorFallbackCode =
  | "job_not_found"
  | "job_create_failed"
  | "job_query_failed"
  | "job_cancel_failed";

function sendJobError(
  error: unknown,
  reply: FastifyReply,
  fallbackCode: JobErrorFallbackCode,
) {
  if (error instanceof JobServiceError) {
    return sendDomainError(reply, error.statusCode, {
      code: error.code,
      message: error.message,
    });
  }
  return sendDomainError(reply, 500, {
    code: fallbackCode,
    message: "An unexpected error occurred.",
  });
}
