import type {
  ImageGenerateParams as SdkImageGenerateParams,
  LayerDecompositionProviderParams as SdkLayerDecompositionProviderParams,
} from "@zora/addon-sdk";

export type {
  ImageOutputFormat,
  ImageBackground,
  ImageComplexity,
  ImageGenerationMode,
  ImageThinkingLevel,
  ImageSvgReasoningEffort,
  ImageSvgOptions,
  LayerDecompositionCapabilities,
  ImageModelCapabilities,
} from "@zora/addon-sdk/image-capabilities";

export type {
  AsyncImagePrediction,
  AsyncLayerDecompositionPrediction,
  GeneratedImage,
  ImageGenerationOptions,
  ImageOutputOptions,
  ModelInfo,
  RawDecomposedLayer,
} from "@zora/addon-sdk";

export type LayerDecompositionProviderParams =
  SdkLayerDecompositionProviderParams<AbortSignal>;

export type ImageGenerateParams = SdkImageGenerateParams<Buffer, AbortSignal>;
