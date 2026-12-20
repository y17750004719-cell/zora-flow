import type { TokenUsage } from "@zora/shared";

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object"
    ? (value as Record<string, unknown>)
    : {};
}
function count(...values: unknown[]): number | undefined {
  return values.find(
    (value): value is number =>
      typeof value === "number" && Number.isSafeInteger(value) && value >= 0,
  );
}

export const INTERNAL_MODEL_TAGS = new Set([
  "zora:compaction",
  "zora:visual-critic",
]);

/** Normalize complete request samples, never text deltas or cumulative run totals. */
export function extractUsage(response: unknown): TokenUsage | undefined {
  const message = record(response);
  const metadata = record(message.response_metadata);
  const usage = record(
    message.usage_metadata ??
      message.usage ??
      message.usageMetadata ??
      metadata.usage ??
      metadata.tokenUsage ??
      metadata.usageMetadata,
  );
  const input = count(
    usage.input_tokens,
    usage.prompt_tokens,
    usage.promptTokenCount,
    usage.promptTokens,
  );
  const visible = count(
    usage.output_tokens,
    usage.completion_tokens,
    usage.candidatesTokenCount,
    usage.completionTokens,
  );
  if (input === undefined || visible === undefined) return undefined;
  const inputDetails = record(
    usage.input_token_details ??
      usage.input_tokens_details ??
      usage.prompt_tokens_details,
  );
  const outputDetails = record(
    usage.output_token_details ??
      usage.output_tokens_details ??
      usage.completion_tokens_details,
  );
  const cachedInputTokens = count(
    inputDetails.cache_read,
    inputDetails.cached_tokens,
    usage.cachedContentTokenCount,
    usage.prompt_cache_hit_tokens,
  );
  const cacheWriteInputTokens = count(
    inputDetails.cache_creation,
    usage.cache_creation_input_tokens,
  );
  const reasoningOutputTokens = count(
    outputDetails.reasoning,
    outputDetails.reasoning_tokens,
    usage.thoughtsTokenCount,
  );
  // Native Gemini candidates exclude thoughts; LangChain output_tokens already includes them.
  const outputTokens =
    usage.candidatesTokenCount !== undefined
      ? visible + (reasoningOutputTokens ?? 0)
      : visible;
  const totalTokens =
    count(usage.total_tokens, usage.totalTokenCount, usage.totalTokens) ??
    input + outputTokens;
  return {
    inputTokens: input,
    outputTokens,
    totalTokens,
    ...(cachedInputTokens === undefined
      ? {}
      : { cachedInputTokens: Math.min(cachedInputTokens, input) }),
    ...(cacheWriteInputTokens === undefined
      ? {}
      : { cacheWriteInputTokens: Math.min(cacheWriteInputTokens, input) }),
    ...(reasoningOutputTokens === undefined
      ? {}
      : {
          reasoningOutputTokens: Math.min(reasoningOutputTokens, outputTokens),
        }),
  };
}

export function addUsage(a: TokenUsage | undefined, b: TokenUsage): TokenUsage {
  return {
    inputTokens: (a?.inputTokens ?? 0) + b.inputTokens,
    outputTokens: (a?.outputTokens ?? 0) + b.outputTokens,
    totalTokens: (a?.totalTokens ?? 0) + b.totalTokens,
    ...((a?.cachedInputTokens ?? b.cachedInputTokens) === undefined
      ? {}
      : {
          cachedInputTokens:
            (a?.cachedInputTokens ?? 0) + (b.cachedInputTokens ?? 0),
        }),
    ...((a?.cacheWriteInputTokens ?? b.cacheWriteInputTokens) === undefined
      ? {}
      : {
          cacheWriteInputTokens:
            (a?.cacheWriteInputTokens ?? 0) + (b.cacheWriteInputTokens ?? 0),
        }),
    ...((a?.reasoningOutputTokens ?? b.reasoningOutputTokens) === undefined
      ? {}
      : {
          reasoningOutputTokens:
            (a?.reasoningOutputTokens ?? 0) + (b.reasoningOutputTokens ?? 0),
        }),
  };
}

/** Missing provider detail is unknown, rather than a reported zero. */
export function sumReportedUsage(usages: TokenUsage[]): TokenUsage | undefined {
  const total = usages.reduce<TokenUsage | undefined>(
    (sum, usage) => addUsage(sum, usage),
    undefined,
  );
  if (!total) return undefined;
  for (const key of [
    "cachedInputTokens",
    "cacheWriteInputTokens",
    "reasoningOutputTokens",
  ] as const)
    if (usages.some((usage) => usage[key] === undefined)) delete total[key];
  return total;
}
