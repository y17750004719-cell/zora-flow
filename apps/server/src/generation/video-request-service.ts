import {
  type CanonicalVideoRequest,
  type MediaPlacementContext,
  type VideoGenerationPayload,
  canonicalVideoRequestSchema,
} from "@zora/shared";
import {
  getAvailableVideoModels,
  getDefaultVideoModelId,
  getVideoProvider,
} from "./providers/registry.js";
import type { AvailableVideoModel } from "./providers/registry.js";
import type { VideoGenerateParams, VideoProvider } from "./types.js";
import { GenerationError } from "./utils.js";

export function fromVideoJobPayload(
  payload: VideoGenerationPayload,
): CanonicalVideoRequest {
  return {
    prompt: payload.prompt,
    model: payload.model,
    duration: payload.duration,
    resolution: payload.resolution,
    aspectRatio: payload.aspect_ratio,
    inputImages: payload.input_images,
    inputVideo: payload.input_video,
    enableAudio: payload.enable_audio,
    providerOptions: payload.provider_options,
  };
}

export function toVideoJobPayload(
  { params }: { params: VideoGenerateParams },
  metadata: {
    node_id?: string;
    title?: string;
    placement?: MediaPlacementContext;
  } = {},
) {
  return {
    ...metadata,
    prompt: params.prompt,
    model: params.model,
    ...(params.duration !== undefined ? { duration: params.duration } : {}),
    ...(params.resolution !== undefined
      ? { resolution: params.resolution }
      : {}),
    ...(params.aspectRatio !== undefined
      ? { aspect_ratio: params.aspectRatio }
      : {}),
    ...(params.inputImages?.length ? { input_images: params.inputImages } : {}),
    ...(params.inputVideo !== undefined
      ? { input_video: params.inputVideo }
      : {}),
    ...(params.enableAudio !== undefined
      ? { enable_audio: params.enableAudio }
      : {}),
    ...(params.providerOptions !== undefined
      ? { provider_options: params.providerOptions }
      : {}),
  };
}

export function prepareCanonicalVideoRequest(
  raw: CanonicalVideoRequest,
  models = getAvailableVideoModels(),
  providerName?: string,
): {
  params: VideoGenerateParams;
  provider: VideoProvider;
  providerName: string;
} {
  const {
    keyframes,
    inputImages,
    model: requestedModel,
    ...input
  } = canonicalVideoRequestSchema.parse(raw);
  const id = requestedModel ?? getDefaultVideoModelId(models);
  const model = models.find(
    (candidate) =>
      candidate.id === id &&
      (!providerName || candidate.provider === providerName),
  );
  if (!model)
    throw new GenerationError(
      "video",
      "model_not_found",
      id
        ? `Video model is not available: ${id}`
        : "No video generation model is configured.",
    );
  const images = [
    ...(inputImages ?? []),
    ...(keyframes ?? [])
      .slice()
      .sort((a, b) => a.frame - b.frame)
      .map(({ image }) => image),
  ];
  const defaultResolution = model.limits?.allowedResolutions?.[0] ?? "720p";
  const params = {
    ...input,
    model: model.id,
    ...(images.length ? { inputImages: images } : {}),
    ...(input.duration === undefined &&
    model.limits &&
    !model.limits.durationMode
      ? {
          duration:
            model.limits.defaultDuration ??
            model.limits.allowedDurations?.[0] ??
            Math.min(5, model.limits.maxDuration),
        }
      : {}),
    ...(input.resolution === undefined && model.limits
      ? { resolution: defaultResolution }
      : {}),
    ...(input.aspectRatio === undefined && model.limits
      ? { aspectRatio: model.limits.allowedAspectRatios?.[0] ?? "16:9" }
      : {}),
    ...(input.enableAudio === undefined &&
    model.capabilities?.audio &&
    model.capabilities.audioToggle !== false
      ? { enableAudio: true }
      : {}),
  } satisfies VideoGenerateParams;
  const invalid = validateCapabilities(params, model);
  if (invalid)
    throw new GenerationError(model.provider, "invalid_input", invalid);
  const provider = getVideoProvider(model.provider);
  if (
    params.providerOptions &&
    Object.keys(params.providerOptions).length &&
    !provider.validateParams
  )
    throw new GenerationError(
      model.provider,
      "invalid_input",
      "This model does not support providerOptions.",
    );
  if (!model.capabilities && !provider.validateParams && !params.prompt.trim())
    throw new GenerationError(
      model.provider,
      "invalid_input",
      "Prompt is required.",
    );
  try {
    provider.validateParams?.(params);
  } catch (error) {
    if (error instanceof GenerationError) throw error;
    throw new GenerationError(
      model.provider,
      "invalid_input",
      error instanceof Error ? error.message : "Invalid provider fields.",
    );
  }
  return { params, provider, providerName: model.provider };
}

function validateCapabilities(
  input: VideoGenerateParams,
  model: AvailableVideoModel,
): string | undefined {
  if (!model.capabilities || !model.limits) return;
  if (!input.prompt.trim()) return "A video prompt is required";
  if (
    !input.inputImages?.length &&
    !input.inputVideo &&
    !model.capabilities.textToVideo
  )
    return `${model.displayName} requires reference media`;
  if (
    input.enableAudio !== undefined &&
    (!model.capabilities.audio ||
      (input.enableAudio === false && model.capabilities.audioToggle === false))
  )
    return `${model.displayName} does not support audio settings`;
  if (input.duration !== undefined && input.duration < 1)
    return "Video duration must be positive";
  if (input.inputImages?.length && !model.capabilities.imageToVideo) {
    return `${model.displayName} does not support image-to-video input`;
  }
  if ((input.inputImages?.length ?? 0) > model.limits.maxInputImages) {
    return `${model.displayName} accepts at most ${model.limits.maxInputImages} input image(s)`;
  }
  if (input.inputVideo && !model.capabilities.videoToVideo) {
    return `${model.displayName} does not support reference-video input`;
  }
  if (
    input.duration !== undefined &&
    input.duration > model.limits.maxDuration &&
    !model.limits.durationMode
  ) {
    return `${model.displayName} supports at most ${model.limits.maxDuration} seconds`;
  }
  if (
    input.duration !== undefined &&
    !model.limits.durationMode &&
    model.limits.allowedDurations &&
    !model.limits.allowedDurations.includes(input.duration)
  ) {
    return `${model.displayName} supports durations: ${model.limits.allowedDurations.join(", ")} seconds`;
  }

  if (
    model.limits.allowedResolutions &&
    input.resolution !== undefined &&
    !model.limits.allowedResolutions.includes(input.resolution)
  )
    return `${model.displayName} supports resolutions: ${model.limits.allowedResolutions.join(", ")}`;
  if (
    model.limits.allowedAspectRatios &&
    input.aspectRatio !== undefined &&
    !model.limits.allowedAspectRatios.includes(input.aspectRatio)
  )
    return `${model.displayName} supports ratios: ${model.limits.allowedAspectRatios.join(", ")}`;
  const requestedResolution =
    input.resolution === "4k" ? "2160p" : input.resolution;
  const resolutionRank = {
    "360p": -1,
    "480p": 0,
    "720p": 1,
    "1080p": 2,
    "2160p": 3,
  } as const;
  if (
    requestedResolution !== undefined &&
    (!(requestedResolution in resolutionRank) ||
      resolutionRank[requestedResolution as keyof typeof resolutionRank] >
        resolutionRank[model.limits.maxResolution])
  ) {
    return `${model.displayName} supports up to ${model.limits.maxResolution}`;
  }

  return undefined;
}
