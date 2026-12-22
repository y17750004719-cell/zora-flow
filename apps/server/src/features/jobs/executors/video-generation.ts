import type { MediaPlacementContext } from "@zora/shared";
import {
  GenerationError,
  extractProviderErrorStatus,
  invokeProvider,
  isDeterministicProviderRejection,
  providerRouteNotFound,
} from "../../../generation/utils.js";
import { generateVideo } from "../../../generation/video-generation.js";
import {
  fromVideoJobPayload,
  prepareCanonicalVideoRequest,
} from "../../../generation/video-request-service.js";
import {
  localAssetPath,
  writeClaimedAsset,
} from "../../../storage/local-assets.js";
import { structuredLogger } from "../../../utils/structured-logger.js";
import { insertGeneratedMedia } from "../../canvas/generated-media-writer.js";
import { localAssetUrl } from "../../uploads/upload-service.js";
import { type ExecutorContext, registerExecutor } from "../job-executor.js";
import {
  RemoteDownloadError,
  openRemoteAsset,
} from "../safe-image-download.js";
import {
  readMp4FileMetadata,
  readMp4Metadata,
  resolveAsyncVideo,
} from "./async-video.js";
import {
  executorHeartbeat,
  findGeneratedAsset,
  restoreExecutorMedia,
  retryTransientDownload,
  writeGeneratedBuffer,
} from "./executor-shared.js";
import { remoteCancellation } from "./remote-cancellation.js";

