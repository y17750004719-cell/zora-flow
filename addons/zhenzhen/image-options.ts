import type { ImageCustomSizeBounds } from "@zora/addon-sdk/image-size";
import type {
  ImageGenerationOptions,
  ImageModelCapabilities,
  ImageOutputOptions,
  LayerDecompositionCapabilities,
} from "./image-types.js";

export interface ZhenzhenImageOptions {
  size?: string;
}

export const ZHENZHEN_IMAGE_RATIOS: Record<string, string> = {
  square: "1:1",
  portrait: "2:3",
  landscape: "3:2",
  portrait43: "3:4",
  landscape43: "4:3",
  story: "9:16",
  wide: "16:9",
  ultrawide: "21:9",
  ultratall: "9:21",
  landscape54: "5:4",
  portrait54: "4:5",
  panorama: "2:1",
  tall: "1:2",
  banner: "3:1",
  poster: "1:3",
};

// Provider preview dimensions in 1K, 2K, 4K, 8K order.
const ZHENZHEN_NB3_SIZES: Record<
  string,
  readonly [string, string, string, string]
> = {
  "1:1": ["1024x1024", "2048x2048", "4096x4096", "8192x8192"],
  "1:4": ["512x2048", "1024x4096", "2048x8192", "4096x16384"],
  "1:8": ["352x2816", "704x5632", "1408x11264", "2816x22528"],
  "2:3": ["832x1248", "1664x2496", "3328x4992", "6656x9984"],
  "3:2": ["1248x832", "2496x1664", "4992x3328", "9984x6656"],
  "3:4": ["864x1152", "1752x2336", "3504x4672", "7008x9344"],
  "4:1": ["2048x512", "4096x1024", "8192x2048", "16384x4096"],
  "4:3": ["1152x864", "2336x1752", "4672x3504", "9344x7008"],
  "4:5": ["895x1120", "1817x2272", "3634x4544", "7268x9088"],
  "5:4": ["1120x895", "2272x1817", "4544x3634", "9088x7268"],
  "8:1": ["2816x352", "5632x704", "11264x1408", "22528x2816"],
  "9:16": ["756x1344", "1530x2720", "3060x5440", "6120x10880"],
  "16:9": ["1344x756", "2720x1530", "5440x3060", "10880x6120"],
  "21:9": ["1493x640", "3061x1312", "6122x2624", "12244x5248"],
};
export const ZHENZHEN_NB3_ASPECT_RATIOS: readonly string[] =
  Object.keys(ZHENZHEN_NB3_SIZES);
const ZHENZHEN_NB3_RESOLUTIONS = ["1k", "2k", "4k", "8k"];
export const ZHENZHEN_NB3_LAYER_MODEL =
  "zhenzhen-image-nb-3-layer-decomposition";
export const ZHENZHEN_NB3_LAYER_LOWPRICE_MODEL =
  "zhenzhen-image-nb-3-layer-decomposition-lowprice";

function isZhenzhenLayerModel(id: string | undefined) {
  return (
    id === ZHENZHEN_NB3_LAYER_MODEL || id === ZHENZHEN_NB3_LAYER_LOWPRICE_MODEL
  );
}

const layerOptions = {
  maxPromptLength: 10_000,
  numLayersRange: [3, 6],
  defaultNumLayers: 4,
  supportsNamedLayers: true,
  maxLayerDescriptionLength: 500,
  resolutions: ["1k", "2k", "4k"],
  defaultResolution: "2k",
  aspectRatios: ["auto", ...ZHENZHEN_NB3_ASPECT_RATIOS],
  defaultAspectRatio: "auto",
} satisfies LayerDecompositionCapabilities;

export function getZhenzhenNb3Variant(model: string) {
  const id = model.split(":").at(-1)?.trim().toLowerCase();
  if (id === "zhenzhen-image-nb-3") return "standard";
  if (id === "zhenzhen-image-nb-3-lowprice") return "lowprice";
}

export const ZHENZHEN_CUSTOM_SIZE_BOUNDS: ImageCustomSizeBounds = {
  maxEdge: 3840,
  maxArea: 8_294_400,
  minEdge: 16,
  align: 16,
};

