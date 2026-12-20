import {
  EXACT_IMAGE_SIZE_PATTERN,
  IMAGE_BACKGROUNDS,
  IMAGE_COMPLEXITY_LEVELS,
  IMAGE_INPUT_FIDELITIES,
  IMAGE_MODERATION_LEVELS,
  IMAGE_OUTPUT_FORMATS,
  IMAGE_SVG_REASONING_EFFORTS,
  IMAGE_THINKING_LEVELS,
  type ImageGenerationOptions,
  calculateImageSize,
  resolveImageOptions,
} from "@zora/shared";
import { z } from "zod";
import { validateImageProviderOptions } from "./providers/image-options.js";
export const imageGenerationFields = {
  aspectRatio: z.string().optional(),
  size: z.string().regex(EXACT_IMAGE_SIZE_PATTERN).optional(),
  inputFidelity: z.enum(IMAGE_INPUT_FIDELITIES).optional(),
  resolution: z
    .enum(["1k", "2k", "4k", "8k", "auto"])
    .optional()
    .describe(
      "Output resolution, independent of quality. Omit to let the selected image model choose its default. For GIF, auto is the usual default. Use a fixed GIF resolution only when the user explicitly requests it. If it conflicts with the frame count, explain the limitation and proposed adjustment before changing user-specified parameters; ask the user when the dimensions are a hard requirement.",
    ),
  quality: z
    .enum(["auto", "low", "medium", "high", "xhigh", "max"])
    .optional()
    .describe(
      "Sampling quality, independent of resolution. Only set when explicitly requested and the selected model supports sampling quality.",
    ),
  thinkingLevel: z
    .enum(IMAGE_THINKING_LEVELS)
    .optional()
    .describe(
      "Thinking level for Gemini Nano Banana 2.1 and 3 (default: medium).",
    ),
};

export const imageOutputFields = {
  outputFormat: z.enum(IMAGE_OUTPUT_FORMATS).optional(),
  n: z.number().int().min(1).max(10).optional(),
  background: z.enum(IMAGE_BACKGROUNDS).optional(),
  outputCompression: z.number().int().min(0).max(100).optional(),
  complexity: z.enum(IMAGE_COMPLEXITY_LEVELS).optional(),
  moderation: z.enum(IMAGE_MODERATION_LEVELS).optional(),
  frameCount: z.number().int().min(2).max(16).optional(),
  frameDurationMs: z.number().int().min(20).optional(),
  svg: z
    .object({
      model: z.string().min(1).optional(),
      reasoning: z
        .object({
          effort: z.enum(IMAGE_SVG_REASONING_EFFORTS).optional(),
        })
        .strict()
        .optional(),
    })
    .strict()
    .optional(),
};

export const imageOutputOptionsSchema = z
  .object(imageOutputFields)
  .superRefine(validateImageProviderOptions);

export function validateImageOptions(
  options: ImageGenerationOptions,
  context: z.RefinementCtx,
) {
  try {
    const resolved = resolveImageOptions(options);
    calculateImageSize(
      resolved.ratio,
      resolved.resolution,
      resolved.customRatio,
    );
  } catch (error) {
    context.addIssue({
      code: "custom",
      message: error instanceof Error ? error.message : "Invalid image options",
    });
  }
}

export const imageOptionsSchema = z
  .object({
    ...imageGenerationFields,
    outputFormat: imageOutputFields.outputFormat,
  })
  .superRefine(validateImageOptions)
  .transform(({ outputFormat, ...options }) => ({
    ...options,
    resolution: resolveImageOptions({ ...options, outputFormat }).resolution,
  }));
