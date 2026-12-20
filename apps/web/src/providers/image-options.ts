import {
  IMAGE_ASPECT_RATIO_AUTO,
  IMAGE_RATIOS,
  type ImageGenerationMode,
  type ImageGenerationOptions,
  type ImageModelCapabilities,
  type ImageOutputOptions,
  calculateImageModelSize,
  calculateImageSize,
  formatImageOutputSummary,
  getDefaultImageQuality,
  getImageOutputFormats,
  imageCatalogProtocol,
  nearestImageAspectRatio,
  normalizeCanonicalAspectRatio,
  normalizeImageAspectRatioSelection,
  normalizeImageOutputOptions,
  resolveImageCapabilitiesForProtocol,
  resolveImageModelOptions,
  resolveImageModelProfile,
  resolveImageOptions,
} from "@zora/shared";
import type { ImageModelInfo } from "../lib/server-api";
import { getImageAddon } from "./addons";

export type ImageSettingsValue = ImageOutputOptions &
  Pick<ImageGenerationOptions, "quality" | "aspectRatio" | "resolution"> & {
    size?: string | undefined;
    inputFidelity?: "high" | "low" | undefined;
  };

export function getImageOutputSummary(
  model: ImageModelInfo | undefined,
  value: ImageSettingsValue,
  quality?: string,
): string | undefined {
  return formatImageOutputSummary(model?.imageCapabilities, value, quality);
}

export function normalizeImageOutputOptionsForModel(
  model: ImageModelInfo | undefined,
  value: ImageSettingsValue,
  mode: ImageGenerationMode = "text-to-image",
): ImageSettingsValue {
  return {
    ...normalizeImageOutputOptions(model?.imageCapabilities, value, mode),
    ...(value.aspectRatio !== undefined
      ? { aspectRatio: value.aspectRatio }
      : {}),
    ...(value.resolution !== undefined ? { resolution: value.resolution } : {}),
  };
}

export type WorkflowImageSettings = ImageSettingsValue & {
  aspectRatioMode?: "provider" | undefined;
  thinkingLevel?: "minimal" | "medium" | "high" | undefined;
};

export function readWorkflowImageSettings({
  aspectRatio,
  aspectRatioMode,
  resolution,
  thinkingLevel,
  quality,
  outputFormat,
  background,
  outputCompression,
  complexity,
  moderation,
  frameCount,
  frameDurationMs,
  svg,
  size,
  inputFidelity,
}: WorkflowImageSettings): WorkflowImageSettings {
  return {
    aspectRatio,
    aspectRatioMode,
    resolution,
    thinkingLevel,
    quality,
    outputFormat,
    background,
    outputCompression,
    complexity,
    moderation,
    frameCount,
    frameDurationMs,
    svg,
    size,
    inputFidelity,
  };
}

