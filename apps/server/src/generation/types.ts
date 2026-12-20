import type {
  AsyncImagePrediction,
  AsyncLayerDecompositionPrediction,
  GeneratedImage,
  LayerDecompositionProviderParams,
  ModelInfo,
  RawDecomposedLayer,
  ImageGenerateParams as SdkImageGenerateParams,
} from "@zora/addon-sdk";
import type { VideoModelInfo as VideoModelResponse } from "@zora/shared";
export type {
  GeneratedImage,
  AsyncImagePrediction,
  AsyncLayerDecompositionPrediction,
  ModelInfo,
} from "@zora/addon-sdk";

export type ImageGenerateParams = SdkImageGenerateParams<Buffer, AbortSignal>;

export interface ImageProvider {
  decomposeLayers?(
    params: LayerDecompositionProviderParams<AbortSignal>,
  ): Promise<RawDecomposedLayer[]>;
  createLayerDecompositionPrediction?(
    params: LayerDecompositionProviderParams<AbortSignal>,
  ): Promise<AsyncLayerDecompositionPrediction>;
  getLayerDecompositionPrediction?(
    predictionId: string,
    signal?: AbortSignal,
  ): Promise<AsyncLayerDecompositionPrediction>;
  readonly name: string;
  readonly models: readonly ModelInfo[];
  cancelPrediction?(
    predictionId: string,
    signal?: AbortSignal,
  ): Promise<boolean>;
  validateParams?(params: ImageGenerateParams): void;
  preparePrediction?(params: ImageGenerateParams): Promise<ImageGenerateParams>;
  prepareLayerDecompositionPrediction?(
    params: LayerDecompositionProviderParams<AbortSignal>,
  ): Promise<LayerDecompositionProviderParams<AbortSignal>>;
  generate(params: ImageGenerateParams): Promise<GeneratedImage>;
  createPrediction?(params: ImageGenerateParams): Promise<AsyncImagePrediction>;
  getPrediction?(
    predictionId: string,
    signal?: AbortSignal,
  ): Promise<AsyncImagePrediction>;
  getBalance?(): Promise<number>;
}

export interface VideoGenerateParams {
  prompt: string;
  model: string;
  resolution?: string | undefined;
  duration?: number | undefined;
  aspectRatio?: string | undefined;
  inputImages?: string[] | undefined;
  inputVideo?: string | undefined;
  /** Enable audio generation (only supported by some providers). */
  enableAudio?: boolean | undefined;
  providerOptions?: Record<string, unknown> | undefined;
  signal?: AbortSignal;
}

export interface GeneratedVideo {
  url: string;
  mimeType: string;
  width: number;
  height: number;
  durationSeconds: number;
  providerMetadata?: Record<string, unknown>;
}

export interface VideoProvider {
  readonly name: string;
  readonly recoveryKey?: string;
  downloadPrediction?(output: string, signal: AbortSignal): Promise<Response>;
  readonly models: readonly ModelInfo[];
  cancelPrediction?(
    predictionId: string,
    signal?: AbortSignal,
  ): Promise<boolean>;
  /** Opaque provider-owned model metadata, passed through by model listing APIs. */
  getModelDetails?(modelId: string): unknown;
  generate(params: VideoGenerateParams): Promise<GeneratedVideo>;
  validateParams?(params: VideoGenerateParams): void;
  createPrediction?(params: VideoGenerateParams): Promise<AsyncVideoPrediction>;
  getPrediction?(
    predictionId: string,
    signal?: AbortSignal,
  ): Promise<AsyncVideoPrediction>;
}

export interface AsyncVideoPrediction {
  id: string;
  status: "starting" | "processing" | "succeeded" | "failed" | "canceled";
  output?: string | null;
  error?: string | null;
  mimeType?: string;
  progress?: number;
  width?: number;
  height?: number;
  durationSeconds?: number;
  providerMetadata?: Record<string, unknown>;
}

export type VideoModelInfo = ModelInfo &
  Required<Pick<VideoModelResponse, "capabilities" | "limits">> &
  Pick<VideoModelResponse, "pricing">;
