import {
  fitRegionSizeToBounds,
  pickNearestAspectRatio,
} from "@zora/addon-sdk/image-size";
import {
  layerDecompositionRequestSchema,
  validateLayerDecompositionRequestForCapabilities,
} from "@zora/shared";
import { storedImageToolRequestSchema } from "@zora/shared";
import sharp from "sharp";
import { regionEditInstruction } from "../../../agent/erase-instruction.js";
import { sanitizeSvg } from "../../../lib/svg-sanitizer.js";
import { insertGeneratedMedia } from "../../canvas/generated-media-writer.js";
import {
  executeLayerDecompositionJob,
  finalizeLayerDecompositionJob,
  prepareLayerDecompositionInput,
  readLayerDecompositionCanvasMetadata,
} from "../layer-decomposition.js";
import { layerFrameAssets } from "../layer-frame-assets.js";
import {
  PROVIDER_WAIT_MS,
  executorHeartbeat,
  findGeneratedAsset,
  pollProviderPrediction,
  predictionFields,
  restoreExecutorMedia,
  retryTransientDownload,
  submissionFields,
  writeGeneratedBuffer,
} from "./executor-shared.js";

import { getImageAddon } from "../../../addons/registry.js";
import { fromImageJobPayload } from "../../../generation/image-request-service.js";
import {
  getDefaultImageModelId,
  getImageProvider,
  resolveImageProviderName,
} from "../../../generation/providers/registry.js";
import type {
  AsyncImagePrediction,
  GeneratedImage,
  ImageGenerateParams,
  ImageProvider,
} from "../../../generation/types.js";
import {
  downloadImageBuffer,
  extractProviderErrorStatus,
  getImageDimensions,
  getPredictionOutputUrl,
  invokeProvider,
} from "../../../generation/utils.js";
import { runWithOutboundProxy } from "../../../net/outbound-proxy.js";
import { structuredLogger } from "../../../utils/structured-logger.js";
import { localAssetUrl } from "../../uploads/upload-service.js";
import {
  eraseProvider,
  prepareEraseAssets,
  prepareExpandAssets,
  prepareUpscaleAsset,
  readEraseAssets,
  readImageToolAsset,
} from "../image-erase.js";
import { type ExecutorContext, registerExecutor } from "../job-executor.js";
import { buildRegionEditGenerateParams } from "../region-edit-request.js";
import { buildUpscaleGenerateParams } from "../upscale-request.js";

import { remoteCancellation } from "./remote-cancellation.js";

const IMAGE_VISIBILITY_TIMEOUT_SECONDS = 120;

type PersistedProviderOutput = {
  url: string;
  mime_type: string;
  width: number;
  height: number;
};

class ImageJobError extends Error {
  constructor(
    readonly code: string,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "ImageJobError";
  }
}

function isPersistedOutput(value: unknown): value is PersistedProviderOutput {
  if (!value || typeof value !== "object") return false;
  const output = value as Record<string, unknown>;
  return (
    typeof output.url === "string" &&
    typeof output.mime_type === "string" &&
    typeof output.width === "number" &&
    typeof output.height === "number"
  );
}

function getMimeType(format: string | undefined, fallback: string) {
  if (format === "svg") return "image/svg+xml";
  if (format === "jpeg" || format === "jpg") return "image/jpeg";
  if (format === "webp") return "image/webp";
  if (format === "gif") return "image/gif";
  if (format === "png") return "image/png";
  return fallback;
}

function getFileExtension(mimeType: string): string {
  if (mimeType === "image/svg+xml") return "svg";
  if (mimeType === "image/gif") return "gif";
  if (mimeType === "image/webp") return "webp";
  if (mimeType === "image/jpeg") return "jpg";
  return "png";
}

function logImageQueryRetry(
  jobId: string,
  predictionId: string,
  error: unknown,
) {
  structuredLogger.warn("image_job_provider_query_retrying", {
    jobId,
    predictionId,
    error: error instanceof Error ? error.message : String(error),
  });
}

