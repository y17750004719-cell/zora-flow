import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import type {
  AsyncVideoPrediction,
  GeneratedVideo,
  VideoGenerateParams,
  VideoProvider,
} from "../../../generation/types.js";
import {
  GenerationError,
  extractProviderErrorStatus,
  invokeProvider,
  isDeterministicProviderRejection,
  providerRouteNotFound,
} from "../../../generation/utils.js";
import {
  PROVIDER_WAIT_MS,
  pollProviderPrediction,
  predictionFields,
  submissionFields,
} from "./executor-shared.js";

import type { remoteCancellation } from "./remote-cancellation.js";

export async function resolveAsyncVideo(
  provider: VideoProvider,
  params: VideoGenerateParams,
  job: Record<string, unknown>,
  persist: (fields: Record<string, unknown>) => Promise<void>,
  cancellation?: ReturnType<typeof remoteCancellation>,
): Promise<GeneratedVideo> {
  if (
    job.vendor_recovery_key &&
    job.vendor_recovery_key !== provider.recoveryKey
  ) {
    throw new GenerationError(
      provider.name,
      "provider_recovery_unavailable",
      "原视频连接的端点或项目已改变，无法继续查询原任务。",
    );
  }
  const saved = job.vendor_output as Record<string, unknown> | null;
  if (saved && typeof saved.url === "string") {
    await cancellation?.observe("succeeded");
    return {
      url: saved.url,
      mimeType: String(saved.mime_type ?? "video/mp4"),
      width: Number(saved.width),
      height: Number(saved.height),
      durationSeconds: Number(saved.duration_seconds),
      ...(saved.provider_metadata && typeof saved.provider_metadata === "object"
        ? {
            providerMetadata: saved.provider_metadata as Record<
              string,
              unknown
            >,
          }
        : {}),
    };
  }
  const createPrediction = provider.createPrediction?.bind(provider);
  const getPrediction = provider.getPrediction?.bind(provider);
  const cancelPrediction = provider.cancelPrediction?.bind(provider);
  if (!createPrediction || !getPrediction)
    throw new GenerationError(
      provider.name,
      "provider_recovery_unavailable",
      "Provider cannot resume video tasks.",
    );
  let id =
    typeof job.vendor_prediction_id === "string"
      ? job.vendor_prediction_id
      : undefined;
  let dimensions = job.vendor_prediction_context as
    | Pick<AsyncVideoPrediction, "width" | "height" | "durationSeconds">
    | undefined;
  if (!id) {
    if (job.generation_started_at || Number(job.attempt_count) > 1) {
      await cancellation?.stopWithoutConfirmation();
      throw new GenerationError(
        provider.name,
        "provider_recovery_unavailable",
        "视频提交已中断且没有可恢复的任务编号。为避免重复扣费，请手动重新生成。",
      );
    }
    provider.validateParams?.(params);
    await persist({
      ...submissionFields(provider.name),
      ...(provider.recoveryKey
        ? { vendor_recovery_key: provider.recoveryKey }
        : {}),
    });
    let prediction: AsyncVideoPrediction;
    try {
      prediction = await invokeProvider(params.signal, () =>
        createPrediction(params),
      );
    } catch (error) {
      const status = extractProviderErrorStatus(error);
      if (status !== undefined && isDeterministicProviderRejection(status))
        throw new GenerationError(
          provider.name,
          "provider_generation_failed",
          status === 404
            ? providerRouteNotFound
            : error instanceof Error
              ? error.message
              : String(error),
          { cause: error, statusCode: status },
        );
      if (
        ["invalid_input", "model_not_found"].includes(
          String((error as { code?: string }).code),
        )
      )
        throw error;
      throw new GenerationError(
        provider.name,
        "provider_recovery_unavailable",
        "供应商视频提交回执不明确。请核对远端记录，系统不会自动重新提交。",
      );
    }
    id = prediction.id;
    dimensions = prediction;
    await persist({
      ...predictionFields(id),
      vendor_prediction_context: {
        width: dimensions.width,
        height: dimensions.height,
        durationSeconds: dimensions.durationSeconds,
      },
    });
  }
  const started = Date.parse(
    String(
      job.vendor_prediction_created_at ??
        job.generation_started_at ??
        new Date().toISOString(),
    ),
  );
  const predictionId = id;
  const prediction = await pollProviderPrediction({
    deadline:
      (Number.isFinite(started) ? started : Date.now()) + PROVIDER_WAIT_MS,
    query: () =>
      params.signal
        ? getPrediction(predictionId, params.signal)
        : getPrediction(predictionId),
    signal: params.signal,
    cancel: cancelPrediction
      ? () => cancelPrediction(predictionId, params.signal)
      : undefined,
    cancellation,
  });
  if (prediction) {
    if (prediction.status === "failed" || prediction.status === "canceled")
      throw new GenerationError(
        provider.name,
        "provider_generation_failed",
        prediction.error ?? `Video task ${prediction.status}`,
      );
    if (prediction.status === "succeeded") {
      if (!prediction.output)
        throw new GenerationError(
          provider.name,
          "provider_result_missing",
          "供应商视频任务成功，但没有返回视频地址。",
        );
      const ratio = (params.aspectRatio ?? "16:9").split(":").map(Number);
      const resolution = params.resolution?.toLowerCase() ?? "720p";
      const shortEdge = resolution.includes("4k")
        ? 2160
        : resolution === "2k"
          ? 1440
          : resolution === "fhd"
            ? 1080
            : Number(/\d{3,4}/.exec(resolution)?.[0] ?? 720);
      const rw = ratio[0] || 16;
      const rh = ratio[1] || 9;
      const generated = {
        url: prediction.output,
        mimeType: prediction.mimeType ?? "video/mp4",
        width:
          prediction.width ??
          dimensions?.width ??
          Math.round((shortEdge * rw) / Math.min(rw, rh)),
        height:
          prediction.height ??
          dimensions?.height ??
          Math.round((shortEdge * rh) / Math.min(rw, rh)),
        durationSeconds:
          prediction.durationSeconds ??
          dimensions?.durationSeconds ??
          params.duration ??
          0,
        ...(prediction.providerMetadata
          ? { providerMetadata: prediction.providerMetadata }
          : {}),
      };
      await persist({
        generation_completed_at: new Date().toISOString(),
        vendor_output: {
          url: generated.url,
          mime_type: generated.mimeType,
          width: generated.width,
          height: generated.height,
          duration_seconds: generated.durationSeconds,
          ...(generated.providerMetadata
            ? { provider_metadata: generated.providerMetadata }
            : {}),
        },
      });
      return generated;
    }
  }
  await cancellation?.stopWithoutConfirmation();
  throw new GenerationError(
    provider.name,
    "provider_timeout",
    "视频任务已等待 30 分钟，供应商任务编号已保留，请稍后查询。",
  );
}

