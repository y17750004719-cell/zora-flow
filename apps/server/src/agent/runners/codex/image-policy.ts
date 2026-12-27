import type { ExternalAgentRunContext } from "../types.js";

export function allowsNativeImageGeneration(
  request: ExternalAgentRunContext["request"],
) {
  return (
    request.imageGenerationPreference?.mode !== "manual" &&
    !request.mentions?.some((mention) => mention.mentionType === "image-model")
  );
}
