import {
  storedImageToolRequestSchema,
  storedPhotoCraftFillSchema,
} from "@zora/shared";
import {
  PROVIDER_WAIT_MS,
  executorHeartbeat,
  pollProviderPrediction,
  predictionFields,
  restoreExecutorMedia,
  submissionFields,
} from "./executor-shared.js";

import { getImageAddon } from "../../../addons/registry.js";
import { fromImageJobPayload } from "../../../generation/image-request-service.js";
import {
  getDefaultImageModelId,
  resolveImageProviderName,
} from "../../../generation/providers/registry.js";
import type {
  AsyncImagePrediction,
  GeneratedImage,
  ImageGenerateParams,
} from "../../../generation/types.js";
import {
  getImageDimensions,
  getPredictionOutputUrl,
  invokeProvider,
} from "../../../generation/utils.js";
import { runWithOutboundProxy } from "../../../net/outbound-proxy.js";
import { structuredLogger } from "../../../utils/structured-logger.js";
import { restorePhotoCraftFillOutput } from "../../editors/photocraft-fill-image.js";
import {
  removePhotoCraftFillInputs,
  resolvePhotoCraftFillModel,
  writePhotoCraftFillResult,
} from "../../editors/photocraft-fill-service.js";
import { eraseProvider } from "../image-erase.js";
import { type ExecutorContext, registerExecutor } from "../job-executor.js";

import { remoteCancellation } from "./remote-cancellation.js";

import type { Database } from "@zora/shared";
import {
  IMAGE_VISIBILITY_TIMEOUT_SECONDS,
  ImageJobError,
  getMimeType,
  imageProviderRejection,
  isPersistedOutput,
  logImageQueryRetry,
  persistProviderOutput,
  providerImageFailure,
} from "./image-generation-shared.js";
import { runLayerDecompositionExecutor } from "./image-layer-decomposition.js";
type JobRow = Database["public"]["Tables"]["background_jobs"]["Row"];
type ImagePayload = Record<string, unknown> & {
  prompt?: string;
  model?: string;
  title?: string;
  node_id?: string;
  input_images?: string[];
};

import {
  downloadAndValidateGeneratedImage,
  storeAndPlaceGeneratedImage,
} from "./image-result-persistence.js";
import {
  prepareImageToolParams,
  preparePhotoCraftFillParams,
} from "./image-tool-preparation.js";

