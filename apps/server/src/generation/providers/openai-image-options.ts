import {
  type ImageModelCapabilities,
  type ImageOutputOptions,
  type OpenAIImageWireSpec,
  calculateImageModelSize,
  resolveOpenAIWireSpec,
} from "@zora/shared";
import type { ImageGenerateParams } from "../types.js";
import { GenerationError } from "../utils.js";

export function validateOpenAIGifSize(
  params: ImageGenerateParams,
  provider: string,
  dimensions?: ReturnType<typeof calculateImageModelSize>,
): void {
  if (params.outputFormat !== "gif") return;
  const wire: OpenAIImageWireSpec = resolveOpenAIWireSpec(params.model);
  const bounds = wire.gifSheetBounds;
  if (!bounds) return;
  const { width, height, size } =
    dimensions ?? calculateImageModelSize(params, "openai");
  if (size === "auto") return;
  const { maxEdge, maxArea } = bounds;
  const frameCount = params.frameCount ?? 9;
  // Check necessary bounds; the API owns the supported sheet layouts.
  const capacity = Math.floor(maxEdge / width) * Math.floor(maxEdge / height);
  if (width * height * frameCount > maxArea || capacity < frameCount) {
    throw new GenerationError(
      provider,
      "invalid_gif_size",
      `GIF 每帧 ${width}×${height}、${frameCount} 帧超出尺寸组合限制（拼帧长边不超过 ${maxEdge}px，总像素不超过 ${maxArea.toLocaleString("en-US")}）。尚未向供应商发起生成。可保留帧数和质量，将 resolution 改为 auto，或减少帧数/缩小每帧尺寸。调整用户指定的参数前请先说明；如果尺寸是硬性要求，先让用户选择。`,
    );
  }
}

interface OpenAIImageRequestFields {
  size?: string;
  quality?: string;
  n?: number;
  task?: "UPSCALE" | "SVG_LAYERING";
  output_format?:
    | Exclude<ImageOutputOptions["outputFormat"], "jpg" | undefined>
    | "jpeg";
  background?: ImageOutputOptions["background"];
  output_compression?: number;
  complexity?: ImageOutputOptions["complexity"];
  moderation?: ImageOutputOptions["moderation"];
  frame_count?: number;
  frame_duration_ms?: number;
  input_fidelity?: "high" | "low";
  svg?: ImageOutputOptions["svg"];
}

export function buildOpenAIRequestFields(
  params: ImageGenerateParams,
  caps: ImageModelCapabilities,
  wire: OpenAIImageWireSpec,
  options: {
    aspectRatio: string;
    resolution: string;
    quality?: string | undefined;
  },
  size: string,
  providerAspectRatio: ImageModelCapabilities["providerAspectRatio"],
): OpenAIImageRequestFields {
  const upscale =
    params.task === "upscale" && wire.upscaleMode === "task-upscale";
  const svgByTask =
    !upscale &&
    params.outputFormat === "svg" &&
    wire.svgMode === "task-svg-layering";
  const quality = caps.qualities.length
    ? options.quality
    : wire.legacyFallbackWireQuality;
  const imageSize = wire.imageSizeField;
  const thinking = wire.thinkingLevelField;
  const framing =
    wire.framing === "aspect-ratio"
      ? {
          ...(!upscale
            ? {
                aspect_ratio:
                  params.aspectRatioMode &&
                  providerAspectRatio === "aspect-ratio-auto"
                    ? "auto"
                    : options.aspectRatio,
                ...(quality ? { quality } : {}),
                ...(thinking && params.thinkingLevel
                  ? {
                      [thinking.name]:
                        thinking.casing === "upper"
                          ? params.thinkingLevel.toUpperCase()
                          : params.thinkingLevel.toLowerCase(),
                    }
                  : {}),
              }
            : {}),
          ...(imageSize &&
          (!imageSize.omitOnAuto || options.resolution !== "auto")
            ? {
                [imageSize.name]:
                  imageSize.valueMap?.[options.resolution] ??
                  (imageSize.casing === "upper"
                    ? options.resolution.toUpperCase()
                    : options.resolution.toLowerCase()),
              }
            : {}),
        }
      : {
          ...(!(wire.omitAutoSize && size === "auto") ? { size } : {}),
          ...(quality ? { quality } : {}),
        };
  const fields = {
    ...framing,
    ...(wire.inputTransport === "edits-multipart" ? { n: params.n ?? 1 } : {}),
  };
  if (upscale) return { ...fields, task: "UPSCALE" };
  if (svgByTask) return { ...fields, task: "SVG_LAYERING" };
  const format =
    params.outputFormat ??
    (wire.sendPngFormatOnTransparentDefault &&
    params.background === "transparent" &&
    caps.outputFormats.includes("png")
      ? "png"
      : undefined);
  const outputFormat = format === "jpg" ? "jpeg" : format;
  return {
    ...fields,
    ...(wire.inputTransport === "generations-json" &&
    params.n !== undefined &&
    caps.outputFormats.length
      ? { n: params.n }
      : {}),
    ...(outputFormat && caps.outputFormats.length && !wire.omitOutputFormatField
      ? { output_format: outputFormat }
      : {}),
    ...(params.background && caps.backgrounds?.includes(params.background)
      ? { background: params.background }
      : {}),
    ...(params.outputCompression !== undefined && caps.supportsOutputCompression
      ? { output_compression: params.outputCompression }
      : {}),
    ...(params.complexity && caps.complexityLevels?.includes(params.complexity)
      ? { complexity: params.complexity }
      : {}),
    ...(params.moderation && caps.moderationLevels?.includes(params.moderation)
      ? { moderation: params.moderation }
      : {}),
    ...(format === "gif" && params.frameCount !== undefined
      ? { frame_count: params.frameCount }
      : {}),
    ...(format === "gif" && params.frameDurationMs !== undefined
      ? { frame_duration_ms: params.frameDurationMs }
      : {}),
    ...(params.inputImages?.length &&
    params.inputFidelity &&
    caps.inputFidelities?.includes(params.inputFidelity)
      ? { input_fidelity: params.inputFidelity }
      : {}),
    ...(format === "svg" && params.svg
      ? {
          svg: {
            ...(params.svg.model ? { model: params.svg.model } : {}),
            ...(params.svg.reasoning?.effort
              ? { reasoning: { effort: params.svg.reasoning.effort } }
              : {}),
          },
        }
      : {}),
  };
}