export function isZhenzhenImageModel(model: unknown): model is string {
  return typeof model === "string" && model.startsWith("ZHENZHEN/z-image:");
}

type ZhenzhenImageInput = ImageGenerationOptions &
  ImageOutputOptions & {
    model?: string;
    aspectRatio?: string | undefined;
    size?: string | undefined;
  };

export function resolveZhenzhenImageOptions(input: ZhenzhenImageInput) {
  const nativeSize = input.size;
  const aspectRatio = nativeSize
    ? nativeSize.replace("x", ":")
    : (input.aspectRatio ?? "1:1");
  const ratio =
    Object.entries(ZHENZHEN_IMAGE_RATIOS).find(
      ([, value]) => value === aspectRatio,
    )?.[0] ?? "custom";
  const nativeModel =
    input.model?.split(":").at(-1)?.trim().toLowerCase() ?? "";
  if (
    (/^zhenzhen-image-nb-/.test(nativeModel) ||
      (nativeModel.includes("lowprice") && input.outputFormat !== "gif")) &&
    !/^[1-9]\d*:[1-9]\d*$/.test(aspectRatio)
  )
    throw new Error("This ZHENZHEN model requires an integer W:H ratio.");
  // Official still-image GPT routes encode the requested ratio as pixels.
  const fixedStillSize =
    input.aspectRatio &&
    !nativeSize &&
    input.outputFormat !== "gif" &&
    /^zhenzhen-image-g-v2\.[56]-(flare|sunburst)$/.test(nativeModel) &&
    input.resolution === "auto";
  const { imageCapabilities, resolutions } =
    getZhenzhenImageCapabilities(nativeModel);
  const resolution = fixedStillSize
    ? "1k"
    : (input.resolution ??
      (input.outputFormat === "gif"
        ? "auto"
        : (imageCapabilities.defaultResolution ?? resolutions[0] ?? "1k")));
  const quality = /^zhenzhen-image-nb-/i.test(nativeModel)
    ? input.quality
    : (input.quality ?? "high");
  if (!["0.5k", "1k", "2k", "4k", "8k", "auto"].includes(resolution))
    throw new Error(
      "ZHENZHEN resolution must be 0.5k, 1k, 2k, 4k, 8k or auto.",
    );
  if (isZhenzhenLayerModel(nativeModel) && !resolutions.includes(resolution))
    throw new Error(
      `ZHENZHEN model supports resolutions: ${resolutions.join(", ")}.`,
    );
  if (quality !== undefined && !imageCapabilities.qualities.includes(quality))
    throw new Error("Unsupported ZHENZHEN image quality.");
  if (!/^\d+(?:\.\d+)?(?::\d+(?:\.\d+)?)?$/.test(aspectRatio))
    throw new Error("ZHENZHEN 宽高比格式应为 16:9 或 1.78。");
  const [w = 0, h = 1] = aspectRatio.split(":").map(Number);
  if (!Number.isFinite(w / h) || w <= 0 || h <= 0)
    throw new Error("ZHENZHEN 宽高比必须为有限正数。");
  return {
    ratio,
    aspectRatio,
    resolution,
    quality,
  };
}

// Keep existing fixed-size requests stable while owning the vendor's size limits.
const ZHENZHEN_PIXEL_PRESETS: Record<string, [string, string, string]> = {
  square: ["1024x1024", "2048x2048", "2880x2880"],
  portrait: ["1024x1536", "1360x2048", "2352x3520"],
  landscape: ["1536x1024", "2048x1360", "3520x2352"],
  portrait43: ["1008x1344", "1536x2048", "2448x3264"],
  landscape43: ["1344x1008", "2048x1536", "3264x2448"],
  story: ["720x1280", "1152x2048", "2160x3840"],
  wide: ["1280x720", "2048x1152", "3840x2160"],
  ultrawide: ["1280x544", "2048x880", "3840x1648"],
  ultratall: ["544x1280", "880x2048", "1648x3840"],
};

export const ZHENZHEN_IMAGE_OUTPUT_FORMATS = [
  "png",
  "jpg",
  "webp",
  "gif",
  "svg",
] as const;

