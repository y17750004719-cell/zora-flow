import { isIP } from "node:net";

import { z } from "zod";

import { redactProviderDetail } from "../../utils/error-sanitizer.js";
import { structuredLogger } from "../../utils/structured-logger.js";
import { DEEPSEEK_CONFIG } from "./deepseek-config.js";

const REQUEST_TIMEOUT_MS = 30_000;
const MAX_RETRIES = 2;
const SEARCH_ENDPOINT = `${DEEPSEEK_CONFIG.baseUrl}/v1/tools/search`;
const FETCH_ENDPOINT = `${DEEPSEEK_CONFIG.baseUrl}/v1/tools/fetch`;

const searchResultSchema = z.object({
  rerank_score: z.number().optional(),
  title: z.string().default(""),
  url: z.string().url().refine(isHttpUrl),
  snippet: z.string().optional(),
  summary: z.string().optional(),
  content: z.string().optional(),
  site_name: z.string().nullable().optional(),
  site_icon: z.string().url().nullable().optional(),
  date: z.string().nullable().optional(),
  authority: z.number().optional(),
});

const searchResponseSchema = z.object({
  results: z.array(searchResultSchema),
});

const fetchResponseSchema = z.object({
  title: z.string().default(""),
  content: z.string(),
});

export type SearchRequest = {
  query: string;
  count?: number;
  ori_question?: string;
  localization?: string;
  need_content?: boolean;
};

export type SearchResult = z.infer<typeof searchResultSchema>;
export type SearchResponse = z.infer<typeof searchResponseSchema>;
export type FetchRequest = { url: string };
export type FetchResponse = z.infer<typeof fetchResponseSchema>;

export async function callSearchAPI(
  apiKey: string,
  request: SearchRequest,
  fetchImpl: typeof fetch = fetch,
): Promise<{ data?: SearchResponse; error?: string }> {
  return callDeepSeekAPI(
    SEARCH_ENDPOINT,
    apiKey,
    request,
    searchResponseSchema,
    fetchImpl,
  );
}

export async function callFetchAPI(
  apiKey: string,
  request: FetchRequest,
  fetchImpl: typeof fetch = fetch,
): Promise<{ data?: FetchResponse; error?: string }> {
  const validation = validateFetchUrl(request.url);
  if (validation) return { error: validation };

  return callDeepSeekAPI(
    FETCH_ENDPOINT,
    apiKey,
    request,
    fetchResponseSchema,
    fetchImpl,
  );
}

async function callDeepSeekAPI<TRequest, TResponse>(
  endpoint: string,
  apiKey: string,
  request: TRequest,
  responseSchema: z.ZodType<TResponse>,
  fetchImpl: typeof fetch,
): Promise<{ data?: TResponse; error?: string }> {
  const deadline = Date.now() + REQUEST_TIMEOUT_MS;

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) return { error: timeoutMessage() };

    let response: Response;
    try {
      response = await fetchImpl(endpoint, {
        method: "POST",
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(request),
        redirect: "error",
        signal: AbortSignal.timeout(remainingMs),
      });
    } catch (error) {
      if (attempt < MAX_RETRIES && Date.now() < deadline) {
        if (await waitBeforeRetry(attempt, deadline)) continue;
      }
      return {
        error:
          isTimeoutError(error) || Date.now() >= deadline
            ? timeoutMessage()
            : "Network error while calling DeepSeek API.",
      };
    }

    if (!response.ok) {
      const detail = await readErrorMessage(response);
      if (isRetryableStatus(response.status) && attempt < MAX_RETRIES) {
        if (await waitBeforeRetry(attempt, deadline)) continue;
      }
      return {
        error: detail
          ? `DeepSeek API request failed (HTTP ${response.status}): ${detail}`
          : `DeepSeek API request failed (HTTP ${response.status}).`,
      };
    }

    try {
      return { data: responseSchema.parse(await response.json()) };
    } catch (error) {
      if (error instanceof z.ZodError) {
        structuredLogger.warn("deepseek_web_response_invalid", {
          operation: endpoint === SEARCH_ENDPOINT ? "search" : "fetch",
          status: response.status,
          issues: error.issues.slice(0, 20).map(({ code, message, path }) => ({
            code,
            message: message.slice(0, 200),
            path,
          })),
        });
      }
      return { error: "DeepSeek API returned an invalid response." };
    }
  }

  return { error: "DeepSeek API request failed after retries." };
}

async function readErrorMessage(
  response: Response,
): Promise<string | undefined> {
  const raw = await response.text().catch(() => "");
  if (!raw) return undefined;

  try {
    const body: unknown = JSON.parse(raw);
    if (typeof body !== "object" || body === null) return undefined;
    const record = body as {
      error?: string | { message?: unknown };
      message?: unknown;
    };
    const message =
      typeof record.error === "string"
        ? record.error
        : typeof record.error?.message === "string"
          ? record.error.message
          : typeof record.message === "string"
            ? record.message
            : undefined;
    return message ? redactProviderDetail(message).slice(0, 300) : undefined;
  } catch {
    return undefined;
  }
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || (status >= 500 && status <= 599);
}

async function waitBeforeRetry(attempt: number, deadline: number) {
  const delayMs = 1_000 * (attempt + 1);
  if (Date.now() + delayMs >= deadline) return false;
  await new Promise((resolve) => setTimeout(resolve, delayMs));
  return Date.now() < deadline;
}

function isTimeoutError(error: unknown): boolean {
  return error instanceof Error && error.name === "TimeoutError";
}

function timeoutMessage() {
  return `Request timed out after ${REQUEST_TIMEOUT_MS / 1000} seconds.`;
}

function validateFetchUrl(rawUrl: string): string | undefined {
  if (rawUrl.length < 1 || rawUrl.length > 8192) {
    return "URL length must be between 1 and 8192 characters.";
  }

  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return "Invalid URL format.";
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return "URL must use HTTP or HTTPS protocol.";
  }
  if (url.username || url.password) {
    return "URL must not contain username or password.";
  }
  if (isLocalOrPrivateHost(url.hostname)) {
    return "Local and private network URLs are not allowed.";
  }
  return undefined;
}

export function isLocalOrPrivateHost(rawHostname: string): boolean {
  const hostname = rawHostname
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "")
    .toLowerCase();
  if (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal") ||
    hostname.includes("%")
  ) {
    return true;
  }

  const version = isIP(hostname);
  if (version === 4) return isNonPublicIPv4(hostname);
  if (version === 6) return isNonPublicIPv6(hostname);
  return false;
}

function isNonPublicIPv4(hostname: string): boolean {
  const [first = 0, second = 0] = hostname.split(".").map(Number);
  return (
    first === 0 ||
    first === 10 ||
    first === 127 ||
    (first === 100 && second >= 64 && second <= 127) ||
    (first === 169 && second === 254) ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    (first === 198 && (second === 18 || second === 19)) ||
    first >= 224
  );
}

function isNonPublicIPv6(hostname: string): boolean {
  return (
    hostname === "::" ||
    hostname === "::1" ||
    hostname.startsWith("::ffff:") ||
    hostname.startsWith("fc") ||
    hostname.startsWith("fd") ||
    /^fe[89ab]/.test(hostname) ||
    hostname.startsWith("fec") ||
    hostname.startsWith("ff")
  );
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}
