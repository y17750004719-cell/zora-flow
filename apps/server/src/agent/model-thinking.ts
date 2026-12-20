import {
  type ThinkingEffort,
  resolveChatModelThinkingCapability,
} from "@zora/shared";
import { getProviderAddon } from "../addons/registry.js";
import type { ProviderConnection } from "../config/env.js";

export function resolveAgentThinking(
  model: string,
  protocol: string,
  connection?: ProviderConnection,
) {
  const addon = connection ? getProviderAddon(connection) : undefined;
  return resolveChatModelThinkingCapability({
    model,
    protocol,
    rule: connection?.modelRules?.[model],
    pluginCapability: addon?.getChatModelThinkingCapability?.(model),
  });
}

export function openAIReasoningEffort(effort: ThinkingEffort | undefined) {
  switch (effort) {
    case "off":
      return "none";
    case "on":
      return "medium";
    case "default":
      return undefined;
    default:
      return effort;
  }
}
