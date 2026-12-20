import {
  IMAGE_RATIOS,
  type ImageModelCapabilities,
  type LayerDecompositionCapabilities,
} from "../../../image-generation.js";
import type {
  GeminiImageWireSpec,
  ImageModelProfile,
  ImageModelProtocolOverride,
  ImageSizeStrategy,
  NormalizedModelRef,
  OpenAIImageWireSpec,
} from "../types.js";

// Official generateContent output dimensions; the returned media remains authoritative.
const GEMINI_IMAGE_1K: Record<string, readonly [number, number]> = {
  "1:1": [1024, 1024],
  "1:4": [512, 2048],
  "1:8": [384, 3072],
  "2:3": [848, 1264],
  "3:2": [1264, 848],
  "3:4": [896, 1200],
  "4:1": [2048, 512],
  "4:3": [1200, 896],
  "4:5": [928, 1152],
  "5:4": [1152, 928],
  "8:1": [3072, 384],
  "9:16": [768, 1376],
  "16:9": [1376, 768],
  "21:9": [1584, 672],
};
const GEMINI_25_IMAGE: Record<string, readonly [number, number]> = {
  "1:1": [1024, 1024],
  "2:3": [832, 1248],
  "3:2": [1248, 832],
  "3:4": [864, 1184],
  "4:3": [1184, 864],
  "4:5": [896, 1152],
  "5:4": [1152, 896],
  "9:16": [768, 1344],
  "16:9": [1344, 768],
  "21:9": [1536, 672],
};
const NANO_BANANA_3_EXACT_SIZES: Record<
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

const NANO_BASE_RATIOS = [
  ...Object.values(IMAGE_RATIOS).filter(
    (ratio) => ratio !== IMAGE_RATIOS.ultratall,
  ),
  "4:5",
  "5:4",
];
const NANO_EXTENDED_RATIOS = [...NANO_BASE_RATIOS, "1:4", "4:1", "1:8", "8:1"];
const NANO_BANANA_3_LAYER_OPTIONS: LayerDecompositionCapabilities = {
  maxPromptLength: 10_000,
  numLayersRange: [3, 6],
  defaultNumLayers: 4,
  supportsNamedLayers: true,
  maxLayerDescriptionLength: 500,
  resolutions: ["1k", "2k", "4k"],
  defaultResolution: "2k",
  aspectRatios: ["auto", ...NANO_EXTENDED_RATIOS],
  defaultAspectRatio: "auto",
  supportsSeed: false,
};
const NANO_TIERS = ["1k", "2k", "4k", "auto"];
const NANO_THINKING = {
  thinkingLevels: ["minimal", "medium", "high"],
  defaultThinkingLevel: "medium",
} as const;
const NANO_BASE: ImageModelCapabilities = {
  outputFormats: ["png"],
  qualities: [],
  aspectRatios: NANO_BASE_RATIOS,
  resolutions: NANO_TIERS,
  defaultResolution: "2k",
  requestFields: ["aspectRatio", "imageSize"],
  inputModes: ["text-to-image", "image-to-image"],
  maxInputImages: 14,
  maxOutputs: 1,
};
const GEMINI_WIRE: GeminiImageWireSpec = {
  providerAspectRatio: "omit",
  supportsImageSize: true,
};
const GEMINI_SCALED_SIZE: ImageSizeStrategy = {
  kind: "scaled-ratio-table",
  table: GEMINI_IMAGE_1K,
  factors: { "0.5k": 0.5, "2k": 2, "4k": 4, "8k": 8 },
  defaultFactor: 1,
};
const GEMINI_25_SIZE: ImageSizeStrategy = {
  ...GEMINI_SCALED_SIZE,
  table: GEMINI_25_IMAGE,
};

const NANO_OPENAI_WIRE: OpenAIImageWireSpec = {
  framing: "aspect-ratio",
  providerAspectRatio: "aspect-ratio-auto",
  inputTransport: "edits-multipart",
  inputImageEncoding: "multipart-raster",
  rejectSvgInput: true,
  omitOutputFormatField: true,
};
const NANO_OPENAI_IMAGE_SIZE_WIRE: OpenAIImageWireSpec = {
  ...NANO_OPENAI_WIRE,
  imageSizeField: { name: "image_size", casing: "upper", omitOnAuto: true },
};
const NANO_OPENAI_THINKING_WIRE: OpenAIImageWireSpec = {
  ...NANO_OPENAI_IMAGE_SIZE_WIRE,
  thinkingLevelField: { name: "thinking_level", casing: "upper" },
};
const NANO_OPENAI_DEFAULT_OVERRIDE: ImageModelProtocolOverride = {
  capabilities: {
    defaultResolution: "auto",
    requestFields: ["aspect_ratio", "image_size"],
  },
};
const NANO_OPENAI_THINKING_OVERRIDE: ImageModelProtocolOverride = {
  capabilities: {
    defaultResolution: "auto",
    requestFields: ["aspect_ratio", "image_size", "thinking_level"],
  },
};

