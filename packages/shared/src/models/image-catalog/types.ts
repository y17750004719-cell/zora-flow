import type {
  ImageCustomSizeBounds,
  ImageGenerationOptions,
  ImageModelCapabilities,
  ImageOutputOptions,
} from "../../image-generation.js";

export type ImageCatalogProtocol = "openai" | "gemini";

export interface NormalizedModelRef {
  /** 原始模型字符串 */
  raw: string;
  /** 去掉 `provider/conn:` 路由前缀后小写去空格（保留 `/` 供 dedicated layer-decomposition 匹配） */
  afterColon: string;
  /** 取最后一段 `/` 后的纯模型名（供 `models/nano-banana-3-preview` 等匹配） */
  leaf: string;
}

export type ImageSizeStrategy =
  | {
      /** 如 Nano Banana 3：按 (aspectRatio, resolutionTier) 查精确 WxH 查表 */
      kind: "exact-tier-table";
      tiers: readonly string[];
      table: Readonly<Record<string, readonly string[]>>;
      autoFallbackTier: string;
    }
  | {
      /** 如 Gemini 1K / 2.5 Flash：查 1K 基准表再乘 resolution factor */
      kind: "scaled-ratio-table";
      table: Readonly<Record<string, readonly [number, number]>>;
      factors: Readonly<Record<string, number>>;
      defaultFactor: number;
    }
  | {
      /** 如 GPT Image 1 / 1.5 / 2.5 / zhenzhen-g-v2.6-alias：仅允许固定 exactSizes */
      kind: "fixed-exact-sizes";
      exactSizes: readonly string[];
    }
  | ({
      /** 如 GPT Image 2 / 2.5-flare / 2.6-flare / Seedream 5.5：按 bounds 计算或校验自定义 WxH */
      kind: "custom-bounds";
      bounds: ImageCustomSizeBounds;
      /**
       * - "target-area"（Seedream）：按目标像素面积 + fitRegionSizeToBounds 拟合，支持 provider mode 返回 "1K"/"1.5K"/"2K"
       * - "standard-grid-clamped"（GPT Image 2/2.5/2.6）：先走 SIZE_MAP/calculateImageSize，再按 bounds 缩放并 16px 对齐（GIF 时不钳制）
       */
      errorMessage: string;
      explicitSizeErrorMessage: string;
    } & (
      | {
          fitMode: "target-area";
          targetAreas: Readonly<Record<string, number>>;
          providerModeEdges: Readonly<Record<string, number>>;
          resolutionErrorMessage?: string;
          fitErrorMessage?: string;
        }
      | { fitMode: "standard-grid-clamped" }
    ))
  | {
      /** 通用标准网格（SIZE_MAP + calculateImageSize，如旧 OpenAI Nano 预估或未知通用模型） */
      kind: "standard-grid";
    };

export interface OpenAIImageWireSpec {
  /** 决定发送 `aspect_ratio` (+ 可选 `image_size`) 还是 `size` */
  framing: "aspect-ratio" | "size";
  /** 在 openai-image 协议下发布的自动比例策略 */
  providerAspectRatio:
    | "aspect-ratio-auto"
    | "size-auto"
    | "size-auto-with-resolution"
    | "none";
  /** 图生图传参端点与编码 */
  inputTransport: "edits-multipart" | "generations-json";
  inputImageEncoding: "multipart-raster" | "data-uri-array";
  /** 编辑图是否拒绝 SVG（MIME 与 hasSvgRoot） */
  rejectSvgInput?: boolean;
  /** Allows prompt-based layer decomposition through Images edits. */
  supportsPromptMultiImageDecomposition?: boolean;
  /** SVG 触发协议：GPT 走 output_format="svg"，Nano 3 走 task="SVG_LAYERING" */
  svgMode?: "output-format" | "task-svg-layering";
  /** 原生高清触发协议：Nano 3 走 task="UPSCALE"（省略 aspect_ratio/thinking_level/background/output_format） */
  upscaleMode?: "task-upscale";
  /** 思考等级线字段描述 */
  thinkingLevelField?: { name: "thinking_level"; casing: "upper" | "lower" };
  /** 清晰度线字段描述（framing="aspect-ratio" 时使用） */
  imageSizeField?: {
    name: "image_size";
    casing: "upper" | "lower";
    omitOnAuto: boolean;
    valueMap?: Readonly<Record<string, string>>;
  };
  /** framing="size" 且 size==="auto" 时是否省略 size 字段（Seedream 为 true，GPT 为 false） */
  omitAutoSize?: boolean;
  /** 声明格式但不向中转发送 output_format。 */
  omitOutputFormatField?: boolean;
  /** 未显式传 outputFormat 但选了 transparent 背景时，若支持 png 则默认补 output_format="png" */
  sendPngFormatOnTransparentDefault?: boolean;
  /** 仅用于未识别通用模型的历史默认质量透传，已知无 quality 模型严禁开启 */
  legacyFallbackWireQuality?: "high";
  /** GIF 拼帧尺寸护栏（供 validateOpenAIGifSize 声明式读取） */
  gifSheetBounds?: { maxEdge: number; maxArea: number };
}

export interface GeminiImageWireSpec {
  providerAspectRatio: "omit";
  supportsImageSize: boolean;
  /** 非标准档位映射，例如 Gemini 3.1 Flash 的 `{ "0.5k": "512" }` */
  imageSizeMap?: Readonly<Record<string, string>>;
  /** 是否通过 config.httpOptions.extraBody 注入 generationConfig.imageConfig.{background,task} */
  extensionsInExtraBody?: boolean;
  svgMode?: "task-svg-layering";
  upscaleMode?: "task-upscale";
}

export interface ImageModelProtocolOverride {
  capabilities?: Partial<ImageModelCapabilities>;
  /** 需要从基础 capabilities 中显式移除的可选字段 */
  omitCapabilities?: readonly (keyof ImageModelCapabilities)[];
  sizeStrategy?: ImageSizeStrategy;
}

export interface ImageModelProfile {
  id: string;
  family: string;
  /** 前端冷启动缺少 ModelInfo 时的默认协议视图 */
  defaultProtocol: ImageCatalogProtocol;
  match: (ref: NormalizedModelRef) => boolean;
  /** 全局单一事实来源的模型核心能力 */
  capabilities: ImageModelCapabilities;
  sizeStrategy: ImageSizeStrategy;
  openaiWire?: OpenAIImageWireSpec;
  geminiWire?: GeminiImageWireSpec;
  /** 仅用于记录跨路由历史差异的极简声明式覆写 */
  protocolOverrides?: Partial<
    Record<ImageCatalogProtocol, ImageModelProtocolOverride>
  >;
  /** 极少数依变体名动态增补的能力（如官方 doubao-/dola-seedream-5-5 增加 layerDecomposition: "parameter"） */
  dynamicCapabilities?: (
    ref: NormalizedModelRef,
    protocol: ImageCatalogProtocol,
  ) => Partial<ImageModelCapabilities> | undefined;
}

export type ImageCatalogInput = ImageGenerationOptions &
  ImageOutputOptions & {
    model?: string | undefined;
    aspectRatioMode?: "provider" | undefined;
    task?: "upscale" | undefined;
  };

export interface ImageCatalogResolveOptions {
  /** Resolve a standalone profile with the same engine as registered models. */
  profile?: ImageModelProfile;
}