registerExecutor(
  "video_generation",
  async (jobId, _rawPayload, ctx: ExecutorContext) => {
    const t0 = Date.now();

    const admin = ctx.getAdminClient();
    const cancellation = ctx.beginSubmission
      ? remoteCancellation(admin, jobId)
      : undefined;
    const { data: jobRow } = await admin
      .from("background_jobs")
      .select(
        "created_by, workspace_id, canvas_id, session_id, payload, attempt_count, vendor_prediction_id, vendor_name, vendor_prediction_created_at, generation_started_at, vendor_output, vendor_prediction_context, vendor_recovery_key",
      )
      .eq("id", jobId)
      .single();

    if (!jobRow) throw new Error(`Job ${jobId} not found in database`);

    // Build log tag with traceability context: jobId + sessionId (if available)
    const sessionShort =
      (jobRow.session_id as string)?.slice(0, 8) ?? "no-session";
    const tag = `[video-job:${jobId.slice(0, 8)} session:${sessionShort}]`;
    const lap = (label: string) =>
      structuredLogger.info("video_job_step", {
        jobId,
        sessionId: jobRow.session_id,
        label,
        elapsedMs: Date.now() - t0,
      });
    lap("db_fetch");

    const payload = (jobRow.payload ?? {}) as {
      node_id?: string;
      placement?: MediaPlacementContext;
      prompt: string;
      title?: string;
      model?: string;
      duration?: number;
      resolution?: string;
      aspect_ratio?: string;
      input_images?: string[];
      input_video?: string;
      enable_audio?: boolean;
      provider_options?: Record<string, unknown>;
    };

    if (payload.input_images?.length) {
      payload.input_images = await restoreExecutorMedia(
        ctx,
        payload.input_images,
      );
    }
    if (payload.input_video) {
      payload.input_video = await restoreExecutorMedia(
        ctx,
        payload.input_video,
      );
    }
    if (payload.provider_options)
      payload.provider_options = await restoreExecutorMedia(
        ctx,
        payload.provider_options,
      );
    if (typeof payload.prompt !== "string")
      throw new Error(`Job ${jobId} has no prompt in payload`);

    const createdBy: string | null = jobRow.created_by ?? null;
    const workspaceId: string = jobRow.workspace_id ?? jobId;

    const { params, provider, providerName } = prepareCanonicalVideoRequest(
      fromVideoJobPayload(payload),
      undefined,
      (jobRow.vendor_name as string | null) ?? undefined,
    );
    const providerConnection = ctx.env.providerConnections?.find(
      (connection) =>
        `${connection.providerId}/${connection.connectionId}` === providerName,
    );
    if (ctx.signal) params.signal = ctx.signal;
    const { model } = params;
    const stagePath = `${workspaceId}/generated/${jobId}.mp4`;
    const stagedOutput = "zora:staged-video";
    const persist = async (fields: Record<string, unknown>) => {
      if (fields.generation_started_at && ctx.beginSubmission) {
        await ctx.beginSubmission(
          providerName,
          provider.recoveryKey,
          Boolean(provider.cancelPrediction),
        );
        return;
      }
      const output = fields.vendor_output as { url?: string } | undefined;
      if (output?.url?.startsWith("data:video/")) {
        if (ctx.assetStorage) {
          const bytes = Buffer.from(
            output.url.slice(output.url.indexOf(",") + 1),
            "base64",
          );
          await ctx.assetStorage.write("project-assets", stagePath, bytes);
          fields.vendor_output = { ...output, url: stagedOutput };
        } else {
          fields.vendor_output = null;
        }
      }
      const { error } = await admin
        .from("background_jobs")
        .update(fields)
        .eq("id", jobId);
      if (error)
        throw Object.assign(
          new Error(`Failed to save video task state: ${error.message}`),
          { code: "job_state_persist_failed" },
        );
    };

    // Renew VT every 120s (roughly half of the 300s video queue VT) to prevent
    // the message from becoming visible during long video generation.
    const VIDEO_VT_SECONDS = 300;
    const heartbeatTimer = executorHeartbeat(ctx, VIDEO_VT_SECONDS, 120_000);

    try {
      lap("replicate_call_start");
      if (
        (!provider.createPrediction || !provider.getPrediction) &&
        ctx.beginSubmission
      ) {
        if (jobRow.generation_started_at || Number(jobRow.attempt_count) > 1)
          throw new GenerationError(
            providerName,
            "provider_recovery_unavailable",
            "此供应商没有可恢复的视频任务编号，请核对远端记录。",
          );
        await ctx.beginSubmission(
          providerName,
          provider.recoveryKey,
          Boolean(provider.cancelPrediction),
        );
      }
      let generated =
        provider.createPrediction && provider.getPrediction
          ? await resolveAsyncVideo(
              provider,
              params,
              jobRow,
              persist,
              cancellation,
            )
          : await invokeProvider(ctx.signal, () =>
              generateVideo(providerName, params),
            ).catch((error) => {
              const status = extractProviderErrorStatus(error);
              if (
                status !== undefined &&
                isDeterministicProviderRejection(status)
              )
                throw new GenerationError(
                  providerName,
                  "provider_generation_failed",
                  status === 404
                    ? providerRouteNotFound
                    : error instanceof Error
                      ? error.message
                      : String(error),
                  { cause: error, statusCode: status },
                );
              if (
                [
                  "invalid_input",
                  "model_not_found",
                  "provider_not_found",
                  "safety_filter",
                ].includes(String((error as { code?: string }).code ?? ""))
              )
                throw error;
              throw new GenerationError(
                providerName,
                "provider_recovery_unavailable",
                `同步视频请求结果未知，任务可能已受理并扣费。请核对供应商记录，避免自动重试。${error instanceof Error ? ` ${error.message}` : ""}`,
              );
            });
      lap("replicate_call_done");

      const ext = generated.mimeType === "video/webm" ? "webm" : "mp4";
      const objectPath = `${workspaceId}/generated/${jobId}.${ext}`;
      let bytes = 0;
      let buffer: Buffer | undefined;
      if (generated.url === stagedOutput) {
        if (!ctx.assetStorage) throw new Error("Video staging is unavailable.");
        buffer = await ctx.assetStorage.read("project-assets", stagePath);
      } else if (generated.url.startsWith("data:")) {
        const commaIdx = generated.url.indexOf(",");
        if (commaIdx === -1)
          throw new Error("Invalid data URI: no comma separator");
        buffer = Buffer.from(generated.url.slice(commaIdx + 1), "base64");
      } else {
        const totalTimeoutMs = 600_000;
        bytes = await retryTransientDownload(
          async (attempt) => {
            let signal = ctx.signal;
            let response: Response;
            if (provider.downloadPrediction) {
              const timeout = AbortSignal.timeout(totalTimeoutMs);
              signal = ctx.signal
                ? AbortSignal.any([ctx.signal, timeout])
                : timeout;
              try {
                response = await provider.downloadPrediction(
                  generated.url,
                  signal,
                );
                signal.throwIfAborted();
              } catch (error) {
                ctx.signal?.throwIfAborted();
                if (timeout.aborted)
                  throw new RemoteDownloadError(
                    "download_total_timeout",
                    "远端视频下载超过总时长上限。",
                    { cause: error },
                  );
                throw error;
              }
            } else {
              response = await (ctx.openRemoteAsset ?? openRemoteAsset)(
                generated.url,
                {
                  proxy: providerConnection?.proxy,
                  ...(signal ? { signal } : {}),
                  headersTimeoutMs: 30_000,
                  idleTimeoutMs: 60_000,
                  totalTimeoutMs,
                  logContext: { jobId, jobType: "video_generation", attempt },
                },
              );
            }
            if (!response.ok) {
              void response.body?.cancel().catch(() => {});
              if (
                [401, 403, 404, 410].includes(response.status) &&
                jobRow.vendor_prediction_id
              )
                await persist({ vendor_output: null });
              throw Object.assign(
                new Error(
                  `Failed to download video: ${response.status} ${response.statusText}`,
                ),
                { statusCode: response.status },
              );
            }
            if (
              Number(response.headers.get("content-length")) >
              500 * 1024 * 1024
            ) {
              void response.body?.cancel().catch(() => {});
              throw new RemoteDownloadError(
                "download_too_large",
                "Video download exceeds 500MB",
              );
            }
            if (!response.body)
              throw new Error("Video download returned no body");
            return writeClaimedAsset(
              admin.database,
              "project-assets",
              objectPath,
              boundedVideoDownload(response.body, signal),
              signal,
            );
          },
          ctx.signal,
          { logContext: { jobId, jobType: "video_generation" } },
        );
      }
      if (buffer) {
        bytes = buffer.length;
        generated = { ...generated, ...readMp4Metadata(buffer) };
      } else {
        const filePath = localAssetPath(
          ctx.env.localStorageRoot,
          "project-assets",
          objectPath,
        );
        generated = { ...generated, ...readMp4FileMetadata(filePath) };
      }
      if (provider.createPrediction)
        await persist({ download_completed_at: new Date().toISOString() });
      await cancellation?.observe("succeeded");
      lap("video_download_done");

      if (buffer) {
        await writeGeneratedBuffer(ctx, objectPath, buffer);
      }
      lap("storage_upload_done");

      const { data: existingAsset, error: lookupError } =
        await findGeneratedAsset(admin, objectPath);
      if (lookupError)
        throw new Error(
          `Failed to look up video asset: ${lookupError.message}`,
        );
      let assetId = existingAsset?.id as string | undefined;
      if (!assetId) {
        const { data: assetRow, error: assetError } = await admin
          .from("asset_objects")
          .insert({
            workspace_id: workspaceId,
            bucket: "project-assets",
            object_path: objectPath,
            mime_type: generated.mimeType ?? "video/mp4",
            byte_size: bytes,
            ...(createdBy ? { created_by: createdBy } : {}),
          })
          .select("id")
          .single();

        if (assetError || !assetRow) {
          throw new Error(
            `Failed to create asset record: ${assetError?.message ?? "unknown error"}`,
          );
        }

        assetId = assetRow.id as string;
      }
      lap("asset_record_done");

      const signedUrl = localAssetUrl(
        `http://localhost:${ctx.env.port}`,
        assetId,
      );

      lap("total");
      const mediaResult = {
        asset_id: assetId,
        signed_url: signedUrl,
        object_path: objectPath,
        width: generated.width,
        height: generated.height,
        ...(generated.durationSeconds !== undefined
          ? { duration_seconds: generated.durationSeconds }
          : {}),
        mime_type: generated.mimeType ?? "video/mp4",
        ...(generated.providerMetadata
          ? { provider_metadata: generated.providerMetadata }
          : {}),
      };
      const placement =
        jobRow.canvas_id && !payload.node_id
          ? await insertGeneratedMedia(
              admin,
              jobRow.canvas_id,
              jobId,
              mediaResult,
              payload,
            )
          : {};
      return { ...mediaResult, ...placement };
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      const wrapped = new Error(
        `Video generation failed for model ${model}: ${detail}`,
      );
      // Preserve the original error code so the worker can distinguish
      // non-retryable errors (e.g. invalid_input) from transient failures.
      (wrapped as Error & { code?: string }).code =
        (err as { code?: string })?.code ?? "executor_error";
      throw wrapped;
    } finally {
      clearInterval(heartbeatTimer);
    }
  },
);

async function* boundedVideoDownload(
  body: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
) {
  const reader = body.getReader();
  const cancel = () => {
    void reader.cancel().catch(() => {
      // A failed remote stream already reported its failure.
      structuredLogger.debug("video_download_stream_cancel_failed");
    });
  };
  signal?.addEventListener("abort", cancel, { once: true });
  let bytes = 0;
  try {
    signal?.throwIfAborted();
    while (true) {
      const { value, done } = await reader.read();
      signal?.throwIfAborted();
      if (done) return;
      bytes += value.length;
      if (bytes > 500 * 1024 * 1024)
        throw new RemoteDownloadError(
          "download_too_large",
          "Video download exceeds 500MB",
        );
      yield value;
    }
  } finally {
    signal?.removeEventListener("abort", cancel);
    cancel();
    reader.releaseLock();
  }
}
