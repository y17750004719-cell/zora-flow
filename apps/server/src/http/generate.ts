import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { getVideoAddon } from "../addons/registry.js";
import {
  prepareCanonicalVideoRequest,
  toVideoJobPayload,
} from "../generation/video-request-service.js";
import { requireAuth, sendDomainError } from "./route-helpers.js";

import {
  applicationErrorCodeSchema,
  canonicalImageRequestSchema,
} from "@zora/shared";

import type {
  AuthenticatedUser,
  RequestAuthenticator,
} from "../database/user.js";
import type { ViewerService } from "../features/bootstrap/ensure-user-foundation.js";
import type { JobService } from "../features/jobs/job-service.js";
import { JobServiceError } from "../features/jobs/job-service.js";
import type { UploadService } from "../features/uploads/upload-service.js";
import {
  assertImageOutputFormatSupported,
  generatePreparedImage,
} from "../generation/image-generation.js";
import {
  prepareCanonicalImageRequest,
  toImageJobPayload,
} from "../generation/image-request-service.js";
import {
  getDefaultImageModelId,
  resolveImageProviderName,
} from "../generation/providers/registry.js";
import { GenerationError, downloadImageBuffer } from "../generation/utils.js";

const imageDataUrlSchema = z
  .string()
  .regex(
    /^data:image\/(?:png|jpeg|webp|gif|avif|svg\+xml);base64,[A-Za-z0-9+/]+={0,2}$/,
  )
  .refine(
    (value) => value.slice(value.indexOf(",") + 1).length % 4 === 0,
    "Invalid base64 image data",
  )
  .refine((value) => {
    const base64 = value.slice(value.indexOf(",") + 1);
    const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
    return (base64.length * 3) / 4 - padding <= 10 * 1024 * 1024;
  }, "Image exceeds 10MB");

const generateImageRequestSchema = z
  .object({
    prompt: z.string().min(1),
    model: z.string().optional(),
    connectionId: z.string().min(1).optional(),
    inputImages: z.array(imageDataUrlSchema).max(16).optional(),
  })
  .loose();

const imageClientErrorCodes = new Set([
  "invalid_input",
  "invalid_output",
  "unsupported_option",
  "unsupported_format",
  "model_not_found",
  "provider_not_found",
  "no_output",
  "invalid_gif_size",
  "input_fetch_error",
  "sync_not_supported",
]);

const generateVideoRequestSchema = z
  .object({
    prompt: z.string(),
    model: z.string().optional(),
    duration: z.number().int().min(1).max(600).optional(),
    resolution: z.string().optional(),
    aspectRatio: z.string().optional(),
    enableAudio: z.boolean().optional(),
    providerOptions: z.record(z.string(), z.unknown()).optional(),
    inputImages: z.array(z.string()).max(50).optional(),
    inputVideo: z.string().url().optional(),
    keyframes: z
      .array(
        z.object({
          frame: z.number().min(0),
          image: imageDataUrlSchema,
        }),
      )
      .max(5)
      .optional(),
  })
  .superRefine((payload, context) => {
    if (!getVideoAddon(payload.model)) {
      if (!payload.prompt.trim())
        context.addIssue({
          code: "custom",
          path: ["prompt"],
          message: "Prompt is required.",
        });
      for (const [index, image] of (payload.inputImages ?? []).entries()) {
        const result = imageDataUrlSchema.safeParse(image);
        if (!result.success)
          context.addIssue({
            code: "custom",
            path: ["inputImages", index],
            message: "Use a valid image data URL (up to 10MB).",
          });
      }
      if (
        payload.duration !== undefined &&
        (payload.duration < 3 || payload.duration > 30)
      )
        context.addIssue({
          code: "custom",
          path: ["duration"],
          message: "Duration must be 3–30 seconds.",
        });
    }
    if (
      (payload.inputImages?.length ?? 0) + (payload.keyframes?.length ?? 0) >
      (getVideoAddon(payload.model) ? 50 : 3)
    ) {
      context.addIssue({
        code: "custom",
        message: "At most three video input images are allowed.",
      });
    }
  });

