import { z } from "zod";

export function supportsAgentNativeImageGeneration(engine: string | undefined) {
  return engine === "codex" || engine === "antigravity-acp";
}
import {
  imageOutputFields,
  imageOutputFormatField,
  imageThinkingLevelField,
} from "./image-option-fields.js";

export const imagePreferenceParamsSchema = z.object({
  aspectRatio: z.string().min(1).optional(),
  resolution: z.string().min(1).optional(),
  quality: z.string().min(1).optional(),
  thinkingLevel: imageThinkingLevelField,
  outputFormat: imageOutputFormatField,
  ...imageOutputFields,
});

export const videoPreferenceParamsSchema = z.object({
  aspectRatio: z.string().min(1).optional(),
  resolution: z.string().min(1).optional(),
  duration: z.number().int().min(1).max(600).optional(),
  enableAudio: z.boolean().optional(),
  providerOptions: z.record(z.record(z.unknown())).optional(),
});

const preferenceFields = {
  mode: z.enum(["auto", "manual"]),
  models: z.array(z.string().min(1)).transform((models) => models.slice(0, 1)),
};
export const imageGenerationPreferenceSchema = z.object({
  ...preferenceFields,
  mode: z.enum(["auto", "agent-native", "manual"]),
  params: imagePreferenceParamsSchema.optional(),
});
export const videoGenerationPreferenceSchema = z.object({
  ...preferenceFields,
  params: videoPreferenceParamsSchema.optional(),
});
export type ImageGenerationPreference = z.infer<
  typeof imageGenerationPreferenceSchema
>;
export type VideoGenerationPreference = z.infer<
  typeof videoGenerationPreferenceSchema
>;
export type ImagePreferenceParams = z.infer<typeof imagePreferenceParamsSchema>;
export type VideoPreferenceParams = z.infer<typeof videoPreferenceParamsSchema>;

function readStoredPreference(raw: string | null): unknown {
  if (!raw) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

export function parseStoredImagePreference(
  raw: string | null,
): ImageGenerationPreference | undefined {
  const result = imageGenerationPreferenceSchema.safeParse(
    readStoredPreference(raw),
  );
  return result.success ? result.data : undefined;
}

export function parseStoredVideoPreference(
  raw: string | null,
): VideoGenerationPreference | undefined {
  const result = videoGenerationPreferenceSchema.safeParse(
    readStoredPreference(raw),
  );
  return result.success ? result.data : undefined;
}