export function normalizeWorkflowImageSettings(
  model: string,
  info: ImageModelInfo | undefined,
  value: WorkflowImageSettings,
  mode: ImageGenerationMode,
): WorkflowImageSettings {
  const caps = getImageModelCapabilities(model, info);
  const output = normalizeImageOutputOptions(caps, value, mode);
  const defaultResolution =
    output.outputFormat === "gif" && caps.resolutions.includes("auto")
      ? "auto"
      : (caps.defaultResolution ?? caps.resolutions[0]);
  const resolution =
    output.outputFormat === "gif" && caps.gif?.requiresAutoSize
      ? "auto"
      : value.resolution && caps.resolutions.includes(value.resolution)
        ? value.resolution
        : defaultResolution;
  const ratios = caps.aspectRatios ?? Object.values(IMAGE_RATIOS);
  const requestedRatio =
    value.aspectRatio ??
    (value.aspectRatioMode === "provider"
      ? IMAGE_ASPECT_RATIO_AUTO
      : undefined);
  const allowCustom = !caps.aspectRatios || caps.supportsCustomSize === true;
  let aspectRatio: string | undefined;
  if (ratios.length) {
    const fallback = ratios.includes("1:1") ? "1:1" : ratios[0];
    if (
      requestedRatio === IMAGE_ASPECT_RATIO_AUTO &&
      (caps.providerAspectRatio ||
        (!info?.imageCapabilities &&
          value.aspectRatio === IMAGE_ASPECT_RATIO_AUTO))
    ) {
      aspectRatio = requestedRatio;
    } else {
      aspectRatio = normalizeImageAspectRatioSelection(requestedRatio, ratios, {
        allowCustom,
      });
      if (!aspectRatio || aspectRatio === IMAGE_ASPECT_RATIO_AUTO) {
        aspectRatio = fallback;
        if (requestedRatio && requestedRatio !== IMAGE_ASPECT_RATIO_AUTO) {
          try {
            aspectRatio = nearestImageAspectRatio(
              normalizeCanonicalAspectRatio(requestedRatio),
              ratios,
            );
          } catch {
            // Stored ratios can predate canonical validation.
          }
        }
      }
    }
  }
  return {
    ...output,
    size: aspectRatio === IMAGE_ASPECT_RATIO_AUTO ? undefined : output.size,
    aspectRatio,
    aspectRatioMode:
      aspectRatio === IMAGE_ASPECT_RATIO_AUTO && caps.providerAspectRatio
        ? value.aspectRatioMode
        : undefined,
    resolution,
    quality: output.quality ?? getDefaultImageQuality(caps),
    thinkingLevel:
      caps.thinkingLevels?.find((level) => level === value.thinkingLevel) ??
      caps.defaultThinkingLevel ??
      caps.thinkingLevels?.[0],
  };
}

type ImageParameters = ImageGenerationOptions &
  ImageOutputOptions & { model?: string };

function catalogInputFor(input: ImageParameters, info?: ImageModelInfo) {
  const native = {
    ...input,
    model: info?.capabilityModel ?? info?.model ?? input.model,
  };
  const protocol =
    imageCatalogProtocol(info?.protocol) ??
    (info
      ? undefined
      : resolveImageModelProfile(native.model ?? "")?.defaultProtocol);
  return { native, protocol };
}

export function resolveImageOptionsForModel(
  input: ImageParameters,
  info?: ImageModelInfo,
) {
  const addon = getImageAddon(input.model);
  if (addon) return addon.resolveImageOptions(input);
  const { native, protocol } = catalogInputFor(input, info);
  return protocol
    ? resolveImageModelOptions(native, protocol)
    : resolveImageOptions(input);
}

export function calculateImageSizeForModel(
  input: ImageParameters,
  info?: ImageModelInfo,
) {
  const addon = getImageAddon(input.model);
  if (addon) return addon.calculateImageSize(input);
  const { native, protocol } = catalogInputFor(input, info);
  if (protocol) return calculateImageModelSize(native, protocol);
  const options = resolveImageOptions(input);
  return calculateImageSize(
    options.ratio,
    options.resolution,
    options.customRatio,
  );
}

// Legacy canvas nodes can render before their model catalog arrives.
export function getImageModelCapabilities(
  model: string,
  info?: ImageModelInfo,
): ImageModelCapabilities {
  if (info?.imageCapabilities) return info.imageCapabilities;
  const native = info?.capabilityModel ?? info?.model ?? model;
  const addon = getImageAddon(model);
  if (addon) return addon.getImageCapabilities(native).imageCapabilities;
  return resolveImageCapabilitiesForProtocol(
    native,
    imageCatalogProtocol(info?.protocol),
  );
}

export function getImageParameterChoices(
  model: string,
  info?: ImageModelInfo,
  mode: ImageGenerationMode = "text-to-image",
) {
  const caps = getImageModelCapabilities(model, info);
  const ratios = caps.aspectRatios
    ? Object.fromEntries(
        caps.aspectRatios.map((ratio) => [
          Object.entries(IMAGE_RATIOS).find(
            ([, value]) => value === ratio,
          )?.[0] ?? ratio,
          ratio,
        ]),
      )
    : { ...IMAGE_RATIOS };
  return {
    ratios,
    resolutions: caps.resolutions,
    formats: getImageOutputFormats(caps, mode),
    qualities: caps.qualities,
  };
}