export async function registerGenerateRoutes(
  app: FastifyInstance,
  options: {
    auth: RequestAuthenticator;
    jobService?: JobService;
    uploadService: UploadService;
    viewerService: ViewerService;
  },
) {
  app.post(
    "/api/agent/generate-image",
    { bodyLimit: 50 * 1024 * 1024 },
    async (request, reply) => {
      const user = await requireAuth(options.auth, request, reply);
      if (!user) return reply;

      let payload: z.infer<typeof generateImageRequestSchema> &
        z.infer<typeof canonicalImageRequestSchema>;
      try {
        const body =
          typeof request.body === "object" &&
          request.body !== null &&
          !Array.isArray(request.body)
            ? (request.body as Record<string, unknown>)
            : {};
        const input = generateImageRequestSchema.parse(body);
        const {
          prompt,
          connectionId,
          model = getDefaultImageModelId(),
          ...rawOptions
        } = input;
        payload = {
          prompt,
          model,
          connectionId,
          ...canonicalImageRequestSchema.parse(rawOptions),
        };
      } catch (error) {
        return sendDomainError(reply, 400, {
          code: "invalid_request",
          message:
            error instanceof z.ZodError
              ? error.issues.map((issue) => issue.message).join("; ")
              : "Invalid request body.",
        });
      }

      const model = payload.model ?? getDefaultImageModelId();
      if (!model)
        return reply.code(400).send({
          error: {
            code: "model_not_found",
            message: "No image generation model is configured.",
          },
        });

      try {
        await options.viewerService.ensureViewer(user);

        const { connectionId, ...requestOptions } = payload;
        const providerName = resolveImageProviderName(model, connectionId);
        const prepared = prepareCanonicalImageRequest(
          { ...requestOptions, model },
          { providerName },
        );
        const provider = prepared.provider;
        if (provider.createPrediction && provider.getPrediction) {
          if (!options.jobService) {
            return reply.code(503).send({
              error: {
                code: "service_unavailable",
                message: "Background image generation is not available.",
              },
            });
          }
          const viewer = await options.viewerService.ensureViewer(user);
          const job = await options.jobService.createJob(user, {
            workspaceId: viewer.workspace.id,
            jobType: "image_generation",
            payload: toImageJobPayload(prepared),
          });
          return reply.code(202).send({ jobId: job.id });
        }
        const result = await generatePreparedImage(prepared);

        // Download and persist through the configured upload service.
        const { signedUrl, assetId } = await downloadAndUpload(
          result.url,
          result.mimeType,
          payload.prompt,
          user,
          options,
        );

        return reply.code(200).send({
          url: signedUrl,
          assetId,
          prompt: payload.prompt,
          mimeType: result.mimeType,
          width: result.width,
          height: result.height,
        });
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Image generation failed.";
        const errorCode = applicationErrorCodeSchema.safeParse(
          (error as { code?: unknown })?.code,
        );

        if (message.includes("No provider registered")) {
          return sendDomainError(reply, 400, {
            code: "provider_not_configured",
            message: "Image generation is not available.",
          });
        }

        const invalidRequest = error instanceof z.ZodError;
        const statusCode =
          invalidRequest ||
          (errorCode.success && imageClientErrorCodes.has(errorCode.data))
            ? 400
            : 502;
        return sendDomainError(reply, statusCode, {
          code: invalidRequest
            ? "invalid_request"
            : errorCode.success
              ? errorCode.data
              : "provider_generation_failed",
          message,
        });
      }
    },
  );

  // ── POST /api/agent/generate-video ──────────────────────────
  app.post(
    "/api/agent/generate-video",
    { bodyLimit: 50 * 1024 * 1024 },
    async (request, reply) => {
      const user = await requireAuth(options.auth, request, reply);
      if (!user) return reply;

      let payload: z.infer<typeof generateVideoRequestSchema>;
      try {
        payload = generateVideoRequestSchema.parse(request.body);
      } catch {
        return sendDomainError(reply, 400, {
          code: "invalid_request",
          message: "Invalid request body.",
        });
      }

      if (!options.jobService) {
        return sendDomainError(reply, 503, {
          code: "service_unavailable",
          message:
            "Video generation is not available (job service not configured).",
        });
      }

      try {
        const prepared = prepareCanonicalVideoRequest(payload);
        const viewer = await options.viewerService.ensureViewer(user);
        const job = await options.jobService.createJob(user, {
          workspaceId: viewer.workspace.id,
          jobType: "video_generation",
          payload: toVideoJobPayload(prepared),
        });

        if (
          getVideoAddon(prepared.params.model) &&
          prepared.provider.createPrediction
        ) {
          return reply.code(202).send({ jobId: job.id });
        }

        // ── Poll until terminal state ──
        const POLL_INTERVAL = 3_000;
        const MAX_WAIT = 300_000; // 5 minutes

        const result = await pollJobUntilDone(
          options.jobService,
          job.id,
          POLL_INTERVAL,
          MAX_WAIT,
        );

        if ("error" in result) {
          return sendDomainError(reply, 502, {
            code: "generation_failed",
            message: result.error,
          });
        }

        return reply.code(200).send({
          url: result.signed_url,
          assetId: result.asset_id,
          prompt: payload.prompt,
          mimeType: result.mime_type,
          width: result.width,
          height: result.height,
          durationSeconds: result.duration_seconds,
        });
      } catch (error) {
        if (error instanceof JobServiceError) {
          return sendDomainError(reply, error.statusCode, {
            code: error.code,
            message: error.message,
          });
        }

        const message =
          error instanceof Error ? error.message : "Video generation failed.";

        const status =
          error instanceof GenerationError &&
          imageClientErrorCodes.has(error.code)
            ? 400
            : 502;
        return sendDomainError(reply, status, {
          code: "generation_failed",
          message,
        });
      }
    },
  );
}

