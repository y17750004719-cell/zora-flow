import type { ProviderProxyConfig } from "@zora/shared";
import { retryTransientDownload } from "./executors/executor-shared.js";
import { downloadRemoteImageSafely } from "./safe-image-download.js";
export const MAX_LAYER_IMAGE_BYTES = 25 * 1024 * 1024;
export function downloadLayerImage(
  value: string,
  signal?: AbortSignal,
  proxy?: ProviderProxyConfig | undefined,
): Promise<Buffer> {
  return retryTransientDownload(
    (attempt) =>
      downloadRemoteImageSafely(value, {
        maxBytes: MAX_LAYER_IMAGE_BYTES,
        headersTimeoutMs: 30_000,
        idleTimeoutMs: 45_000,
        totalTimeoutMs: 300_000,
        logContext: { jobType: "layer_decomposition", attempt },
        ...(signal ? { signal } : {}),
        ...(proxy ? { proxy } : {}),
      }),
    signal,
    { logContext: { jobType: "layer_decomposition" } },
  );
}
