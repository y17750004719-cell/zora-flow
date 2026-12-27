import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type {
  CanvasVisibleBounds,
  ImageGenerationPreference,
  MediaPlacementContext,
  VideoGenerationPreference,
} from "@zora/shared";
import type { AuthenticatedUser, LocalClient } from "../database/user.js";
import { getAvailableVideoModels } from "../generation/providers/registry.js";
import {
  prepareCanonicalVideoRequest,
  toVideoJobPayload,
} from "../generation/video-request-service.js";
import {
  imageGenerationDetails,
  mediaDetails,
  videoGenerationDetails,
} from "./media-generation-details.js";
import {
  resolveImageRequestWithMetadata,
  resolveVideoRequestWithMetadata,
} from "./media-preference-merge.js";

import {
  type JobService,
  JobServiceError,
} from "../features/jobs/job-service.js";
import type { UploadService } from "../features/uploads/upload-service.js";
import {
  prepareCanonicalImageRequest,
  toImageJobPayload,
} from "../generation/image-request-service.js";
import { downloadImageBuffer } from "../generation/utils.js";
import { structuredLogger } from "../utils/structured-logger.js";
import type {
  PersistImageFn,
  SubmitImageJobFn,
} from "./tools/image-generate.js";
import type { SubmitVideoJobFn } from "./tools/video-generate.js";

export type MediaRun = {
  runId: string;
  imageGenerationPreference?: ImageGenerationPreference | undefined;
  mentionedImageModels?: readonly string[] | undefined;
  videoGenerationPreference?: VideoGenerationPreference | undefined;
  signal: AbortSignal;
  accessToken?: string;
  userId?: string;
  canvasId?: string;
  canvasVisibleBounds?: CanvasVisibleBounds | undefined;
  sessionId?: string;
};

function buildPlacementContext(
  run: MediaRun,
  referenceAssetIds: string[] = [],
): MediaPlacementContext | undefined {
  if (!run.canvasId) return undefined;
  const refs = [
    ...new Set(referenceAssetIds.filter((id) => id.trim() && id.length <= 200)),
  ].slice(0, 32);
  return {
    run_id: run.runId,
    ...(refs.length ? { reference_asset_ids: refs } : {}),
    ...(run.canvasVisibleBounds
      ? { visible_bounds: run.canvasVisibleBounds }
      : {}),
  };
}

export type MediaTaskAdapter = {
  submitImageJob?: SubmitImageJobFn;
  submitVideoJob?: SubmitVideoJobFn;
  persistImage?: PersistImageFn;
  dispose?: () => void;
};
export type MediaTaskAdapterFactory = (run: MediaRun) => MediaTaskAdapter;

async function downloadGeneratedImage(sourceUrl: string, signal: AbortSignal) {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    try {
      return await downloadImageBuffer(
        sourceUrl,
        "Failed to download generated image",
        signal,
      );
    } catch (error) {
      signal.throwIfAborted();
      if (attempt === 2 || sourceUrl.startsWith("data:")) throw error;
      await delay(1000 * 2 ** attempt, undefined, { signal });
    }
  }
}