// ── Job polling helper ──────────────────────────────────────

type VideoJobResult = {
  signed_url: string;
  asset_id: string;
  width: number;
  height: number;
  duration_seconds: number;
  mime_type: string;
};

type PollResult = VideoJobResult | { error: string };

async function pollJobUntilDone(
  jobService: JobService,
  jobId: string,
  pollInterval: number,
  maxWait: number,
): Promise<PollResult> {
  const start = Date.now();

  while (Date.now() - start < maxWait) {
    await delay(pollInterval);

    const current = await jobService.getJobAdmin(jobId);

    if (current.status === "succeeded" && current.result) {
      const r = current.result as Record<string, unknown>;
      return {
        signed_url: (r.signed_url as string) ?? "",
        asset_id: (r.asset_id as string) ?? "",
        width: (r.width as number) ?? 0,
        height: (r.height as number) ?? 0,
        duration_seconds: (r.duration_seconds as number) ?? 0,
        mime_type: (r.mime_type as string) ?? "video/mp4",
      };
    }

    if (current.status === "dead_letter" || current.status === "canceled") {
      return { error: current.error_message ?? `Job ${current.status}` };
    }

    if (
      current.status === "failed" &&
      current.attempt_count >= current.max_attempts
    ) {
      return {
        error: current.error_message ?? "Job failed after max retries",
      };
    }
  }

  return { error: `Job timed out after ${maxWait / 1000}s` };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ── Image download + upload helper ──────────────────────────

async function downloadAndUpload(
  sourceUrl: string,
  mimeType: string,
  prompt: string,
  user: AuthenticatedUser,
  deps: { uploadService: UploadService; viewerService: ViewerService },
): Promise<{ signedUrl: string; assetId: string }> {
  const buffer = await downloadImageBuffer(
    sourceUrl,
    "Failed to download generated image",
  ).catch((error) => {
    throw Object.assign(
      new Error(
        `图片下载失败：${error instanceof Error ? error.message : String(error)}`,
      ),
      { code: "image_download_failed" },
    );
  });

  const ext =
    mimeType === "image/svg+xml"
      ? "svg"
      : mimeType === "image/gif"
        ? "gif"
        : mimeType === "image/webp"
          ? "webp"
          : mimeType === "image/jpeg"
            ? "jpg"
            : "png";
  const slug =
    prompt
      .slice(0, 40)
      .replace(/[^a-zA-Z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "untitled";
  const fileName = `gen-${slug}-${Date.now()}.${ext}`;

  const viewer = await deps.viewerService.ensureViewer(user);

  const result = await deps.uploadService
    .uploadFile(user, {
      bucket: "project-assets",
      fileName,
      fileBuffer: buffer,
      mimeType,
      workspaceId: viewer.workspace.id,
    })
    .catch((error) => {
      throw Object.assign(
        new Error(
          `图片存储失败：${error instanceof Error ? error.message : String(error)}`,
        ),
        { code: "storage_upload_failed" },
      );
    });

  return { signedUrl: result.url, assetId: result.asset.id };
}
