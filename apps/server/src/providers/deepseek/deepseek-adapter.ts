import { ChatOpenAICompletions } from "@langchain/openai";
import type { ThinkingEffort } from "@zora/shared";

import { DEEPSEEK_CONFIG } from "./deepseek-config.js";

export async function fetchDeepSeekModels(
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ models: string[]; error?: string }> {
  const signal = AbortSignal.timeout(10_000);
  try {
    const response = await fetchImpl(`${DEEPSEEK_CONFIG.baseUrl}/models`, {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal,
      redirect: "error",
    });
    if (!response.ok) return { models: [], error: `HTTP ${response.status}` };

    const body: unknown = await response.json();
    if (!body || typeof body !== "object" || !("data" in body)) {
      return { models: [], error: "Invalid model list response." };
    }
    const entries = (body as { data?: unknown }).data;
    if (!Array.isArray(entries)) {
      return { models: [], error: "Invalid model list response." };
    }
    const models = entries.flatMap((entry) =>
      entry &&
      typeof entry === "object" &&
      "id" in entry &&
      typeof entry.id === "string" &&
      entry.id.trim()
        ? [entry.id.trim()]
        : [],
    );
    return { models: [...new Set(models)] };
  } catch {
    return {
      models: [],
      error: signal.aborted
        ? "Request timed out after 10 seconds."
        : "Failed to fetch models. Check the API key.",
    };
  }
}

export function createDeepSeekChatModel(options: {
  apiKey: string;
  modelName: string;
  maxTokens: number;
  maxRetries?: number;
  fetchImpl?: typeof fetch;
  thinkingEffort?: ThinkingEffort;
}): ChatOpenAICompletions {
  const retryOptions =
    options.maxRetries === undefined ? {} : { maxRetries: options.maxRetries };
  const effort = options.thinkingEffort;
  return new ChatOpenAICompletions({
    ...retryOptions,
    apiKey: options.apiKey,
    model: options.modelName,
    maxTokens: options.maxTokens,
    streaming: true,
    ...(effort && effort !== "default"
      ? {
          modelKwargs: {
            thinking: {
              type: effort === "off" ? "disabled" : "enabled",
            },
            ...(effort !== "off" && effort !== "on"
              ? { reasoning_effort: effort }
              : {}),
          },
        }
      : {}),
    configuration: {
      baseURL: DEEPSEEK_CONFIG.baseUrl,
      ...retryOptions,
      fetch: createDeepSeekFetch(
        options.fetchImpl,
        options.maxRetries === undefined,
      ),
    },
  });
}

function createDeepSeekFetch(
  fetchImpl: typeof fetch = fetch,
  retry = true,
): typeof fetch {
  return async (input, init) => {
    const template = input instanceof Request ? input.clone() : input;
    const signal =
      init?.signal ??
      (template instanceof Request ? template.signal : undefined);
    const canReplay = retry && !(init?.body instanceof ReadableStream);

    for (let attempt = 0; ; attempt++) {
      try {
        signal?.throwIfAborted();
        const response = await fetchImpl(
          template instanceof Request ? template.clone() : template,
          init,
        );
        if (!response.ok) {
          if (
            attempt === 0 &&
            canReplay &&
            isRetryableStatus(response.status)
          ) {
            await response.body?.cancel();
            await retryDelay(signal);
            continue;
          }
          return response;
        }

        if (
          response.headers
            .get("content-type")
            ?.toLowerCase()
            .includes("text/event-stream")
        ) {
          return await bufferFirstDataEvent(response);
        }
        return response;
      } catch (error) {
        const canRetry =
          attempt === 0 &&
          canReplay &&
          !signal?.aborted &&
          (error instanceof DeepSeekStreamInterruptedError ||
            isNetworkError(error));
        if (!canRetry) throw error;
        await retryDelay(signal);
      }
    }
  };
}

async function bufferFirstDataEvent(response: Response): Promise<Response> {
  if (!response.body) return response;

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  const decoder = new TextDecoder();
  let pending = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (value) {
        chunks.push(value);
        pending += decoder.decode(value, { stream: true });
      }
      const frames = pending.split(/\r\n\r\n|\r\r|\n\n/);
      if (frames.slice(0, -1).some((frame) => /^data:/m.test(frame))) {
        return responseWithBufferedBody(response, chunks, reader);
      }
      pending = frames.at(-1) ?? "";
      if (done) {
        pending += decoder.decode();
        if (/^data:/m.test(pending)) {
          return responseWithBufferedBody(response, chunks, reader);
        }
        throw new DeepSeekStreamInterruptedError(
          "Stream ended before the first data event.",
        );
      }
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
    throw error;
  }
}

function responseWithBufferedBody(
  response: Response,
  chunks: Uint8Array[],
  reader: ReadableStreamDefaultReader<Uint8Array>,
): Response {
  let index = 0;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (index < chunks.length) {
        controller.enqueue(chunks[index++]);
        return;
      }
      const { value, done } = await reader.read();
      if (done) {
        controller.close();
        reader.releaseLock();
      } else if (value) {
        controller.enqueue(value);
      }
    },
    async cancel() {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    },
  });
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  headers.delete("content-encoding");
  headers.delete("transfer-encoding");
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

class DeepSeekStreamInterruptedError extends Error {}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || (status >= 500 && status <= 599);
}

function isNetworkError(error: unknown): boolean {
  if (!(error instanceof Error) || error.name === "AbortError") return false;
  const code = (error as Error & { code?: string }).code;
  return (
    error.name === "TimeoutError" ||
    /^(ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|ENOTFOUND|EAI_AGAIN|UND_ERR_)/.test(
      code ?? "",
    ) ||
    /fetch failed|failed to fetch|socket|network|terminated|premature close/i.test(
      error.message,
    ) ||
    (error.cause !== undefined && isNetworkError(error.cause))
  );
}

async function retryDelay(signal?: AbortSignal | null): Promise<void> {
  signal?.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, 100);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