export function isNanoBanana3Model({ leaf }: NormalizedModelRef): boolean {
  return /^(?:gemini-)?nano[-_ ]banana[-_ ]3(?:$|-(?:preview|latest|\d{4}-\d{2}-\d{2}|\d{8})(?:[-_](?:1k|2k|4k|8k))?$|[-_](?:1k|2k|4k|8k)(?:-(?:preview|latest|\d{4}-\d{2}-\d{2}|\d{8}))?$)/.test(
    leaf,
  );
}

export function isNanoBanana21Model({
  afterColon,
}: NormalizedModelRef): boolean {
  return afterColon.includes("nano-banana-2.1");
}

export function isNanoBananaModel({ leaf }: NormalizedModelRef): boolean {
  return (
    /(?:^|[/_-])nano[-_ ]banana(?:$|[/_.-])/.test(leaf) ||
    /^gemini-[^/]+-image(?:-preview)?$/.test(leaf)
  );
}

const NANO_21_GEMINI_CAPABILITIES = {
  ...NANO_THINKING,
  aspectRatios: NANO_EXTENDED_RATIOS,
  defaultResolution: "1k",
  requestFields: ["aspectRatio", "imageSize", "thinkingLevel"],
};

const NANO_PROFILE_DEFAULTS = {
  family: "nano-banana",
  defaultProtocol: "gemini",
  sizeStrategy: GEMINI_SCALED_SIZE,
  geminiWire: GEMINI_WIRE,
  openaiWire: NANO_OPENAI_IMAGE_SIZE_WIRE,
  protocolOverrides: { openai: NANO_OPENAI_DEFAULT_OVERRIDE },
} as const;

export const GENERIC_GEMINI_IMAGE_FALLBACK = {
  id: "generic-gemini-image",
  defaultProtocol: "gemini",
  sizeStrategy: GEMINI_SCALED_SIZE,
  geminiWire: GEMINI_WIRE,
  family: "generic",
  match: () => false,
  capabilities: NANO_BASE,
} as const satisfies ImageModelProfile;

