import { sanitizeReusableVideoMetadata } from "@zora/addon-zhenzhen/server/video-models";
import {
  IMAGE_ASPECT_RATIO_AUTO,
  IMAGE_RATIOS,
  type ImageGenerationPreference,
  type MediaGenerationDetails,
  type VideoGenerationPreference,
  imageModelSupportsAspectRatio,
  normalizeCanonicalAspectRatio,
  publicMediaModel,
  readMediaGenerationParams,
  readMediaVideoPluginParams,
} from "@zora/shared";
import { getVideoAddon } from "../addons/registry.js";
import type { PreparedImageRequest } from "../generation/image-request-service.js";
import type { AvailableVideoModel } from "../generation/providers/registry.js";
import type { VideoGenerateParams } from "../generation/types.js";

export type MediaModelSource = MediaGenerationDetails["modelSource"];

export function mediaDetails(
  medium: MediaGenerationDetails["medium"],
  modelSource: MediaModelSource,
  model: string | undefined,
  task: { inputImages?: string[] | undefined; inputVideo?: string | undefined },
): MediaGenerationDetails {
  return {
    version: 1,
    medium,
    preferenceMode: modelSource === "manual_preference" ? "manual" : "auto",
    modelSource,
    model: publicMediaModel(model),
    submission: "not_submitted",
    task: {
      inputImageCount: task.inputImages?.length ?? 0,
      hasInputVideo: Boolean(task.inputVideo),
    },
    effective: {},
  };
}

function preparedRatio({ params }: PreparedImageRequest) {
  // Some provider option parsers return their resolved ratio preset.
  const ratio = "ratio" in params ? params.ratio : undefined;
  return typeof ratio === "string" && Object.hasOwn(IMAGE_RATIOS, ratio)
    ? IMAGE_RATIOS[ratio as keyof typeof IMAGE_RATIOS]
    : undefined;
}

export function imageGenerationDetails(
  details: MediaGenerationDetails,
  preference?: ImageGenerationPreference,
  prepared?: PreparedImageRequest,
): MediaGenerationDetails {
  return {
    ...details,
    ...(preference?.mode === "manual"
      ? {
          selected: readMediaGenerationParams({
            ...preference.params,
            svg: preference.params?.svg
              ? {
                  ...preference.params.svg,
                  model: publicMediaModel(preference.params.svg.model),
                }
              : undefined,
          }),
        }
      : {}),
    ...(prepared
      ? {
          modelDisplayName: publicMediaModel(prepared.modelInfo.displayName),
          effective: readMediaGenerationParams({
            ...prepared.params,
            aspectRatio:
              prepared.params.size ||
              !imageModelSupportsAspectRatio(
                prepared.modelInfo.imageCapabilities,
              )
                ? undefined
                : prepared.params.aspectRatio
                  ? normalizeCanonicalAspectRatio(prepared.params.aspectRatio)
                  : prepared.params.aspectRatioMode === "provider"
                    ? IMAGE_ASPECT_RATIO_AUTO
                    : preparedRatio(prepared),
            svg: prepared.params.svg
              ? {
                  ...prepared.params.svg,
                  model: publicMediaModel(prepared.params.svg.model),
                }
              : undefined,
          }),
        }
      : {}),
  };
}

function videoParams(
  model: string,
  params: Record<string, unknown> & {
    providerOptions?: Record<string, unknown> | undefined;
  },
) {
  const namespace = params.providerOptions?.zhenzhen;
  const metadata =
    namespace && typeof namespace === "object" && "metadata" in namespace
      ? namespace.metadata
      : undefined;
  const reusable = getVideoAddon(model)
    ? sanitizeReusableVideoMetadata(model.split(":").at(-1) ?? model, metadata)
    : {};
  return readMediaGenerationParams({
    ...params,
    pluginOptions: readMediaVideoPluginParams(reusable),
  });
}

export function videoGenerationDetails(
  details: MediaGenerationDetails,
  model: string,
  preference?: VideoGenerationPreference,
  params?: VideoGenerateParams,
  info?: AvailableVideoModel,
): MediaGenerationDetails {
  return {
    ...details,
    ...(preference?.mode === "manual"
      ? { selected: videoParams(model, preference.params ?? {}) }
      : {}),
    ...(params
      ? {
          modelDisplayName: publicMediaModel(info?.displayName),
          effective: videoParams(model, { ...params }),
          ...((
            info?.limits ??
            (
              info?.details as
                | { limits?: AvailableVideoModel["limits"] }
                | undefined
            )?.limits
          )?.durationMode === "auto" && params.duration === undefined
            ? { automaticDuration: true as const }
            : {}),
        }
      : {}),
  };
}