/** ZHENZHEN owns these preview sizes and API bounds, independently of generic presets. */
export function calculateZhenzhenImageSize(input: ZhenzhenImageInput) {
  const options = resolveZhenzhenImageOptions(input);
  const nativeSize = input.size;
  if (nativeSize && /^\d+x\d+$/.test(nativeSize)) {
    const [width = 0, height = 0] = nativeSize.split("x").map(Number);
    if (
      Math.min(width, height) < 16 ||
      width % 16 ||
      height % 16 ||
      Math.max(width, height) > 3840 ||
      width * height > 8294400
    )
      throw new Error(
        "ZHENZHEN exact size must use multiples of 16, longest edge ≤3840px and area ≤8294400px.",
      );
    return { width, height };
  }
  if (options.resolution === "auto" || nativeSize === "auto")
    return {
      width: input.outputFormat === "gif" ? 512 : 1024,
      height: input.outputFormat === "gif" ? 512 : 1024,
    };
  const resolutionIndex = ZHENZHEN_NB3_RESOLUTIONS.indexOf(options.resolution);
  const preset =
    getZhenzhenNb3Variant(input.model ?? "") ||
    isZhenzhenLayerModel(input.model?.split(":").at(-1)?.trim().toLowerCase())
      ? ZHENZHEN_NB3_SIZES[options.aspectRatio]?.[resolutionIndex]
      : !nativeSize
        ? ZHENZHEN_PIXEL_PRESETS[options.ratio]?.[resolutionIndex]
        : undefined;
  if (preset) {
    const [width = 0, height = 0] = preset.split("x").map(Number);
    return { width, height };
  }
  const [w = 1, h = 1] = options.aspectRatio.split(":").map(Number);
  const ratio = w / h;
  const longSide =
    options.resolution === "0.5k"
      ? 768
      : options.resolution === "1k"
        ? 1536
        : options.resolution === "2k"
          ? 2048
          : options.resolution === "8k"
            ? 22528
            : 3840;
  const area =
    options.resolution === "0.5k"
      ? 393216
      : options.resolution === "1k"
        ? 1572864
        : options.resolution === "2k"
          ? 4194304
          : options.resolution === "8k"
            ? 67_108_864
            : 8294400;
  const height = Math.min(
    longSide / Math.max(ratio, 1),
    Math.sqrt(area / ratio),
  );
  return {
    width: Math.floor((height * ratio) / 16) * 16,
    height: Math.floor(height / 16) * 16,
  };
}

export const ZHENZHEN_IMAGE_QUALITIES = [
  ["auto", "自动"],
  ["low", "低"],
  ["medium", "中"],
  ["high", "高"],
  ["xhigh", "超高"],
  ["max", "最高"],
] as const;

