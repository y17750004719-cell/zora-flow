import type { GeneratedImage } from "../../../generation/types.js";
import {
  extractProviderErrorStatus,
  isDeterministicProviderRejection,
  providerRouteNotFound,
} from "../../../generation/utils.js";
import { structuredLogger } from "../../../utils/structured-logger.js";
import type { ExecutorContext } from "../job-executor.js";

export const deterministicCodes = new Set([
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

export function imageProviderRejection(error: unknown, model: string) {
  const status = extractProviderErrorStatus(error);
  const code =
    typeof error === "object" && error && "code" in error
      ? error.code
      : undefined;
  if (
    !(
      isDeterministicProviderRejection(status) ||
      (status === undefined && deterministicCodes.has(String(code)))
    )
  )
    return;
  return new ImageJobError(
    "provider_generation_failed",
    `供应商生图失败（${model}）：${status === 404 ? providerRouteNotFound : error instanceof Error ? error.message : String(error)}`,
    { cause: error },
  );
}

export const IMAGE_VISIBILITY_TIMEOUT_SECONDS = 120;

export type PersistedProviderOutput = {
  url: string;
  mime_type: string;
  width: number;
  height: number;
};

export class ImageJobError extends Error {
  constructor(
    readonly code: string,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "ImageJobError";
  }
}

export function isPersistedOutput(
  value: unknown,
): value is PersistedProviderOutput {
  if (!value || typeof value !== "object") return false;
  const output = value as Record<string, unknown>;
  return (
    typeof output.url === "string" &&
    typeof output.mime_type === "string" &&
    typeof output.width === "number" &&
    typeof output.height === "number"
  );
}

export function getMimeType(format: string | undefined, fallback: string) {
  if (format === "svg") return "image/svg+xml";
  if (format === "jpeg" || format === "jpg") return "image/jpeg";
  if (format === "webp") return "image/webp";
  if (format === "gif") return "image/gif";
  if (format === "png") return "image/png";
  return fallback;
}

export function getFileExtension(mimeType: string): string {
  if (mimeType === "image/svg+xml") return "svg";
  if (mimeType === "image/gif") return "gif";
  if (mimeType === "image/webp") return "webp";
  if (mimeType === "image/jpeg") return "jpg";
  return "png";
}

export function logImageQueryRetry(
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

export function providerImageFailure(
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

export async function persistProviderOutput(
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