export const NANO_BANANA_IMAGE_PROFILES: readonly ImageModelProfile[] = [
  {
    ...NANO_PROFILE_DEFAULTS,
    id: "nano-banana-3",
    match: isNanoBanana3Model,
    capabilities: {
      ...NANO_BASE,
      ...NANO_THINKING,
      aspectRatios: NANO_EXTENDED_RATIOS,
      resolutions: ["1k", "2k", "4k", "8k", "auto"],
      defaultResolution: "1k",
      outputFormats: ["png", "svg"],
      backgrounds: ["auto", "opaque", "transparent"],
      svg: { modes: NANO_BASE.inputModes, reasoningEfforts: [] },
      nativeUpscale: true,
      layerDecomposition: "prompt-multi-image",
      layerDecompositionOptions: NANO_BANANA_3_LAYER_OPTIONS,
      requestFields: [
        "aspectRatio",
        "imageSize",
        "thinkingLevel",
        "background",
        "task",
      ],
    },
    sizeStrategy: {
      kind: "exact-tier-table",
      tiers: ["1k", "2k", "4k", "8k"],
      table: NANO_BANANA_3_EXACT_SIZES,
      autoFallbackTier: "1k",
    },
    geminiWire: {
      ...GEMINI_WIRE,
      extensionsInExtraBody: true,
      svgMode: "task-svg-layering",
      upscaleMode: "task-upscale",
    },
    openaiWire: {
      ...NANO_OPENAI_THINKING_WIRE,
      omitOutputFormatField: false,
      supportsPromptMultiImageDecomposition: true,
      svgMode: "task-svg-layering",
      upscaleMode: "task-upscale",
      sendPngFormatOnTransparentDefault: true,
    },
    protocolOverrides: {
      openai: {
        capabilities: {
          defaultResolution: "auto",
          requestFields: [
            "aspect_ratio",
            "image_size",
            "thinking_level",
            "background",
            "task",
          ],
        },
      },
    },
  },
  {
    ...NANO_PROFILE_DEFAULTS,
    id: "nano-banana-2.1",
    match: ({ leaf }) => /^(?:gemini-)?nano[-_ ]banana[-_ ]2\.1$/.test(leaf),
    capabilities: { ...NANO_BASE, ...NANO_21_GEMINI_CAPABILITIES },
    // Underscored aliases retain the base capabilities on both protocols.
    dynamicCapabilities: (ref, protocol) =>
      isNanoBanana21Model(ref)
        ? undefined
        : {
            aspectRatios: NANO_BASE_RATIOS,
            thinkingLevels: undefined,
            defaultThinkingLevel: undefined,
            ...(protocol === "gemini"
              ? {
                  defaultResolution: "2k",
                  requestFields: ["aspectRatio", "imageSize"],
                }
              : { requestFields: ["aspect_ratio", "image_size"] }),
          },
    openaiWire: NANO_OPENAI_THINKING_WIRE,
    protocolOverrides: { openai: NANO_OPENAI_THINKING_OVERRIDE },
  },
  {
    ...NANO_PROFILE_DEFAULTS,
    id: "nano-banana-pro",
    match: ({ leaf }) => leaf === "nano-banana-pro",
    capabilities: NANO_BASE,
  },
  {
    ...NANO_PROFILE_DEFAULTS,
    id: "gemini-3-pro-image",
    match: ({ leaf }) => /^gemini-3-pro-image(?:-preview)?$/.test(leaf),
    capabilities: NANO_BASE,
  },
  {
    ...NANO_PROFILE_DEFAULTS,
    id: "gemini-3.1-flash-image",
    match: ({ afterColon }) => afterColon.includes("3.1-flash-image"),
    capabilities: {
      ...NANO_BASE,
      aspectRatios: NANO_EXTENDED_RATIOS,
      resolutions: ["0.5k", ...NANO_TIERS],
      thinkingLevels: ["minimal", "high"],
      defaultThinkingLevel: "minimal",
      requestFields: ["aspectRatio", "imageSize", "thinkingLevel"],
    },
    geminiWire: { ...GEMINI_WIRE, imageSizeMap: { "0.5k": "512" } },
    openaiWire: {
      ...NANO_OPENAI_THINKING_WIRE,
      imageSizeField: {
        name: "image_size",
        casing: "upper",
        omitOnAuto: true,
        valueMap: { "0.5k": "512" },
      },
    },
    protocolOverrides: { openai: NANO_OPENAI_THINKING_OVERRIDE },
  },
  {
    ...NANO_PROFILE_DEFAULTS,
    id: "gemini-2.5-flash-image",
    match: ({ afterColon }) => afterColon.includes("2.5-flash-image"),
    capabilities: {
      ...NANO_BASE,
      resolutions: ["1k", "auto"],
      defaultResolution: "1k",
      requestFields: ["aspectRatio"],
    },
    sizeStrategy: GEMINI_25_SIZE,
    geminiWire: { ...GEMINI_WIRE, supportsImageSize: false },
    openaiWire: NANO_OPENAI_WIRE,
    protocolOverrides: {
      openai: {
        capabilities: {
          defaultResolution: "auto",
          requestFields: ["aspect_ratio"],
        },
      },
    },
  },
  {
    ...NANO_PROFILE_DEFAULTS,
    id: "nano-banana-legacy",
    match: (ref) => isNanoBananaModel(ref) || isNanoBanana21Model(ref),
    capabilities: NANO_BASE,
    openaiWire: NANO_OPENAI_THINKING_WIRE,
    dynamicCapabilities: (ref, protocol) =>
      isNanoBanana21Model(ref)
        ? {
            ...NANO_THINKING,
            aspectRatios: NANO_EXTENDED_RATIOS,
            ...(protocol === "gemini"
              ? {
                  defaultResolution: "1k",
                  requestFields: ["aspectRatio", "imageSize", "thinkingLevel"],
                }
              : {
                  requestFields: [
                    "aspect_ratio",
                    "image_size",
                    "thinking_level",
                  ],
                }),
          }
        : undefined,
  },
];
