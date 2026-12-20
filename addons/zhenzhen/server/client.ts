import type { AsyncImagePrediction } from "@zora/addon-sdk";
import { ZHENZHEN_CONFIG } from "../config.js";
import { ZhenzhenVideoError } from "./errors.js";
const VIDEO_API_BASE_URL = ZHENZHEN_CONFIG.baseUrl;
const MAX_REFERENCE_BYTES = 50 * 1024 * 1024;
function mergeTimeoutSignal(timeoutMs: number, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}
export async function readZhenzhenResponse(
  response: Response,
  apiKey: string,
  provider: string,
  code: string,
): Promise<Record<string, unknown>> {
  if (!response.ok) {
    const detail = (await response.text())
      .replaceAll(apiKey, "[redacted]")
      .slice(0, 2000);
    throw new ZhenzhenVideoError(
      provider,
      code,
      `ZHENZHEN API error (HTTP ${response.status}): ${detail}`,
    );
  }
  const body: unknown = await response.json();
  if (!body || typeof body !== "object" || Array.isArray(body))
    throw new ZhenzhenVideoError(
      provider,
      code,
      "ZHENZHEN returned an invalid response.",
    );
  return body as Record<string, unknown>;
}

export async function uploadZhenzhenReference(
  source: string,
  options: {
    apiKey: string;
    provider: string;
    fetchImpl: typeof fetch;
    maxBytes?: number | undefined;
    signal?: AbortSignal | undefined;
  },
): Promise<string> {
  options.signal?.throwIfAborted();
  if (!source.startsWith("data:")) return source;
  const match = /^data:([^;,]+);base64,([a-z0-9+/]+={0,2})$/i.exec(source);
  const mimeType = match?.[1];
  const encoded = match?.[2];
  if (
    !mimeType ||
    !encoded ||
    !/^(image|video|audio)\//.test(mimeType) ||
    encoded.length % 4 === 1
  )
    throw new ZhenzhenVideoError(
      options.provider,
      "input_fetch_error",
      "Invalid reference media data.",
    );
  const limit = options.maxBytes ?? MAX_REFERENCE_BYTES;
  const limitMessage = `ZHENZHEN reference media must not exceed ${limit / (1024 * 1024)}MB.`;
  if (encoded.length > Math.ceil((limit * 4) / 3) + 4)
    throw new ZhenzhenVideoError(
      options.provider,
      "invalid_input",
      limitMessage,
    );
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    const decoded = atob(encoded);
    bytes = Uint8Array.from(decoded, (character) => character.charCodeAt(0));
  } catch {
    throw new ZhenzhenVideoError(
      options.provider,
      "input_fetch_error",
      "Invalid reference media data.",
    );
  }
  if (bytes.byteLength > limit)
    throw new ZhenzhenVideoError(
      options.provider,
      "invalid_input",
      limitMessage,
    );

  const form = new FormData();
  const extension = mimeType === "image/jpeg" ? "jpg" : mimeType.split("/")[1];
  form.append(
    "file",
    new Blob([bytes], { type: mimeType }),
    `reference.${extension}`,
  );
  const response = await options.fetchImpl(
    `${VIDEO_API_BASE_URL}/files/upload`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${options.apiKey}` },
      body: form,
      signal: mergeTimeoutSignal(30_000, options.signal),
      redirect: "error",
    },
  );
  const body = await readZhenzhenResponse(
    response,
    options.apiKey,
    options.provider,
    "input_fetch_error",
  );
  if (typeof body.url !== "string" || !/^https?:\/\//i.test(body.url))
    throw new ZhenzhenVideoError(
      options.provider,
      "input_fetch_error",
      "ZHENZHEN upload returned no media URL.",
    );
  return body.url;
}

export const TASK_STATUS: Readonly<
  Partial<Record<string, AsyncImagePrediction["status"]>>
> = {
  NOT_START: "starting",
  SUBMITTED: "starting",
  QUEUED: "starting",
  PENDING: "starting",
  IN_PROGRESS: "processing",
  PROCESSING: "processing",
  SUCCESS: "succeeded",
  SUCCEEDED: "succeeded",
  FAILURE: "failed",
  FAILED: "failed",
  CANCELED: "canceled",
  CANCELLED: "canceled",
};

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === "object" && !Array.isArray(value))
    return value as Record<string, unknown>;
}

// Paid submissions have a single attempt; the caller handles provider receipts.
export function submitZhenzhenTask(
  fetchImpl: typeof fetch,
  url: string,
  apiKey: string,
  body: unknown,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  return fetchImpl(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    signal: mergeTimeoutSignal(60_000, signal),
    redirect: "error",
  });
}

export function queryZhenzhenTask(
  fetchImpl: typeof fetch,
  url: string,
  apiKey: string,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  return fetchImpl(url, {
    headers: { Authorization: `Bearer ${apiKey}` },
    signal: mergeTimeoutSignal(10_000, signal),
    redirect: "error",
  });
}

export function readTaskQuery(
  response: Response,
  apiKey: string,
  provider: string,
) {
  return readZhenzhenResponse(
    response,
    apiKey,
    provider,
    response.status === 429 || response.status >= 500
      ? "provider_query_unavailable"
      : "provider_query_failed",
  );
}
