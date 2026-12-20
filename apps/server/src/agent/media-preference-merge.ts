import {
  type ZhenzhenVideoModel,
  sanitizeReusableVideoMetadata,
} from "@zora/addon-zhenzhen/server/video-models";
import {
  type CanonicalImageRequest,
  type CanonicalVideoRequest,
  IMAGE_ASPECT_RATIO_AUTO,
  type ImageGenerationPreference,
  type VideoGenerationPreference,
  canonicalImageRequestSchema,
  getImageOutputFormats,
  imageModelSupportsAspectRatio,
  imagePreferenceParamsSchema,
  normalizeImageOutputOptions,
  resolveImageAspectRatioSubmission,
} from "@zora/shared";
import { getVideoAddon } from "../addons/registry.js";
import { assertCapabilities } from "../generation/image-capabilities.js";
import {
  getAvailableImageModels,
  getAvailableVideoModels,
  getDefaultImageModelId,
  getDefaultVideoModelId,
  isVideoGenerationModel,
} from "../generation/providers/registry.js";
import { GenerationError } from "../generation/utils.js";
import { structuredLogger } from "../utils/structured-logger.js";

function resolveModel(
  kind: "image" | "video",
  explicit: string | undefined,
  preference: ImageGenerationPreference | VideoGenerationPreference | undefined,
  models: readonly { id: string }[],
  defaultModel: () => string | undefined,
  mentionedModelIds: readonly string[] = [],
) {
  const available = (model: string | undefined): model is string =>
    models.some(({ id }) => id === model);
  if (preference?.mode === "manual") {
    const model = preference.models[0];
    if (!available(model))
      throw new GenerationError(
        kind,
        "model_not_found",
        `已保存的模型 ${model ?? ""} 不可用，请在「设置偏好」中重新选择。`,
      );
    if (explicit !== undefined && explicit !== model)
      throw new GenerationError(
        kind,
        "invalid_input",
        "Agent 无法切换生成模型。请在「设置偏好」中选择模型。",
      );
    if (mentionedModelIds.some((id) => id !== model))
      throw new GenerationError(
        kind,
        "invalid_input",
        "请先在「设置偏好」中选择提及的生图模型，再发起生成。",
      );
    return { model, modelSource: "manual_preference" } as const;
  }

  if (models.length === 0)
    throw new GenerationError(
      kind,
      "model_not_found",
      `No ${kind} generation model is configured.`,
    );
  const mentions =
    explicit === undefined ? [...new Set(mentionedModelIds)] : [];
  if (mentions.length > 1)
    throw new GenerationError(kind, "invalid_input", "请只提及一个生图模型。");
  const requested = explicit === undefined ? mentions[0] : explicit;
  const model = requested === undefined ? defaultModel() : requested;
  if (!available(model))
    throw new GenerationError(
      kind,
      "model_not_found",
      requested !== undefined
        ? `Model ${requested} is not available for ${kind} generation.`
        : `No ${kind} generation model is configured.`,
    );
  return {
    model,
    modelSource:
      explicit !== undefined
        ? "agent_auto"
        : mentions.length
          ? "mention_auto"
          : "auto_default_fallback",
  } as const;
}

function resolved<T extends object>(
  request: T,
  selection: ReturnType<typeof resolveModel>,
  medium: "image" | "video",
  input: object,
  allowsAspectRatio = false,
) {
  const manual = selection.modelSource === "manual_preference";
  structuredLogger.info("agent_media_preference", {
    medium,
    modelSource: selection.modelSource,
    ...(manual
      ? {
          ignoredExplicitFields: Object.entries(input)
            .filter(
              ([key, value]) =>
                value !== undefined &&
                !(allowsAspectRatio && key === "aspectRatio") &&
                ![
                  "model",
                  "prompt",
                  "title",
                  "inputImages",
                  "inputVideo",
                  "aspectRatioMode",
                ].includes(key),
            )
            .map(([key]) => key),
        }
      : {}),
  });
  return {
    request: { ...request, model: selection.model },
    modelSource: selection.modelSource,
  };
}

export function resolveImageRequestWithMetadata<
  T extends CanonicalImageRequest & {
    prompt: string;
    model?: string | undefined;
    title?: string | undefined;
  },
