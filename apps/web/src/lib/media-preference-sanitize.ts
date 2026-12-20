import { sanitizeReusableVideoMetadata } from "@zora/addon-zhenzhen/server/video-models";
import {
  type ImagePreferenceParams,
  type VideoPreferenceParams,
  imagePreferenceParamsSchema,
  normalizeImageAspectRatioSelection,
  normalizeImageOutputOptions,
  videoPreferenceParamsSchema,
} from "@zora/shared";
import { getVideoAddon } from "../providers/addons";
import { getImageParameterChoices } from "../providers/image-options";
import type { ImageModelInfo, VideoModelInfo } from "./server-api";

export function sanitizeImagePreferenceForModel(
  params: ImagePreferenceParams,
  model: ImageModelInfo,
): ImagePreferenceParams {
  const choices = getImageParameterChoices(model.id, model);
  const caps = model.imageCapabilities;
  const output = normalizeImageOutputOptions(caps, params, "text-to-image");
  return imagePreferenceParamsSchema.parse({
    ...output,
    aspectRatio: normalizeImageAspectRatioSelection(
      params.aspectRatio,
      Object.values(choices.ratios),
    ),
    resolution:
      output.outputFormat === "gif" && caps?.gif?.requiresAutoSize
        ? "auto"
        : params.resolution && choices.resolutions.includes(params.resolution)
          ? params.resolution
          : undefined,
    thinkingLevel:
      params.thinkingLevel &&
      caps?.thinkingLevels?.includes(params.thinkingLevel)
        ? params.thinkingLevel
        : undefined,
  });
}

export function isVideoPreferenceModel(model: VideoModelInfo): boolean {
  const rules = model.rules as { operation?: string } | undefined;
  return !rules?.operation || rules.operation === "generate";
}

export function sanitizeVideoPreferenceForModel(
  params: VideoPreferenceParams,
  model: VideoModelInfo,
): VideoPreferenceParams {
  const limits = model.limits;
  const reusable = getVideoAddon(model.id)
    ? sanitizeReusableVideoMetadata(
        model.model ?? model.id.split(":").slice(1).join(":"),
        params.providerOptions?.zhenzhen?.metadata,
      )
    : {};
  return videoPreferenceParamsSchema.parse({
    aspectRatio:
      params.aspectRatio &&
      (!limits?.allowedAspectRatios ||
        limits.allowedAspectRatios.includes(params.aspectRatio))
        ? params.aspectRatio
        : undefined,
    resolution:
      params.resolution &&
      (!limits?.allowedResolutions ||
        limits.allowedResolutions.includes(params.resolution))
        ? params.resolution
        : undefined,
    duration:
      params.duration !== undefined &&
      !limits?.durationMode &&
      (!limits || params.duration <= limits.maxDuration) &&
      (!limits?.allowedDurations ||
        limits.allowedDurations.includes(params.duration))
        ? params.duration
        : undefined,
    enableAudio:
      model.capabilities?.audio && model.capabilities.audioToggle !== false
        ? params.enableAudio
        : undefined,
    providerOptions: Object.keys(reusable).length
      ? { zhenzhen: { metadata: reusable } }
      : undefined,
  });
}
