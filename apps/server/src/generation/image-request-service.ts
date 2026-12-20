import {
  canonicalImageRequestSchema,
  getDefaultImageQuality,
  imageGenerationPayloadSchema,
  imageModelSupportsAspectRatio,
} from "@zora/shared";
import { z } from "zod";
import { assertCapabilities } from "./image-capabilities.js";
import { assertImageOutputFormatSupported } from "./image-generation.js";
import { parseImageRequestOptions } from "./image-request.js";
import {
  getAvailableImageModels,
  getDefaultImageModelId,
  getFirstImageProvider,
  getImageProvider,
  resolveImageProviderName,
} from "./providers/registry.js";
import type { ImageGenerateParams, ImageProvider, ModelInfo } from "./types.js";
import { GenerationError } from "./utils.js";

export type PreparedImageRequest = {
  model: string;
  providerName: string;
  provider: ImageProvider;
  modelInfo: ModelInfo;
  params: ImageGenerateParams;
};

function toCamel(value: Record<string, unknown>): Record<string, unknown> {
  const map: Record<string, string> = {
    aspect_ratio: "aspectRatio",
    aspect_ratio_mode: "aspectRatioMode",
    input_fidelity: "inputFidelity",
    output_format: "outputFormat",
    output_compression: "outputCompression",
    frame_count: "frameCount",
    frame_duration_ms: "frameDurationMs",
    input_images: "inputImages",
    thinking_level: "thinkingLevel",
  };
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [map[key] ?? key, item]),
  );
}

export function prepareCanonicalImageRequest(
  rawInput: unknown,
  options: {
    defaultModel?: string;
    providerName?: string;
  } = {},
): PreparedImageRequest {
  const source = toCamel(z.record(z.string(), z.unknown()).parse(rawInput));
  const {
    prompt,
    model: requestedModel,
    title: _title,
    placement: _placement,
    node_id: _nodeId,
    region_edit: _regionEdit,
    project_id: _projectId,
    canvas_id: _canvasId,
    session_id: _sessionId,
    thread_id: _threadId,
    idempotency_key: _idempotencyKey,
    ...optionSource
  } = source;
  const model =
    typeof requestedModel === "string" && requestedModel
      ? requestedModel
      : (options.defaultModel ?? getDefaultImageModelId());
  if (!model)
    throw new GenerationError(
      "image",
      "model_not_found",
      "No image generation model is configured.",
    );
  const listedModel = getAvailableImageModels().find(
    (candidate) => candidate.id === model,
  );
  let providerName = options.providerName;
  let provider: ImageProvider;
  let modelInfo: ModelInfo;
  if (listedModel) {
    providerName ??= resolveImageProviderName(model);
    provider = getImageProvider(providerName);
    modelInfo = listedModel;
  } else if (options.providerName) {
    providerName = options.providerName;
    provider = getImageProvider(providerName);
    modelInfo = {
      id: model,
      displayName: model,
      description: "Unlisted custom image model",
    };
  } else if (model === getDefaultImageModelId()) {
    provider =
      getFirstImageProvider() ??
      (() => {
        throw new GenerationError(
          "image",
          "model_not_found",
          `No provider registered for image model: ${model}`,
        );
      })();
    providerName = provider.name;
    modelInfo = {
      id: model,
      displayName: model,
      description: "Unlisted default image model",
    };
  } else {
    throw new GenerationError(
      "image",
      "model_not_found",
      `No provider registered for image model: ${model}`,
    );
  }
  const input = canonicalImageRequestSchema.parse(optionSource);
  assertCapabilities(modelInfo.imageCapabilities, input);
  let parsedOptions: ReturnType<typeof parseImageRequestOptions>;
  try {
    parsedOptions = parseImageRequestOptions({
      ...input,
      ...(!input.resolution && modelInfo.imageCapabilities?.resolutions.length
        ? {
            resolution:
              input.outputFormat === "gif" &&
              modelInfo.imageCapabilities.resolutions.includes("auto")
                ? "auto"
                : (modelInfo.imageCapabilities.defaultResolution ??
                  modelInfo.imageCapabilities.resolutions[0]),
          }
        : {}),
      ...(!input.quality && modelInfo.imageCapabilities?.qualities.length
        ? {
            quality: getDefaultImageQuality(modelInfo.imageCapabilities),
          }
        : {}),
      ...(!input.thinkingLevel &&
      modelInfo.imageCapabilities?.thinkingLevels?.length
        ? {
            thinkingLevel:
              modelInfo.imageCapabilities.defaultThinkingLevel ??
              (modelInfo.imageCapabilities.thinkingLevels.includes("medium")
                ? "medium"
                : modelInfo.imageCapabilities.thinkingLevels[0]),
          }
        : {}),
      model,
      svg: input.svg as ImageGenerateParams["svg"],
    });
  } catch (error) {
    if (error instanceof GenerationError) throw error;
    throw new GenerationError(
      "image",
      "invalid_input",
      error instanceof Error ? error.message : "Invalid image options.",
    );
  }
  const {
    aspectRatio: parsedAspectRatio,
    ratio: parsedRatio,
    quality: parsedQuality,
    resolution: parsedResolution,
    thinkingLevel: parsedThinkingLevel,
    ...parsedWithoutDefaults
  } = parsedOptions;
  const optionsForProvider = {
    ...parsedWithoutDefaults,
    ...(input.quality !== undefined ||
    modelInfo.imageCapabilities?.qualities.length
      ? { quality: parsedQuality }
      : {}),
    ...(input.resolution !== undefined ||
    modelInfo.imageCapabilities?.resolutions.length
      ? { resolution: parsedResolution }
      : {}),
    ...(input.thinkingLevel !== undefined ||
    modelInfo.imageCapabilities?.thinkingLevels?.length
      ? { thinkingLevel: parsedThinkingLevel }
      : {}),
  };
  // Do not persist defaults for capabilities the selected model does not have.
  const aspectRatio = input.aspectRatioMode
    ? undefined
    : (input.aspectRatio ?? parsedAspectRatio);
  const params: ImageGenerateParams = {
    prompt: typeof prompt === "string" ? prompt : "",
    model,
    ...optionsForProvider,
    ...(input.aspectRatioMode
      ? { aspectRatioMode: input.aspectRatioMode }
      : parsedRatio !== undefined
        ? { ratio: parsedRatio }
        : {}),
    ...(aspectRatio !== undefined &&
    imageModelSupportsAspectRatio(modelInfo.imageCapabilities)
      ? { aspectRatio }
      : {}),
    ...(input.inputImages?.length ? { inputImages: input.inputImages } : {}),
  };
  assertImageOutputFormatSupported(provider, params);
  return { model, providerName, provider, modelInfo, params };
}

