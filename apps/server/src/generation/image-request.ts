import {
  calculateImageModelSize,
  imageCatalogProtocol,
  resolveImageCapabilitiesForProtocol,
  resolveImageModelOptions,
  resolveImageModelProfile,
  resolveOpenAIWireSpec,
} from "@zora/shared";
import type { ImageGenerationOptions, ImageOutputOptions } from "@zora/shared";
import { z } from "zod";
import { getImageAddon } from "../addons/registry.js";
import { assertCapabilities } from "./image-capabilities.js";
import {
  imageGenerationFields,
  imageOptionsSchema,
  imageOutputFields,
  imageOutputOptionsSchema,
} from "./image-options.js";
import { getAvailableImageModels } from "./providers/registry.js";
type ImageRequest = ImageGenerationOptions &
  ImageOutputOptions & {
    model?: string | undefined;
    aspectRatioMode?: "provider" | undefined;
    inputImages?: string[] | undefined;
    task?: "upscale" | undefined;
  };

export const imageRequestFields = {
  aspectRatio: z
    .string()
    .optional()
    .describe("Canonical W:H aspect ratio, for example 16:9."),
  size: imageGenerationFields.size.describe(
    "Exact WxH size; available only to canvas/provider-aware callers.",
  ),
  inputFidelity: imageGenerationFields.inputFidelity,
  resolution: z
    .string()
    .optional()
    .describe(
      `${imageGenerationFields.resolution.description} Nano Banana 3 supports 8k. Gemini 3.1 Flash Image and ZHENZHEN Nano Banana 2 also accept 0.5k; Nano Banana Flash/Lite use 1k; Seedream 5.5 also accepts 1.5k.`,
    ),
  quality: z
    .string()
    .optional()
    .describe(
      "Sampling quality defaults to high. Common: auto/low/medium/high. GPT Image 2.5/2.6 Sunburst/Flare and ZHENZHEN support xhigh/max. Use only model-supported values.",
    ),
  thinkingLevel: imageGenerationFields.thinkingLevel,
  ...imageOutputFields,
};

export function parseImageRequestOptions(
  input: ImageRequest,
): ImageGenerationOptions &
  ImageOutputOptions & { ratio?: string | undefined } {
  const addon = getImageAddon(input.model);
  const { aspectRatioMode, ...providerInput } = input;
  if (addon) return addon.parseImageOptions(providerInput);
  const model = getAvailableImageModels().find(
    (item) => item.id === input.model,
  );
  const ruleInput = {
    ...input,
    model: model?.capabilityModel ?? model?.model ?? input.model,
  };
  const ruleModel = ruleInput.model ?? "";
  const route = imageCatalogProtocol(model?.protocol);
  const useOpenAiProfile =
    route === "openai" && resolveImageModelProfile(ruleModel)?.openaiWire;
  const openaiCaps =
    !model || useOpenAiProfile
      ? resolveImageCapabilitiesForProtocol(ruleModel, "openai")
      : undefined;
  const protocol =
    route === "gemini"
      ? route
      : useOpenAiProfile || (!model && openaiCaps?.outputFormats.length)
        ? "openai"
        : undefined;
  if (!protocol)
    return {
      ...imageOptionsSchema.parse(input),
      ...imageOutputOptionsSchema.parse(input),
    };

  if (model?.imageCapabilities)
    assertCapabilities(model.imageCapabilities, input);
  const providerAspectRatio = model?.imageCapabilities?.providerAspectRatio;
  const size =
    protocol === "openai"
      ? calculateImageModelSize(
          {
            ...ruleInput,
            ...(aspectRatioMode && providerAspectRatio === "size-auto"
              ? { resolution: "auto" }
              : {}),
          },
          protocol,
        ).size
      : undefined;
  const resolved = resolveImageModelOptions(ruleInput, protocol);
  if (!("ratio" in resolved)) return resolved;
  const { aspectRatio, ratio, ...options } = resolved;
  return {
    ...options,
    // An auto size on a native GPT model does not send the inferred ratio.
    ...((!aspectRatioMode && size !== "auto") ||
    input.outputFormat === "gif" ||
    !openaiCaps?.outputFormats.length ||
    resolveOpenAIWireSpec(ruleModel).framing === "aspect-ratio"
      ? { aspectRatio, ratio }
      : {}),
    ...imageOutputOptionsSchema.parse(input),
    ...(input.size !== undefined ? { size: input.size } : {}),
    ...(input.inputFidelity !== undefined
      ? { inputFidelity: input.inputFidelity }
      : {}),
  };
}

export function validateImageRequestOptions(
  input: ImageRequest,
  context: z.RefinementCtx,
) {
  try {
    parseImageRequestOptions(input);
  } catch (error) {
    if (error instanceof z.ZodError)
      for (const issue of error.issues) context.addIssue({ ...issue });
    else
      context.addIssue({
        code: "custom",
        message:
          error instanceof Error ? error.message : "Invalid image options",
      });
  }
}