export function getZhenzhenImageCapabilities(model: string) {
  const id = model.split(":").at(-1)?.trim().toLowerCase() ?? "";
  const nb3Variant = getZhenzhenNb3Variant(id);
  const isLayerModel = isZhenzhenLayerModel(id);
  if (nb3Variant || isLayerModel) {
    const maxInputImages = isLayerModel ? 1 : 14;
    const resolutions = isLayerModel
      ? layerOptions.resolutions
      : ZHENZHEN_NB3_RESOLUTIONS;
    const imageCapabilities: ImageModelCapabilities = {
      ...(nb3Variant === "lowprice" || isLayerModel
        ? { providerAspectRatio: "aspect-ratio-auto" }
        : {}),
      ...(isLayerModel
        ? {
            layerDecomposition: "dedicated-model",
            layerDecompositionOptions: {
              ...layerOptions,
              supportsSeed: id === ZHENZHEN_NB3_LAYER_MODEL,
            },
          }
        : {}),
      outputFormats: isLayerModel ? ["png"] : [],
      qualities: [],
      resolutions,
      defaultResolution: isLayerModel ? "2k" : "1k",
      aspectRatios: ZHENZHEN_NB3_ASPECT_RATIOS,
      inputModes: isLayerModel ? [] : ["text-to-image", "image-to-image"],
      maxInputImages,
      maxOutputs: 1,
    };
    return {
      maxInputImages,
      resolutions,
      imageCapabilities,
    };
  }
  const is26 = /^zhenzhen-image-g-v2\.6-(flare|sunburst|lowprice)$/.test(id);
  const isOfficial = /^zhenzhen-image-g-v2\.[56]-(flare|sunburst)$/.test(id);
  const hasOutputFormats = is26 || isOfficial;
  const hasComplexityControls =
    /^zhenzhen-image-g-v2\.6-(flare|sunburst)$/.test(id);
  const isImageG = id.startsWith("zhenzhen-image-g-");
  const isLowprice = isImageG && id.endsWith("-lowprice");
  const supportsExactSize = is26 || isOfficial;
  const isNanoBanana = /^zhenzhen-image-nb-/i.test(id);
  const maxInputImages = isNanoBanana
    ? 14
    : id === "zhenzhen-image-g-v2.5-lowprice"
      ? 15
      : 16;
  const resolutions =
    id === "zhenzhen-image-nb-flash" || id === "zhenzhen-image-nb-2-lite"
      ? ["1k", "auto"]
      : id === "zhenzhen-image-nb-2"
        ? ["0.5k", "1k", "2k", "4k", "auto"]
        : ["1k", "2k", "4k", "auto"];
  const hasIndependentAutoResolution =
    (isImageG && id.endsWith("-lowprice")) ||
    /^zhenzhen-image-nb-(2\.1(?:-lowprice)?|pro-lowprice|flash)$/.test(id);
  const imageCapabilities: ImageModelCapabilities = {
    ...(hasIndependentAutoResolution
      ? { providerAspectRatio: "size-auto-with-resolution" as const }
      : isImageG
        ? { providerAspectRatio: "size-auto" as const }
        : {}),
    outputFormats: hasOutputFormats
      ? ["png", "jpg", "webp", ...(is26 ? (["gif", "svg"] as const) : [])]
      : [],
    qualities: isNanoBanana
      ? []
      : ["auto", "low", "medium", "high", "xhigh", "max"],
    resolutions,
    defaultResolution: resolutions.includes("2k") ? "2k" : "1k",
    inputModes:
      maxInputImages > 1
        ? ["text-to-image", "image-to-image"]
        : ["text-to-image"],
    maxInputImages,
    maxOutputs: 1,
    ...(supportsExactSize
      ? {
          supportsExactSize: true,
          customSize: ZHENZHEN_CUSTOM_SIZE_BOUNDS,
          ...(isOfficial ? { supportsCustomSize: true } : {}),
        }
      : {}),
    ...(hasOutputFormats
      ? {
          backgrounds: ["auto", "opaque", "transparent"],
          supportsOutputCompression: true,
          moderationLevels: ["auto", "low"],
          defaultModeration: "low",
        }
      : {}),
    ...(isNanoBanana || isLowprice
      ? { aspectRatios: Object.values(ZHENZHEN_IMAGE_RATIOS) }
      : {}),
    ...(is26
      ? {
          requestFields: [
            "model",
            "prompt",
            "images",
            "size",
            "n",
            "resolution",
            "quality",
            "output_format",
            "svg",
            "frame_count",
            "frame_duration_ms",
            ...(hasComplexityControls
              ? ["complexity", "mask_url", "markup_url"]
              : []),
          ],
          ...(hasComplexityControls ? { supportsEditMask: true } : {}),
        }
      : {}),
    ...(hasComplexityControls
      ? { complexityLevels: ["low", "medium", "high"] as const }
      : {}),
    ...(is26
      ? {
          svg: {
            modes: ["text-to-image"] as const,
            model: "gpt-5.4-mini",
            modelRequired: true,
            reasoningEfforts: [
              "none",
              "minimal",
              "low",
              "medium",
              "high",
              "xhigh",
              "max",
            ] as const,
          },
          gif: {
            modes: ["text-to-image"] as const,
            frameCountRange: [2, 16] as const,
            minFrameDurationMs: 20,
            frameDurationStepMs: 10,
            defaultFrameCount: 9,
            defaultFrameDurationMs: 200,
            excludeComplexity: true,
            ...(isLowprice ? { requiresAutoSize: true } : {}),
          },
        }
      : {}),
  };
  return {
    maxInputImages,
    resolutions,
    imageCapabilities,
  };
}

/** Migrate only this built-in connection; custom OpenAI connections keep their rules. */