function providerImageFailure(
  action: string,
  status: string,
  error?: string | null,
) {
  const canceled = status === "canceled";
  return new ImageJobError(
    canceled ? "provider_generation_canceled" : "provider_generation_failed",
    `供应商${action}${canceled ? "已取消" : "失败"}：${error ?? "未提供具体原因"}`,
  );
}

async function pollLayerDecomposition(
  provider: ImageProvider,
  getPrediction: NonNullable<ImageProvider["getLayerDecompositionPrediction"]>,
  predictionId: string,
  createdAt: string,
  jobId: string,
  signal: AbortSignal | undefined,
  cancellation: ReturnType<typeof remoteCancellation> | undefined,
) {
  signal?.throwIfAborted();
  const cancel = provider.cancelPrediction?.bind(provider);
  const prediction = await pollProviderPrediction({
    deadline: Date.parse(createdAt) + PROVIDER_WAIT_MS,
    query: () => getPrediction(predictionId, signal),
    signal,
    cancel: cancel
      ? () => {
          signal?.throwIfAborted();
          return cancel(predictionId, signal);
        }
      : undefined,
    cancellation,
    onQueryError(error, retry) {
      signal?.throwIfAborted();
      if (retry) {
        logImageQueryRetry(jobId, predictionId, error);
        return;
      }
      if ((error as { code?: string })?.code === "invalid_output") throw error;
      throw new ImageJobError(
        "provider_query_failed",
        `供应商拆图层任务查询失败：${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    },
  });
  if (prediction?.status === "succeeded") {
    if (!prediction.layers || prediction.layers.length < 2)
      throw new ImageJobError("invalid_output", "供应商未返回完整图层。");
    return prediction.layers;
  }
  if (prediction)
    throw providerImageFailure("拆图层", prediction.status, prediction.error);
  signal?.throwIfAborted();
  await cancellation?.stopWithoutConfirmation();
  throw new ImageJobError(
    "provider_timeout",
    "供应商在 30 分钟内没有返回拆图层结果。",
  );
}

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
      const input = layerDecompositionRequestSchema.parse(
        payload.layer_decomposition,
      );
      const { model, provider, modelInfo } = eraseProvider(
        ctx.env,
        input.binding,
        "decompose",
      );
      const {
        decomposeLayers,
        createLayerDecompositionPrediction,
        getLayerDecompositionPrediction,
      } = provider;
      const isAsync = Boolean(
        createLayerDecompositionPrediction && getLayerDecompositionPrediction,
      );
      if (
        model !== payload.model ||
        input.nodeId !== payload.node_id ||
        !jobRow.created_by ||
        !jobRow.workspace_id
      )
        throw new ImageJobError(
          "invalid_input",
          "拆图层任务归属无效或已开始执行。",
        );
      const invalid = validateLayerDecompositionRequestForCapabilities(
        input,
        modelInfo.imageCapabilities,
      );
      if (invalid) throw new ImageJobError("invalid_input", invalid);
      const preparation = input.options?.resolution
        ? { targetResolution: input.options.resolution }
        : undefined;
      const aspectRatio = input.options?.aspectRatio;
      const providerParams = {
        model,
        prompt: input.note,
        ...input.options,
      };
      const layerProxy = ctx.env.providerConnections.find(
        (connection) =>
          connection.providerId === modelInfo.providerId &&
          connection.connectionId === modelInfo.connectionId,
      )?.proxy;
      const assets = layerFrameAssets(admin, ctx.env, {
        userId: jobRow.created_by,
        workspaceId: jobRow.workspace_id,
      });
      const beginSubmission = async () => {
        if (ctx.beginSubmission) {
          if (isAsync)
            await ctx.beginSubmission(
              provider.name,
              undefined,
              Boolean(provider.cancelPrediction),
            );
          else await ctx.beginSubmission(provider.name);
        } else {
          const { data, error } = await admin
            .from("background_jobs")
            .update(submissionFields(provider.name))
            .eq("id", jobId)
            .is("generation_started_at", null)
            .select("id")
            .maybeSingle();
          if (error || !data)
            throw new ImageJobError(
              "job_state_persist_failed",
              "无法认领拆图层任务。",
            );
        }
      };
      const heartbeat = executorHeartbeat(
        ctx,
        IMAGE_VISIBILITY_TIMEOUT_SECONDS,
      );
      try {
        if (
          createLayerDecompositionPrediction &&
          getLayerDecompositionPrediction
        ) {
          let predictionId =
            (jobRow.vendor_prediction_id as string | null) ?? null;
          if (
            !predictionId &&
            (jobRow.generation_started_at || jobRow.attempt_count > 1)
          )
            throw new ImageJobError(
              "provider_recovery_unavailable",
              "拆图层任务已中断，供应商未返回可恢复的任务编号。为避免重复计费，本任务已停止。",
            );
          let createdAt =
            jobRow.vendor_prediction_created_at ?? jobRow.generation_started_at;
          let dimensions: Awaited<
            ReturnType<typeof readLayerDecompositionCanvasMetadata>
          >;
          if (predictionId) {
            if (jobRow.vendor_name && jobRow.vendor_name !== provider.name)
              throw new ImageJobError(
                "provider_recovery_unavailable",
                "拆图层任务的模型连接不匹配。",
              );
            dimensions = await readLayerDecompositionCanvasMetadata(
              assets,
              input.imageAssetId,
            );
          } else {
            const prepared = await prepareLayerDecompositionInput(
              assets,
              input.imageAssetId,
              preparation,
            );
            dimensions = prepared;
            ctx.signal?.throwIfAborted();
            const prepareLayer =
              provider.prepareLayerDecompositionPrediction?.bind(provider);
            const predictionParams = prepareLayer
              ? await invokeProvider(ctx.signal, () =>
                  runWithOutboundProxy(layerProxy, () =>
                    prepareLayer({
                      ...providerParams,
                      image: prepared.dataUrl,
                      ...(ctx.signal ? { signal: ctx.signal } : {}),
                    }),
                  ),
                )
              : {
                  ...providerParams,
                  image: prepared.dataUrl,
                  ...(ctx.signal ? { signal: ctx.signal } : {}),
                };
            ctx.signal?.throwIfAborted();
            await beginSubmission();
            ctx.signal?.throwIfAborted();
            try {
              // Persist the paid task ID even if local cancellation arrives during submission.
              const prediction = await runWithOutboundProxy(layerProxy, () =>
                createLayerDecompositionPrediction.call(
                  provider,
                  predictionParams,
                ),
              );
              predictionId = prediction.id;
            } catch (error) {
              throw new ImageJobError(
                "provider_submit_failed",
                `供应商拆图层任务提交失败：${error instanceof Error ? error.message : String(error)}`,
                { cause: error },
              );
            }
            createdAt = new Date().toISOString();
            const { error } = await admin
              .from("background_jobs")
              .update(predictionFields(predictionId, createdAt))
              .eq("id", jobId);
            if (error)
              throw new ImageJobError(
                "job_state_persist_failed",
                `无法保存拆图层任务编号：${error.message}`,
              );
            lap("provider_prediction_created");
          }
          const layers = await pollLayerDecomposition(
            provider,
            getLayerDecompositionPrediction.bind(provider),
            predictionId,
            createdAt ?? new Date().toISOString(),
            jobId,
            ctx.signal,
            cancellation,
          );
          ctx.signal?.throwIfAborted();
          return await finalizeLayerDecompositionJob(
            assets,
            input.imageAssetId,
            aspectRatio ? { ...dimensions, aspectRatio } : dimensions,
            layers,
            ctx.signal,
            ...(layerProxy ? [layerProxy] : []),
          );
        }
        if (
          !decomposeLayers ||
          jobRow.generation_started_at ||
          jobRow.attempt_count > 1
        )
          throw new ImageJobError(
            "invalid_input",
            "拆图层任务归属无效或已开始执行。",
          );
        return await executeLayerDecompositionJob(
          assets,
          input.imageAssetId,
          async (image) => {
            await beginSubmission();
            return invokeProvider(ctx.signal, () =>
              decomposeLayers.call(provider, {
                ...providerParams,
                image,
                signal: ctx.signal,
              }),
            );
          },
          ctx.signal,
          {
            ...preparation,
            ...(aspectRatio ? { aspectRatio } : {}),
            ...(layerProxy ? { proxy: layerProxy } : {}),
          },
        );
      } finally {
        clearInterval(heartbeat);
      }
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
    if (!payload.prompt && !edit)
      throw new ImageJobError("invalid_input", `Job ${jobId} has no prompt`);

    const createdBy: string | null = jobRow.created_by ?? null;
    const workspaceId: string = jobRow.workspace_id ?? jobId;
    const model = payload.model ?? getDefaultImageModelId();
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
    const prepared = editProvider
      ? {
          provider: editProvider.provider,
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
        const assetScope = { workspaceId, userId: createdBy ?? "" };
        const regionEdit =
          edit?.operation === "cutout" || edit?.operation === "upscale"
            ? undefined
            : edit;
        if (edit?.operation === "upscale") {
          const original = await readImageToolAsset(
            admin,
            ctx.env,
            edit.imageAssetId,
            assetScope,
          );
          const image = await prepareUpscaleAsset(original);
          params = buildUpscaleGenerateParams(
            params,
            image,
            editProvider?.modelInfo.imageCapabilities,
            edit.resolution,
          );
          structuredLogger.info("image_upscale_params_resolved", {
            jobId,
            model,
            width: image.width,
            height: image.height,
            size: params.size,
            resolution: params.resolution,
            requestedResolution: edit.resolution,
            aspectRatio: params.aspectRatio,
          });
        }
        const region =
          regionEdit?.operation === "expand"
            ? await prepareExpandAssets(
                await readImageToolAsset(
                  admin,
                  ctx.env,
                  regionEdit.imageAssetId,
                  assetScope,
                ),
                regionEdit.expand,
                regionEdit.resolution,
              )
            : regionEdit
              ? await prepareEraseAssets(
                  ...(await readEraseAssets(
                    admin,
                    ctx.env,
                    regionEdit,
                    assetScope,
                  )),
                )
              : undefined;
        if (edit?.operation === "cutout") {
          const input = await readImageToolAsset(
            admin,
            ctx.env,
            edit.imageAssetId,
            assetScope,
          );
          const { data: original, info } = await sharp(input, {
            limitInputPixels: 24_000_000,
          })
            .rotate()
            .png()
            .toBuffer({ resolveWithObject: true });
          params.inputImages = [
            `data:image/png;base64,${original.toString("base64")}`,
          ];
          params.outputFormat = "png";
          params.background = "transparent";
          const caps = editProvider?.modelInfo.imageCapabilities;
          const customSize = caps?.customSize;
          if (customSize) {
            const fitted = fitRegionSizeToBounds(
              info.width,
              info.height,
              customSize,
            );
            if (fitted) params.size = `${fitted.width}x${fitted.height}`;
            else if (caps.resolutions.includes("auto"))
              params.resolution = "auto";
          } else if (caps?.providerAspectRatio) {
            params.aspectRatioMode = "provider";
          } else if (caps?.aspectRatios?.length) {
            params.aspectRatio = pickNearestAspectRatio(
              info.width,
              info.height,
              caps.aspectRatios,
            );
          }
          params.prompt =
            "Remove the background entirely and keep only the main subject from the reference image. Preserve the subject’s shape, colors, details, and edges. Use a transparent background without any added elements.";
        }
        if (region && regionEdit) {
          try {
            params.prompt = await regionEditInstruction(
              ctx.env,
              region.original,
              region.marked,
              regionEdit.operation,
              regionEdit.note,
            );
          } catch {
            throw new ImageJobError(
              "erase_instruction_failed",
              `默认 Agent 未能生成${editLabel}指令。请核对模型连接后重试。`,
            );
          }
          params = await buildRegionEditGenerateParams(
            params,
            region,
            editProvider?.modelInfo.imageCapabilities,
            regionEdit.operation === "expand"
              ? regionEdit.resolution
              : undefined,
          );
        }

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
          const { error, data: claimed } = edit
            ? await start
                .is("generation_started_at", null)
                .select("id")
                .maybeSingle()
            : await start;
          if (error || (edit && !claimed)) {
            throw new ImageJobError(
              "job_state_persist_failed",
              error
                ? `Failed to record image generation start: ${error.message}`
                : `${editLabel}任务已在执行。`,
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
            const cause =
              error && typeof error === "object" && "cause" in error
                ? error.cause
                : undefined;
            const status =
              extractProviderErrorStatus(error) ??
              extractProviderErrorStatus(cause);
            const code =
              error && typeof error === "object" && "code" in error
                ? error.code
                : undefined;
            const deterministicCodes = new Set([
              "invalid_input",
              "unsupported_option",
              "unsupported_format",
              "unsupported_input",
              "input_fetch_error",
              "model_not_found",
              "provider_not_found",
              "safety_filter",
              "invalid_output",
            ]);
            const uncertain =
              status === 408 ||
              (status !== undefined && status >= 500) ||
              (status === undefined &&
                !(
                  typeof status === "number" &&
                  status >= 400 &&
                  status < 500
                ) &&
                !deterministicCodes.has(String(code)));
            throw new ImageJobError(
              uncertain
                ? "provider_recovery_unavailable"
                : "provider_generation_failed",
              uncertain
                ? `${region ? `${editLabel}同步` : "同步生图"}请求结果未知（${model}），任务可能已受理并扣费，请先核对供应商记录后再重新生成：${error instanceof Error ? error.message : String(error)}`
                : `供应商生图失败（${model}）：${error instanceof Error ? error.message : String(error)}`,
              { cause: error },
            );
          }
          generated = result;
          await persistProviderOutput(admin, jobId, result);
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
          await persistProviderOutput(admin, jobId, generated);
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
      let buffer: Buffer;
      try {
        const generatedOutput = generated;
        buffer = await retryTransientDownload(
          (attempt) =>
            generatedOutput.url.startsWith("data:") || !ctx.downloadRemoteAsset
              ? downloadImageBuffer(
                  generatedOutput.url,
                  `Failed to download generated image from ${model}`,
                  ctx.signal,
                )
              : ctx.downloadRemoteAsset(generatedOutput.url, {
                  maxBytes: 512 * 1024 * 1024,
                  headersTimeoutMs: 30_000,
                  idleTimeoutMs: 45_000,
                  totalTimeoutMs: 300_000,
                  logContext: { jobId, jobType: "image_generation", attempt },
                  proxy: providerConnection?.proxy,
                  ...(ctx.signal ? { signal: ctx.signal } : {}),
                }),
          ctx.signal,
          { logContext: { jobId, jobType: "image_generation" } },
        );
      } catch (error) {
        if (
          jobRow.vendor_prediction_id &&
          [401, 403, 404, 410].includes(
            Number((error as { statusCode?: number })?.statusCode),
          )
        )
          await admin
            .from("background_jobs")
            .update({ vendor_output: null })
            .eq("id", jobId);
        throw new ImageJobError(
          "image_download_failed",
          `图片下载失败：${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        );
      }

      let metadata: Partial<sharp.Metadata>;
      const isSvg =
        params.outputFormat === "svg" || generated.mimeType === "image/svg+xml";
      if (isSvg) {
        try {
          buffer = sanitizeSvg(buffer);
          generated = { ...generated, mimeType: "image/svg+xml" };
        } catch {
          throw new ImageJobError(
            "image_download_invalid",
            "供应商返回的 SVG 无效或包含不支持的内容。",
          );
        }
      }
      try {
        metadata = await sharp(buffer).metadata();
      } catch (error) {
        if (isSvg) metadata = {};
        else
          throw new ImageJobError(
            "image_download_invalid",
            `下载的图片无法解析：${error instanceof Error ? error.message : String(error)}`,
            { cause: error },
          );
      }
      if (
        edit?.operation === "cutout" &&
        (metadata.format !== "png" ||
          !metadata.hasAlpha ||
          (await sharp(buffer).stats()).isOpaque)
      ) {
        throw new ImageJobError(
          "image_download_invalid",
          "抠图模型未返回带透明背景的 PNG。",
        );
      }
      generated = {
        ...generated,
        width: metadata.width ?? generated.width,
        height: metadata.height ?? generated.height,
        mimeType: isSvg
          ? "image/svg+xml"
          : getMimeType(metadata.format, generated.mimeType),
      };

      const { error: downloadStateError } = await admin
        .from("background_jobs")
        .update({ download_completed_at: new Date().toISOString() })
        .eq("id", jobId);
      if (downloadStateError) {
        throw new ImageJobError(
          "job_state_persist_failed",
          `Failed to record completed image download: ${downloadStateError.message}`,
        );
      }
      lap("image_download_done");

      const objectPath = `${workspaceId}/generated/${jobId}.${getFileExtension(generated.mimeType)}`;
      try {
        await writeGeneratedBuffer(ctx, objectPath, buffer);
      } catch (error) {
        throw new ImageJobError(
          "storage_upload_failed",
          `图片存储失败：${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        );
      }
      lap("storage_upload_done");

      let assetId: string | undefined;
      const { data: existingAsset, error: lookupError } =
        await findGeneratedAsset(admin, objectPath);
      if (lookupError) {
        throw new ImageJobError(
          "asset_record_failed",
          `图片记录查询失败：${lookupError.message}`,
        );
      }
      if (typeof existingAsset?.id === "string") {
        assetId = existingAsset.id;
      } else {
        const { data: assetRow, error: assetError } = await admin
          .from("asset_objects")
          .insert({
            workspace_id: workspaceId,
            ...(edit ? { project_id: jobRow.project_id } : {}),
            bucket: "project-assets",
            object_path: objectPath,
            mime_type: generated.mimeType,
            byte_size: buffer.length,
            ...(createdBy ? { created_by: createdBy } : {}),
          })
          .select("id")
          .single();
        if (assetError || !assetRow) {
          throw new ImageJobError(
            "asset_record_failed",
            `图片记录创建失败：${assetError?.message ?? "unknown error"}`,
          );
        }
        assetId = assetRow.id as string;
      }

      lap("asset_record_done");
      const signedUrl = localAssetUrl(
        `http://localhost:${ctx.env.port}`,
        assetId,
      );

      const mediaResult = {
        asset_id: assetId,
        signed_url: signedUrl,
        object_path: objectPath,
        width: generated.width,
        height: generated.height,
        mime_type: generated.mimeType,
      };
      const placement =
        jobRow.canvas_id && !payload.node_id
          ? await insertGeneratedMedia(
              admin,
              jobRow.canvas_id,
              jobId,
              mediaResult,
              edit
                ? {
                    model,
                    title: `${editLabel}结果`,
                    eraseSourceNodeId: edit.sourceNodeId,
                  }
                : payload,
            )
          : {};
      lap("total");
      return { ...mediaResult, ...placement };
    } finally {
      clearInterval(heartbeatTimer);
    }
  },
);

async function persistProviderOutput(
  admin: ReturnType<ExecutorContext["getAdminClient"]>,
  jobId: string,
  generated: GeneratedImage,
) {
  const { error } = await admin
    .from("background_jobs")
    .update({
      generation_completed_at: new Date().toISOString(),
      vendor_output: generated.url.startsWith("data:")
        ? null
        : {
            url: generated.url,
            mime_type: generated.mimeType,
            width: generated.width,
            height: generated.height,
          },
    })
    .eq("id", jobId);
  if (error) {
    throw new ImageJobError(
      "job_state_persist_failed",
      `Failed to save generated image result: ${error.message}`,
    );
  }
}
