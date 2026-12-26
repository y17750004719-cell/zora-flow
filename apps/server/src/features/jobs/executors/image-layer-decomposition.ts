import {
  layerDecompositionRequestSchema,
  validateLayerDecompositionRequestForCapabilities,
} from "@zora/shared";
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
  pollProviderPrediction,
  predictionFields,
  submissionFields,
} from "./executor-shared.js";

import type { ImageProvider } from "../../../generation/types.js";
import { invokeProvider } from "../../../generation/utils.js";
import { runWithOutboundProxy } from "../../../net/outbound-proxy.js";
import { eraseProvider } from "../image-erase.js";
import type { ExecutorContext } from "../job-executor.js";

import type { remoteCancellation } from "./remote-cancellation.js";

import type { Database } from "@zora/shared";
import {
  IMAGE_VISIBILITY_TIMEOUT_SECONDS,
  ImageJobError,
  imageProviderRejection,
  logImageQueryRetry,
  providerImageFailure,
} from "./image-generation-shared.js";
type JobRow = Database["public"]["Tables"]["background_jobs"]["Row"];
type ImagePayload = Record<string, unknown> & {
  prompt?: string;
  model?: string;
  title?: string;
  node_id?: string;
  input_images?: string[];
};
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

export async function runLayerDecompositionExecutor(
  jobId: string,
  ctx: ExecutorContext,
  admin: ReturnType<ExecutorContext["getAdminClient"]>,
  jobRow: JobRow,
  payload: ImagePayload,
  lap: (label: string) => void,
  cancellation: ReturnType<typeof remoteCancellation> | undefined,
) {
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
  const heartbeat = executorHeartbeat(ctx, IMAGE_VISIBILITY_TIMEOUT_SECONDS);
  try {
    if (createLayerDecompositionPrediction && getLayerDecompositionPrediction) {
      let predictionId = (jobRow.vendor_prediction_id as string | null) ?? null;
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
            createLayerDecompositionPrediction.call(provider, predictionParams),
          );
          predictionId = prediction.id;
        } catch (error) {
          const rejection = imageProviderRejection(error, model);
          if (rejection) throw rejection;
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
