import {
  isLayerDecompositionOnlyModel,
  resolveImageModelProfile,
} from "@zora/shared";
import type {
  ImageProvider,
  ModelInfo,
  VideoModelInfo,
  VideoProvider,
} from "../types.js";
import { GenerationError } from "../utils.js";

const imageProviders = new Map<string, ImageProvider>();
const videoProviders = new Map<string, VideoProvider>();

export function registerImageProvider(provider: ImageProvider): void {
  imageProviders.set(provider.name, provider);
}

export function registerVideoProvider(provider: VideoProvider): void {
  videoProviders.set(provider.name, provider);
}

export function getImageProvider(name: string): ImageProvider {
  const provider = imageProviders.get(name);
  if (!provider) {
    throw new GenerationError(
      name,
      "provider_not_found",
      `No image provider registered: ${name}`,
    );
  }
  return provider;
}

/** Used only by direct-generation test/custom adapters with an unlisted default model. */
export function getFirstImageProvider(): ImageProvider | undefined {
  return imageProviders.values().next().value as ImageProvider | undefined;
}

export function getVideoProvider(name: string): VideoProvider {
  const provider = videoProviders.get(name);
  if (!provider) {
    throw new GenerationError(
      name,
      "provider_not_found",
      `No video provider registered: ${name}`,
    );
  }
  return provider;
}

/** Model info enriched with its owning provider name. */
export interface AvailableModel extends ModelInfo {
  provider: string;
}

export interface AvailableVideoModel extends ModelInfo {
  provider: string;
  capabilities?: VideoModelInfo["capabilities"];
  limits?: VideoModelInfo["limits"];
  pricing?: VideoModelInfo["pricing"];
  details?: unknown;
}

/** Returns all image models from all registered providers. */
export function getAvailableImageModels(
  includeDecomposition = false,
): AvailableModel[] {
  return [...imageProviders.values()].flatMap((p) =>
    p.models
      .filter((model) =>
        isLayerDecompositionOnlyModel(model.imageCapabilities)
          ? includeDecomposition
          : !isLayerDecompositionOnlyModel(
              resolveImageModelProfile(
                model.capabilityModel ?? model.model ?? model.id,
              )?.capabilities,
            ),
      )
      .map((m) => ({ ...m, provider: p.name })),
  );
}

/** Returns all video models from all registered providers. */
export function getAvailableVideoModels(): AvailableVideoModel[] {
  return [...videoProviders.values()].flatMap((p) =>
    p.models.map((m) => ({
      ...m,
      provider: p.name,
      ...(p.getModelDetails ? { details: p.getModelDetails(m.id) } : {}),
    })),
  );
}

/** Resolves the provider name that handles a given image model ID. */
export function resolveImageProviderName(
  modelId: string,
  connectionId?: string,
): string {
  for (const provider of imageProviders.values()) {
    if (
      provider.models.some((m) => m.id === modelId) &&
      (!connectionId || provider.name.endsWith(`/${connectionId}`))
    ) {
      return provider.name;
    }
  }
  throw new GenerationError(
    "unknown",
    "model_not_found",
    `No provider registered for image model: ${modelId}`,
  );
}

export function getDefaultImageModelId(): string | undefined {
  const models = getAvailableImageModels();
  return (
    models.find((model) => model.id === "change2pro/image-openai:gpt-image-2")
      ?.id ??
    models.find((model) => model.provider.startsWith("change2pro/"))?.id ??
    models[0]?.id
  );
}

export function isVideoGenerationModel(model: AvailableVideoModel): boolean {
  const operation = (
    model.details as { rules?: { operation?: string } } | undefined
  )?.rules?.operation;
  return !operation || operation === "generate";
}

export function getDefaultVideoModelId(
  models = getAvailableVideoModels(),
): string | undefined {
  const generationModels = models.filter(isVideoGenerationModel);
  return generationModels[0]?.id;
}

/** Resolves the provider name that handles a given video model ID. */
export function resolveVideoProviderName(modelId: string): string {
  for (const provider of videoProviders.values()) {
    if (provider.models.some((m) => m.id === modelId)) {
      return provider.name;
    }
  }
  throw new GenerationError(
    "unknown",
    "model_not_found",
    `No provider registered for video model: ${modelId}`,
  );
}

export function clearProviders(): void {
  imageProviders.clear();
  videoProviders.clear();
}