>(
  input: T,
  preference?: ImageGenerationPreference,
  mentionedModelIds?: readonly string[],
) {
  const models = getAvailableImageModels();
  const selection = resolveModel(
    "image",
    input.model,
    preference,
    models,
    getDefaultImageModelId,
    mentionedModelIds,
  );
  const info = models.find(({ id }) => id === selection.model);
  const capabilities = info?.imageCapabilities;
  const supportsAspectRatio = imageModelSupportsAspectRatio(capabilities);
  const providerFraming =
    supportsAspectRatio && capabilities?.providerAspectRatio
      ? { aspectRatioMode: "provider" as const }
      : {};
  if (preference?.mode !== "manual")
    return resolved(
      {
        ...input,
        ...(input.aspectRatio === undefined && input.size === undefined
          ? providerFraming
          : {}),
      },
      selection,
      "image",
      input,
    );
  const { aspectRatio: savedRatio, ...saved } =
    imagePreferenceParamsSchema.parse(preference.params ?? {});
  const allowsAspectRatio =
    supportsAspectRatio && savedRatio === IMAGE_ASPECT_RATIO_AUTO;
  const compatible = (candidate: object) => {
    try {
      assertCapabilities(info?.imageCapabilities, {
        ...canonicalImageRequestSchema.parse(candidate),
        inputImages: input.inputImages,
      });
      return true;
    } catch {
      return false;
    }
  };
  const mode = input.inputImages?.length ? "image-to-image" : "text-to-image";
  const outputFormat =
    saved.outputFormat &&
    getImageOutputFormats(capabilities, mode).includes(saved.outputFormat)
      ? saved.outputFormat
      : undefined;
  const output = normalizeImageOutputOptions(
    capabilities,
    { ...saved, outputFormat },
    mode,
  );
  const { thinkingLevel } = saved;
  const resolution =
    output.outputFormat === "gif" && capabilities?.gif?.requiresAutoSize
      ? "auto"
      : saved.resolution;
  const candidate = {
    ...output,
    ...(resolution && compatible({ resolution }) ? { resolution } : {}),
    ...(thinkingLevel && compatible({ thinkingLevel })
      ? { thinkingLevel }
      : {}),
  };
  const valid = compatible(candidate) ? candidate : {};
  const aspectRatio = resolveImageAspectRatioSubmission({
    selected:
      allowsAspectRatio ||
      (savedRatio !== undefined && compatible({ aspectRatio: savedRatio }))
        ? savedRatio
        : undefined,
    candidate: input.aspectRatio,
    supportsAspectRatio,
  });
  const { prompt, title, inputImages } = input;
  return resolved(
    {
      ...valid,
      ...(aspectRatio !== undefined
        ? { aspectRatio }
        : allowsAspectRatio
          ? providerFraming
          : {}),
      prompt,
      title: title as T["title"],
      ...(inputImages !== undefined ? { inputImages } : {}),
    },
    selection,
    "image",
    input,
    allowsAspectRatio,
  );
}

export function resolveVideoRequestWithMetadata<
  T extends CanonicalVideoRequest & { title?: string | undefined },
>(
  input: T,
  preference?: VideoGenerationPreference,
  models = getAvailableVideoModels(),
) {
  const selection = resolveModel(
    "video",
    input.model,
    preference,
    models.filter(isVideoGenerationModel),
    () => getDefaultVideoModelId(models),
  );
  if (preference?.mode !== "manual")
    return resolved(input, selection, "video", input);
  const info = models.find(({ id }) => id === selection.model);
  const saved = preference.params;
  const addon = getVideoAddon(selection.model);
  const limits =
    info?.limits ??
    (addon
      ? (info?.details as ZhenzhenVideoModel | undefined)?.limits
      : undefined);
  const compatible = {
    ...(saved?.aspectRatio &&
    (!limits?.allowedAspectRatios ||
      limits.allowedAspectRatios.includes(saved.aspectRatio))
      ? { aspectRatio: saved.aspectRatio }
      : {}),
    ...(saved?.resolution &&
    (!limits?.allowedResolutions ||
      limits.allowedResolutions.includes(saved.resolution))
      ? { resolution: saved.resolution }
      : {}),
    ...(saved?.duration !== undefined &&
    !limits?.durationMode &&
    (!limits || saved.duration <= limits.maxDuration) &&
    (!limits?.allowedDurations ||
      limits.allowedDurations.includes(saved.duration))
      ? { duration: saved.duration }
      : {}),
    ...(saved?.enableAudio !== undefined &&
    info?.capabilities?.audio &&
    info.capabilities.audioToggle !== false
      ? { enableAudio: saved.enableAudio }
      : {}),
  };
  const reusable =
    addon && info
      ? sanitizeReusableVideoMetadata(
          info.model ?? info.id.split(":").slice(1).join(":"),
          saved?.providerOptions?.zhenzhen?.metadata,
        )
      : {};
  const { prompt, title, inputImages, inputVideo } = input;
  return resolved(
    {
      prompt,
      ...(title !== undefined ? { title } : {}),
      ...(inputImages !== undefined ? { inputImages } : {}),
      ...(inputVideo !== undefined ? { inputVideo } : {}),
      ...compatible,
      ...(Object.keys(reusable).length
        ? { providerOptions: { zhenzhen: { metadata: reusable } } }
        : {}),
    },
    selection,
    "video",
    input,
  );
}

export function resolveImageRequestWithPreference<
  T extends Parameters<typeof resolveImageRequestWithMetadata>[0],
>(
  input: T,
  preference?: ImageGenerationPreference,
  mentionedModelIds?: readonly string[],
) {
  return resolveImageRequestWithMetadata(input, preference, mentionedModelIds)
    .request;
}

export function resolveVideoRequestWithPreference(
  ...args: Parameters<typeof resolveVideoRequestWithMetadata>
) {
  return resolveVideoRequestWithMetadata(...args).request;
}