registerExecutor(
  "image_generation",
  async (jobId, _rawPayload, ctx: ExecutorContext) => {
    const t0 = Date.now();
    const admin = ctx.getAdminClient();
    const cancellation = ctx.beginSubmission
      ? remoteCancellation(admin, jobId)
      : undefined;
    const { data: jobRow, error: readError } = await admin
      .from("background_jobs")
      .select(
        "created_by, workspace_id, project_id, canvas_id, session_id, payload, attempt_count, vendor_prediction_id, vendor_name, vendor_prediction_created_at, generation_started_at, generation_completed_at, vendor_output",
      )
      .eq("id", jobId)
      .single();

    if (readError || !jobRow)
      throw new ImageJobError(
        "job_not_found",
        `Job ${jobId} not found in database`,
      );

    const lap = (label: string) =>
      structuredLogger.info("image_job_step", {
        jobId,
        sessionId: jobRow.session_id,
        label,
        elapsedMs: Date.now() - t0,
      });
    lap("db_fetch");

    const rawPayload = jobRow.payload;
    const payload = (
      rawPayload && typeof rawPayload === "object" && !Array.isArray(rawPayload)
        ? { ...rawPayload }
        : {}
    ) as Record<string, unknown> & {
      prompt?: string;
      model?: string;
      title?: string;
      node_id?: string;
      input_images?: string[];
    };
    if (payload.layer_decomposition !== undefined) {
      return runLayerDecompositionExecutor(
        jobId,
        ctx,
        admin,
        jobRow,
        payload,
        lap,
        cancellation,
      );
    }
    if (payload.input_images?.length) {
      payload.input_images = await restoreExecutorMedia(
        ctx,
        payload.input_images,
      );
    }
    const edit =
      jobRow.payload &&
      typeof jobRow.payload === "object" &&
      !Array.isArray(jobRow.payload) &&
      jobRow.payload.region_edit
        ? storedImageToolRequestSchema.parse(jobRow.payload.region_edit)
        : undefined;
    const editLabel = {
      cutout: "抠图",
      erase: "擦除",
      repaint: "重绘",
      expand: "扩图",
      upscale: "高清",
    }[edit?.operation ?? "erase"];
    const fill =
      payload.photocraft_fill === undefined
        ? undefined
        : storedPhotoCraftFillSchema.parse(payload.photocraft_fill);
    if (
      fill &&
      (edit ||
        jobRow.canvas_id !== null ||
        !jobRow.created_by ||
        jobRow.project_id !== (fill.projectId ?? null))
    )
      throw new ImageJobError("invalid_input", "PhotoCraft 填充任务归属无效。");
    if (!payload.prompt && !edit && !fill)
      throw new ImageJobError("invalid_input", `Job ${jobId} has no prompt`);

    const createdBy: string | null = jobRow.created_by ?? null;
    const workspaceId: string = jobRow.workspace_id ?? jobId;
    const fillModel = fill
      ? resolvePhotoCraftFillModel(ctx.env, fill, fill.referenceCount)
      : undefined;
    const model = fillModel?.model ?? payload.model ?? getDefaultImageModelId();
    if (fillModel && payload.model !== model)
      throw new ImageJobError(
        "invalid_input",
        "PhotoCraft 填充的模型连接不匹配。",
      );
    if (!model)
      throw new ImageJobError(
        "model_not_found",
        "No image generation model is configured.",
      );
    const providerName =
      (jobRow.vendor_name as string | null) ?? resolveImageProviderName(model);
    const providerConnection = ctx.env.providerConnections?.find(
      (connection) =>
        `${connection.providerId}/${connection.connectionId}` === providerName,
    );
    const editProvider = edit
      ? eraseProvider(ctx.env, edit.binding, edit.operation)
      : undefined;
    if (
      editProvider &&
      (model !== editProvider.model ||
        editProvider.provider.name !== providerName)
    ) {
      throw new ImageJobError(
        "invalid_input",
        `${editLabel}任务的模型连接不匹配。`,
      );
    }
    if (fillModel && fillModel.provider.name !== providerName)
      throw new ImageJobError(
        "invalid_input",
        "PhotoCraft 填充的模型连接不匹配。",
      );
    const toolProvider = fillModel ?? editProvider;
    const prepared = toolProvider
      ? {
          provider: toolProvider.provider,
          params: { model, prompt: "" } satisfies ImageGenerateParams,
        }
      : fromImageJobPayload({ ...payload, model }, { providerName });
    const provider = prepared.provider;
    let params: ImageGenerateParams = prepared.params;

    const heartbeatTimer = executorHeartbeat(
      ctx,
      IMAGE_VISIBILITY_TIMEOUT_SECONDS,
    );

    try {
      let generated = isPersistedOutput(jobRow.vendor_output)
        ? {
            url: jobRow.vendor_output.url,
            mimeType: jobRow.vendor_output.mime_type,
            width: jobRow.vendor_output.width,
            height: jobRow.vendor_output.height,
          }
        : undefined;
      let predictionId = (jobRow.vendor_prediction_id as string | null) ?? null;
      let submittedPrediction: AsyncImagePrediction | undefined;

      if (!generated && !predictionId) {
        if (jobRow.generation_started_at || jobRow.attempt_count > 1) {
          throw new ImageJobError(
            "provider_recovery_unavailable",
            edit
              ? `${editLabel}任务已中断，供应商状态未知。重新提交可能再次计费。`
              : "图片生成已中断，但供应商没有返回可恢复的任务编号。为避免重复提交，本任务已停止，请手动重新生成。",
          );
        }

        if (
          edit &&
          (!jobRow.project_id || !createdBy || !jobRow.workspace_id)
        ) {
          throw new ImageJobError(
            "invalid_input",
            `${editLabel}任务缺少项目或素材归属。`,
          );
        }
        const preparedTool = await prepareImageToolParams(
          admin,
          ctx,
          edit,
          editProvider,
          editLabel,
          workspaceId,
          createdBy,
          jobId,
          model,
          params,
        );
        params =
          fill && fillModel
            ? await preparePhotoCraftFillParams(
                ctx.env,
                fill,
                fillModel.caps,
                model,
              )
            : preparedTool.params;
        const region = preparedTool.region;

        ctx.signal?.throwIfAborted();
        if (ctx.signal) params.signal = ctx.signal;
        if (provider.preparePrediction && provider.createPrediction)
          params = await invokeProvider(ctx.signal, () =>
            runWithOutboundProxy(
              providerConnection?.proxy,
              () =>
                provider.preparePrediction?.(params) ?? Promise.resolve(params),
            ),
          );
        if (ctx.beginSubmission)
          await ctx.beginSubmission(
            providerName,
            undefined,
            Boolean(provider.cancelPrediction),
          );
        else {
          const start = admin
            .from("background_jobs")
            .update(submissionFields(providerName))
            .eq("id", jobId);
          const { error, data: claimed } =
            edit || fill
              ? await start
                  .is("generation_started_at", null)
                  .select("id")
                  .maybeSingle()
              : await start;
          if (error || ((edit || fill) && !claimed)) {
            throw new ImageJobError(
              "job_state_persist_failed",
              error
                ? `Failed to record image generation start: ${error.message}`
                : `${fill ? "填充" : editLabel}任务已在执行。`,
            );
          }
        }
        ctx.signal?.throwIfAborted();
        if (ctx.signal) params.signal = ctx.signal;

        const createPrediction = provider.createPrediction?.bind(provider);
        if (createPrediction && provider.getPrediction) {
          let prediction: AsyncImagePrediction;
          try {
            prediction = await invokeProvider(ctx.signal, () =>
              runWithOutboundProxy(providerConnection?.proxy, () =>
                createPrediction(params),
              ),
            );
          } catch (error) {
            const rejection = imageProviderRejection(error, model);
            if (rejection) throw rejection;
            throw new ImageJobError(
              "provider_submit_failed",
              `${region ? `${editLabel}供应商任务提交失败，重新提交可能再次计费` : "供应商任务提交失败"}：${error instanceof Error ? error.message : String(error)}`,
              { cause: error },
            );
          }
          predictionId = prediction.id;
          submittedPrediction = prediction;
          const { error: persistError } = await admin
            .from("background_jobs")
            .update(predictionFields(predictionId))
            .eq("id", jobId);
          if (persistError) {
            throw new ImageJobError(
              "job_state_persist_failed",
              `Failed to save provider task ID: ${persistError.message}`,
            );
          }
          lap("provider_prediction_created");
        } else {
          let result: GeneratedImage;
          try {
            result = await invokeProvider(ctx.signal, () =>
              runWithOutboundProxy(providerConnection?.proxy, () =>
                provider.generate(params),
              ),
            );
          } catch (error) {
            ctx.signal?.throwIfAborted();
            const rejection = imageProviderRejection(error, model);
            if (rejection) throw rejection;
            throw new ImageJobError(
              "provider_recovery_unavailable",
              `${region ? `${editLabel}同步` : "同步生图"}请求结果未知（${model}），任务可能已受理并扣费，请先核对供应商记录后再重新生成：${error instanceof Error ? error.message : String(error)}`,
              { cause: error },
            );
          }
          generated = result;
          if (!fill) await persistProviderOutput(admin, jobId, result);
        }
      }

      if (!generated && predictionId) {
        const pendingId = predictionId;
        const getPrediction = provider.getPrediction?.bind(provider);
        const cancelPrediction = provider.cancelPrediction?.bind(provider);
        if (!getPrediction) {
          throw new ImageJobError(
            "provider_recovery_unavailable",
            `Provider ${providerName} cannot resume prediction ${predictionId}`,
          );
        }
        const createdAt = Date.parse(
          (jobRow.vendor_prediction_created_at as string | null) ??
            (jobRow.generation_started_at as string | null) ??
            new Date().toISOString(),
        );
        const prediction = await pollProviderPrediction({
          deadline: createdAt + PROVIDER_WAIT_MS,
          query: () =>
            ctx.signal
              ? getPrediction(pendingId, ctx.signal)
              : getPrediction(pendingId),
          initial: submittedPrediction,
          signal: ctx.signal,
          cancel: cancelPrediction
            ? () => cancelPrediction(pendingId, ctx.signal)
            : undefined,
          cancellation,
          onQueryError(error, retry) {
            if (retry) {
              logImageQueryRetry(jobId, pendingId, error);
              return;
            }
            throw new ImageJobError(
              "provider_query_failed",
              `供应商任务查询失败：${error instanceof Error ? error.message : String(error)}`,
              { cause: error },
            );
          },
        });
        if (prediction?.status === "succeeded") {
          const url = getPredictionOutputUrl(prediction.output);
          if (!url) {
            throw new ImageJobError(
              "provider_generation_failed",
              "供应商返回成功状态，但没有返回图片地址。",
            );
          }
          const addon = getImageAddon(model);
          const dimensions = addon
            ? addon.imageDimensions(params)
            : getImageDimensions(params);
          generated = {
            url,
            mimeType: getMimeType(params.outputFormat, "image/png"),
            ...dimensions,
          };
          if (!fill) await persistProviderOutput(admin, jobId, generated);
        } else if (prediction) {
          throw providerImageFailure(
            "生图",
            prediction.status,
            prediction.error,
          );
        }

        if (!generated) {
          await cancellation?.stopWithoutConfirmation();
          throw new ImageJobError(
            "provider_timeout",
            "供应商在 30 分钟内没有返回生图结果。",
          );
        }
      }

      if (!generated) {
        throw new ImageJobError(
          "provider_result_missing",
          "供应商生图结果无法恢复。为避免重复提交，本任务已停止。",
        );
      }

      await cancellation?.observe("succeeded");
      const downloaded = await downloadAndValidateGeneratedImage(
        admin,
        ctx,
        jobId,
        jobRow,
        generated,
        params,
        edit,
        model,
        providerConnection,
        lap,
      );
      if (fill) {
        const { crop } = fill.snapshot;
        const png = await restorePhotoCraftFillOutput(downloaded.buffer, crop);
        await writePhotoCraftFillResult(ctx.env, jobId, png, ctx.signal);
        return { width: crop.width, height: crop.height };
      }
      return await storeAndPlaceGeneratedImage(
        admin,
        ctx,
        jobId,
        jobRow,
        payload,
        downloaded.generated,
        downloaded.buffer,
        edit,
        editLabel,
        workspaceId,
        createdBy,
        model,
        lap,
      );
    } finally {
      clearInterval(heartbeatTimer);
      if (fill)
        await removePhotoCraftFillInputs(ctx.env, fill.inputKey).catch(
          (error: unknown) => {
            structuredLogger.error("photocraft_fill_cleanup_failed", {
              jobId,
              message: String(error),
            });
          },
        );
    }
  },
);