/** Read standard MP4 metadata without requiring an external ffprobe binary. */
export function readMp4Metadata(buffer: Buffer) {
  return readMp4Boxes(buffer.length, (offset, length) =>
    buffer.subarray(offset, offset + length),
  );
}

export function readMp4FileMetadata(path: string) {
  const fd = openSync(path, "r");
  try {
    // Skip media data boxes and read only the headers and fields required for metadata.
    const bytes = Buffer.allocUnsafe(32);
    return readMp4Boxes(fstatSync(fd).size, (offset, length) => {
      const read = readSync(fd, bytes, 0, length, offset);
      if (read !== length)
        throw new Error("Video changed while reading metadata.");
      return bytes.subarray(0, length);
    });
  } finally {
    closeSync(fd);
  }
}

function readMp4Boxes(
  length: number,
  read: (offset: number, length: number) => Buffer,
) {
  const result: { width?: number; height?: number; durationSeconds?: number } =
    {};
  let visited = 0;
  function boxes(start: number, end: number, depth = 0) {
    for (let offset = start; offset + 8 <= end && visited++ < 10_000; ) {
      const block = read(offset, 8);
      let size = block.readUInt32BE(0);
      const type = block.toString("ascii", 4, 8);
      let header = 8;
      if (size === 1) {
        if (offset + 16 > end) break;
        size = Number(read(offset + 8, 8).readBigUInt64BE(0));
        header = 16;
      }
      if (size === 0) size = end - offset;
      if (size < header || !Number.isSafeInteger(size) || offset + size > end)
        break;
      const data = offset + header;
      if ((type === "moov" || type === "trak") && depth < 2)
        boxes(data, offset + size, depth + 1);
      if (type === "mvhd" && size >= header + 20) {
        const version = read(data, 1)[0];
        const scaleOffset = data + (version === 1 ? 20 : 12);
        const fieldSize = version === 1 ? 12 : 8;
        if (scaleOffset + fieldSize <= offset + size) {
          const fields = read(scaleOffset, fieldSize);
          const scale = fields.readUInt32BE(0);
          const duration =
            version === 1
              ? Number(fields.readBigUInt64BE(4))
              : fields.readUInt32BE(4);
          if (scale > 0 && duration > 0)
            result.durationSeconds = duration / scale;
        }
      }
      if (type === "tkhd" && size >= header + 84) {
        const dimensions = read(offset + size - 8, 8);
        const width = dimensions.readUInt32BE(0) / 65536;
        const height = dimensions.readUInt32BE(4) / 65536;
        if (width > 0 && height > 0) {
          result.width = Math.round(width);
          result.height = Math.round(height);
        }
      }
      offset += size;
    }
  }
  boxes(0, length);
  return result;
}