/** Per-run closures retain cancellation and idempotency without transport dependencies. */
export function createMediaTaskAdapterFactory(options: {
  createUserClient?: (accessToken: string) => LocalClient;
  jobService?: JobService;
  uploadService?: UploadService;
  onCanvasSync?: (canvasId: string, runId: string) => void;
}): MediaTaskAdapterFactory {
  return (run) => {
    // Build submitImageJob / submitVideoJob closures for async jobs via the local queue
    let submitImageJob: SubmitImageJobFn | undefined;
    let submitVideoJob: SubmitVideoJobFn | undefined;
    let dispose: (() => void) | undefined;
    if (
      options.jobService &&
      options.createUserClient &&
      run.accessToken &&
      run.userId
    ) {
      const jobSvc = options.jobService;
      const createClient = options.createUserClient;
      const accessToken = run.accessToken;
      const userId = run.userId;
      const canvasId = run.canvasId;
      const sessionId = run.sessionId;
      const runId = run.runId;
      const user: AuthenticatedUser = {
        id: userId,
        accessToken,
        email: "",
        userMetadata: {},
      };
      const jobIds = new Set<string>();
      const cancelJob = (jobId: string) =>
        jobSvc.cancelJob(user, jobId).catch((error: unknown) => {
          if (
            error instanceof JobServiceError &&
            [404, 409].includes(error.statusCode)
          )
            return;
          structuredLogger.warn("agent_media_job_cancel_failed", {
            runId,
            jobId,
            error,
          });
        });
      const cancelJobs = () => {
        for (const jobId of jobIds) void cancelJob(jobId);
        jobIds.clear();
      };
      dispose = () => run.signal.removeEventListener("abort", cancelJobs);

      const createJob = async (
        input: Parameters<JobService["createJob"]>[1],
      ) => {
        run.signal.throwIfAborted();
        const job = await jobSvc.createJob(user, input);
        if (run.signal.aborted) {
          await cancelJob(job.id);
          run.signal.throwIfAborted();
        }
        if (!jobIds.size)
          run.signal.addEventListener("abort", cancelJobs, { once: true });
        jobIds.add(job.id);
        return job;
      };

      submitImageJob = async (input, modelSource) => {
        const { referenceAssetIds, ...canonicalInput } = input;
        run.signal.throwIfAborted();
        const jobT0 = Date.now();
        const jobLap = (label: string, extra?: Record<string, unknown>) => {
          structuredLogger.info("agent_image_job_step", {
            label,
            elapsed_ms: Date.now() - jobT0,
            ...extra,
          });
        };

        // Look up personal workspace directly — the viewer is already
        // bootstrapped from the normal auth flow, so we skip ensureViewer
        // to avoid its strict email validation on the profile schema.
        const client = createClient(accessToken) as LocalClient;
        const { data: ws } = await client
          .from("workspaces")
          .select("id")
          .eq("type", "personal")
          .eq("owner_user_id", userId)
          .limit(1)
          .single();
        if (!ws?.id) throw new Error("No personal workspace found");

        const workspaceId = ws.id;

        const preference = run.imageGenerationPreference;
        const selection = resolveImageRequestWithMetadata(
          canonicalInput,
          preference,
          run.mentionedImageModels,
        );
        const prepared = prepareCanonicalImageRequest(selection.request);
        const generationDetails = {
          ...imageGenerationDetails(
            mediaDetails(
              "image",
              modelSource ?? selection.modelSource,
              prepared.model,
              canonicalInput,
            ),
            preference,
            prepared,
          ),
          submission: "queued" as const,
        };
        const generationInput = toImageJobPayload(prepared);
        const idempotencyKey = `${runId}:${createHash("sha256").update(JSON.stringify(generationInput)).digest("hex")}`;
        const placement = buildPlacementContext(run, referenceAssetIds);

        const job = await createJob({
          idempotencyKey,
          workspaceId,
          ...(canvasId ? { canvasId } : {}),
          ...(sessionId ? { sessionId } : {}),
          jobType: "image_generation",
          payload: toImageJobPayload(prepared, {
            ...(input.title ? { title: input.title } : {}),
            ...(placement ? { placement } : {}),
          }),
        });
        jobLap("job_created", {
          jobId: job.id,
          sessionId,
          runId,
        });

        // Let the queued worker continue after the chat tool hands control back.
        const POLL_INTERVAL = 2000;
        const MAX_WAIT = 60_000;
        const start = Date.now();
        let pollCount = 0;

        while (Date.now() - start < MAX_WAIT) {
          await delay(POLL_INTERVAL, undefined, { signal: run.signal });
          pollCount++;

          if (run.signal.aborted) {
            throw new Error("Run was canceled");
          }

          const current = await jobSvc
            .getJobAdmin(job.id)
            .catch(() => undefined);
          run.signal.throwIfAborted();
          // The job may still finish even if chat loses access to its status.
          if (!current) {
            jobLap("job_poll_done", {
              pollCount,
              status: "status_unavailable",
            });
            jobIds.delete(job.id);
            return { jobId: job.id, generationDetails, pending: true };
          }

          if (current.status === "succeeded") jobIds.delete(job.id);
          if (current.status === "succeeded" && current.result) {
            const result = current.result as {
              signed_url?: string;
              object_path?: string;
              width?: number;
              height?: number;
              mime_type?: string;
              canvas_node_id?: string;
              canvas_insert_error?: string;
              asset_id?: string;
            };
            jobLap("job_poll_done", { pollCount, status: "succeeded" });

            return {
              generationDetails,
              jobId: job.id,
              ...(result.canvas_node_id
                ? { canvasNodeId: result.canvas_node_id }
                : {}),
              ...(result.canvas_insert_error
                ? { canvasInsertError: result.canvas_insert_error }
                : {}),
              ...(result.asset_id != null ? { assetId: result.asset_id } : {}),
              imageUrl: result.signed_url ?? "",
              width: result.width ?? 1024,
              height: result.height ?? 1024,
              mimeType: result.mime_type ?? "image/png",
            };
          }

          if (
            current.status === "dead_letter" ||
            current.status === "canceled"
          ) {
            jobIds.delete(job.id);
            jobLap("job_poll_done", { pollCount, status: current.status });
            return {
              generationDetails,
              jobId: job.id,
              error: current.error_message ?? `Job ${current.status}`,
            };
          }

          // "failed" with attempts exhausted
          if (
            current.status === "failed" &&
            (current.job_type === "image_generation" ||
              current.attempt_count >= current.max_attempts)
          ) {
            jobLap("job_poll_done", {
              pollCount,
              status: "failed_max_retries",
            });
            jobIds.delete(job.id);
            return {
              generationDetails,
              jobId: job.id,
              error: current.error_message ?? "Job failed after max retries",
            };
          }
        }

        jobLap("job_poll_done", { pollCount, status: "background" });
        jobIds.delete(job.id);
        return {
          generationDetails,
          jobId: job.id,
          pending: true,
        };
      };

      submitVideoJob = async (input, modelSource) => {
        const { referenceAssetIds, ...canonicalInput } = input;
        run.signal.throwIfAborted();
        const jobT0 = Date.now();
        const jobLap = (label: string, extra?: Record<string, unknown>) => {
          structuredLogger.info("agent_video_job_step", {
            label,
            elapsed_ms: Date.now() - jobT0,
            ...extra,
          });
        };

        const client = createClient(accessToken) as LocalClient;
        const { data: ws } = await client
          .from("workspaces")
          .select("id")
          .eq("type", "personal")
          .eq("owner_user_id", userId)
          .limit(1)
          .single();
        if (!ws?.id) throw new Error("No personal workspace found");

        const workspaceId = ws.id;

        run.signal.throwIfAborted();
        const preference = run.videoGenerationPreference;
        const models = getAvailableVideoModels();
        const selection = resolveVideoRequestWithMetadata(
          canonicalInput,
          preference,
          models,
        );
        const prepared = prepareCanonicalVideoRequest(
          selection.request,
          models,
        );
        const generationDetails = {
          ...videoGenerationDetails(
            mediaDetails(
              "video",
              modelSource ?? selection.modelSource,
              prepared.params.model,
              prepared.params,
            ),
            prepared.params.model,
            preference,
            prepared.params,
            models.find(({ id }) => id === prepared.params.model),
          ),
          submission: "queued" as const,
        };
        const placement = buildPlacementContext(run, referenceAssetIds);
        const job = await createJob({
          workspaceId,
          ...(canvasId ? { canvasId } : {}),
          ...(sessionId ? { sessionId } : {}),
          jobType: "video_generation",
          payload: toVideoJobPayload(prepared, {
            ...(input.title ? { title: input.title } : {}),
            ...(placement ? { placement } : {}),
          }),
        });
        jobLap("job_created", {
          jobId: job.id,
          sessionId,
          runId,
        });

        // Poll until terminal state — video generation is slower.
        // Google Vertex Veo can take 300-500s; 600s gives enough headroom
        // to avoid poll timeout while worker is still processing.
        const POLL_INTERVAL = 3000;
        const MAX_WAIT = 600_000; // 10 minutes
        const start = Date.now();
        let pollCount = 0;

        while (Date.now() - start < MAX_WAIT) {
          await delay(POLL_INTERVAL, undefined, { signal: run.signal });
          pollCount++;

          if (run.signal.aborted) {
            throw new Error("Run was canceled");
          }

          const current = await jobSvc
            .getJobAdmin(job.id)
            .catch(() => undefined);
          run.signal.throwIfAborted();
          // The job may still finish even if chat loses access to its status.
          if (!current) {
            jobLap("job_poll_done", {
              pollCount,
              status: "status_unavailable",
            });
            return { jobId: job.id, generationDetails, pending: true };
          }

          if (current.status === "succeeded") jobIds.delete(job.id);
          if (current.status === "succeeded" && current.result) {
            const result = current.result as {
              signed_url?: string;
              duration_seconds?: number;
              provider_metadata?: Record<string, unknown>;
              canvas_node_id?: string;
              canvas_insert_error?: string;
              asset_id?: string;
              width?: number;
              height?: number;
              mime_type?: string;
            };
            jobLap("job_poll_done", { pollCount, status: "succeeded" });

            if (canvasId && result.canvas_node_id)
              options.onCanvasSync?.(canvasId, runId);

            return {
              generationDetails,
              jobId: job.id,
              ...(result.asset_id ? { assetId: result.asset_id } : {}),
              ...(result.canvas_node_id
                ? { canvasNodeId: result.canvas_node_id }
                : {}),
              ...(result.canvas_insert_error
                ? { canvasInsertError: result.canvas_insert_error }
                : {}),
              ...(result.provider_metadata
                ? { providerMetadata: result.provider_metadata }
                : {}),
              videoUrl: result.signed_url ?? "",
              width: result.width ?? 1280,
              height: result.height ?? 720,
              mimeType: result.mime_type ?? "video/mp4",
              ...(result.duration_seconds != null
                ? { durationSeconds: result.duration_seconds }
                : {}),
            };
          }

          if (
            current.status === "dead_letter" ||
            current.status === "canceled"
          ) {
            jobIds.delete(job.id);
            jobLap("job_poll_done", { pollCount, status: current.status });
            return {
              generationDetails,
              jobId: job.id,
              error: current.error_message ?? `Job ${current.status}`,
            };
          }

          if (
            current.status === "failed" &&
            current.attempt_count >= current.max_attempts
          ) {
            jobLap("job_poll_done", {
              pollCount,
              status: "failed_max_retries",
            });
            jobIds.delete(job.id);
            return {
              generationDetails,
              jobId: job.id,
              error: current.error_message ?? "Job failed after max retries",
            };
          }
        }

        jobLap("job_poll_done", { pollCount, status: "timeout" });
        return {
          generationDetails,
          jobId: job.id,
          pending: true,
          error: `Job timed out after ${MAX_WAIT / 1000}s`,
        };
      };
    }

    // Build persistImage closure using the local data client.
    // Client creation is deferred into the closure so it only runs
    // when an image is actually generated (avoids throwing in tests
    // without persistence configured).
    let persistImage:
      | ((
          url: string,
          mime: string,
          prompt: string,
          maxFileSize?: 26214400,
        ) => Promise<{ url: string; assetId: string }>)
      | undefined;
    if (options.createUserClient && run.accessToken) {
      const createClient = options.createUserClient;
      const accessToken = run.accessToken;
      persistImage = async (sourceUrl, mimeType, prompt, maxFileSize) => {
        const client = createClient(accessToken) as LocalClient;
        const buffer = await downloadGeneratedImage(sourceUrl, run.signal);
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
        const slug = prompt
          .slice(0, 40)
          .replace(/[^a-zA-Z0-9]+/g, "-")
          .replace(/^-|-$/g, "");
        const fileName = `gen-${slug}-${Date.now()}.${ext}`;

        let workspaceId: string | undefined;
        if (run.canvasId) {
          const { data: canvas } = await client
            .from("canvases")
            .select("projects!inner(workspace_id)")
            .eq("id", run.canvasId)
            .maybeSingle();
          workspaceId = (
            canvas as { projects?: { workspace_id?: string } } | null
          )?.projects?.workspace_id;
        }
        if (!workspaceId && run.userId) {
          const { data: ws } = await client
            .from("workspaces")
            .select("id")
            .eq("type", "personal")
            .eq("owner_user_id", run.userId)
            .limit(1)
            .maybeSingle();
          workspaceId = ws?.id;
        }
        if (!workspaceId)
          throw new Error("No workspace found for generated image");
        if (!options.uploadService) {
          throw new Error(
            "Upload service is unavailable for generated image persistence",
          );
        }
        run.signal.throwIfAborted();
        const persisted = await options.uploadService.uploadFile(
          {
            id: run.userId ?? "",
            accessToken,
            email: "",
            userMetadata: {},
          },
          {
            bucket: "project-assets",
            fileName,
            fileBuffer: buffer,
            mimeType,
            ...(maxFileSize ? { maxFileSize } : {}),
            workspaceId,
          },
        );

        return { url: persisted.url, assetId: persisted.asset.id };
      };
    }

    return {
      ...(submitImageJob ? { submitImageJob } : {}),
      ...(submitVideoJob ? { submitVideoJob } : {}),
      ...(persistImage ? { persistImage } : {}),
      ...(dispose ? { dispose } : {}),
    };
  };
}