export function toImageJobPayload(
  prepared: PreparedImageRequest,
  meta: Record<string, unknown> = {},
) {
  const params = prepared.params;
  return {
    ...meta,
    prompt: params.prompt,
    model: prepared.model,
    ...(params.quality !== undefined ? { quality: params.quality } : {}),
    ...(params.thinkingLevel !== undefined
      ? { thinking_level: params.thinkingLevel }
      : {}),
    ...(params.resolution !== undefined
      ? { resolution: params.resolution }
      : {}),
    ...(params.aspectRatioMode
      ? { aspect_ratio_mode: params.aspectRatioMode }
      : {}),
    ...(params.aspectRatio !== undefined
      ? { aspect_ratio: params.aspectRatio }
      : {}),
    ...(params.size !== undefined ? { size: params.size } : {}),
    ...(params.inputFidelity !== undefined
      ? { input_fidelity: params.inputFidelity }
      : {}),
    ...(params.outputFormat !== undefined
      ? { output_format: params.outputFormat }
      : {}),
    ...(params.n !== undefined ? { n: params.n } : {}),
    ...(params.background !== undefined
      ? { background: params.background }
      : {}),
    ...(params.outputCompression !== undefined
      ? { output_compression: params.outputCompression }
      : {}),
    ...(params.complexity !== undefined
      ? { complexity: params.complexity }
      : {}),
    ...(params.moderation !== undefined
      ? { moderation: params.moderation }
      : {}),
    ...(params.frameCount !== undefined
      ? { frame_count: params.frameCount }
      : {}),
    ...(params.frameDurationMs !== undefined
      ? { frame_duration_ms: params.frameDurationMs }
      : {}),
    ...(params.svg !== undefined ? { svg: params.svg } : {}),
    ...(params.inputImages !== undefined
      ? { input_images: params.inputImages }
      : {}),
  };
}

export function fromImageJobPayload(
  rawPayload: unknown,
  options: { providerName?: string } = {},
): PreparedImageRequest {
  const payload = imageGenerationPayloadSchema.parse(rawPayload);
  const providerName =
    options.providerName ??
    (payload.model
      ? (() => {
          try {
            return resolveImageProviderName(payload.model);
          } catch {
            return undefined;
          }
        })()
      : undefined);
  return prepareCanonicalImageRequest(
    {
      ...toCamel(payload),
      prompt: payload.prompt,
      model: payload.model,
    },
    providerName ? { providerName } : {},
  );
}
