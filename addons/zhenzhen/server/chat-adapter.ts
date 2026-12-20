import { ChatOpenAICompletions } from "@langchain/openai";
import type { AddonChatModelCreateOptions } from "@zora/addon-sdk";
import { ZHENZHEN_CHAT_CONFIG } from "../config.js";

export function createZhenzhenChatModel(
  options: AddonChatModelCreateOptions & { fetchImpl?: typeof fetch },
): ChatOpenAICompletions {
  const effort = options.thinkingEffort;
  const model = options.modelName.trim().toLowerCase().split("/").at(-1);
  const deepseek = model?.startsWith("deepseek-");
  const reasoningEffort =
    effort && effort !== "default"
      ? effort === "off"
        ? "none"
        : effort === "on"
          ? "medium"
          : effort
      : undefined;
  return new ChatOpenAICompletions({
    apiKey: options.apiKey,
    model: options.modelName,
    maxTokens: options.maxTokens,
    streaming: true,
    ...(reasoningEffort
      ? {
          modelKwargs: {
            reasoning_effort: reasoningEffort,
            ...(deepseek
              ? {
                  thinking: { type: effort === "off" ? "disabled" : "enabled" },
                }
              : {}),
          },
        }
      : {}),
    maxRetries: options.maxRetries ?? 1,
    configuration: {
      baseURL: ZHENZHEN_CHAT_CONFIG.baseUrl,
      ...(options.maxRetries !== undefined
        ? { maxRetries: options.maxRetries }
        : {}),
      ...(options.fetchImpl ? { fetch: options.fetchImpl } : {}),
    },
  });
}
