import {
  type GenerateContentResponse,
  GoogleGenAI,
  type HttpOptions,
  ThinkingLevel,
} from "@google/genai";
import {
  calculateImageModelSize,
  normalizeGeminiBaseUrl,
  resolveGeminiWireSpec,
  resolveImageCapabilitiesForProtocol,
  resolveImageModelOptions,
} from "@zora/shared";
import { runWithOutboundProxy } from "../../net/outbound-proxy.js";

import { detectImageMimeType } from "../../lib/file-validation.js";
import { sanitizeSvg } from "../../lib/svg-sanitizer.js";
import { structuredLogger } from "../../utils/structured-logger.js";
import { assertCapabilities } from "../image-capabilities.js";

import type {
  GeneratedImage,
  ImageGenerateParams,
  ImageProvider,
  ModelInfo,
} from "../types.js";
import {
  GenerationError,
  extractProviderErrorStatus,
  fetchAsBase64,
  formatProviderHttpError,
} from "../utils.js";
import {
  type LayerDecompositionProviderParams,
  type RawDecomposedLayer,
  applyRequestedLayerMetadata,
  assertDecomposedLayerCount,
  buildPromptLayerDecompositionInstruction,
  validatePromptLayerDecompositionParams,
} from "./layer-decomposition.js";

// ── Constants ────────────────────────────────────────────────────────────

const SVG_MIME = "image/svg+xml";
const IMAGE_SIGNATURE_BYTES = 4096;
const GENERATE_CONTENT_IMAGE_MIME_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/heic",
  "image/heif",
];

type GoogleImageProviderOptions = {
  name: string;
  baseUrl?: string;
  models: readonly ModelInfo[];
  modelMap?: Record<string, string>;
  proxy?: import("@zora/shared").ProviderProxyConfig | undefined;
};

/** Gemini finish reasons that indicate content policy / safety blocks. */
const SAFETY_FINISH_REASONS = new Set([
  "SAFETY",
  "IMAGE_SAFETY",
  "PROHIBITED_CONTENT",
  "IMAGE_PROHIBITED_CONTENT",
  "IMAGE_RECITATION",
]);

// ── Provider ─────────────────────────────────────────────────────────────

export class GoogleImageProvider implements ImageProvider {
  readonly name: string;
  readonly models: readonly ModelInfo[];

  private client: GoogleGenAI;
  private proxy: import("@zora/shared").ProviderProxyConfig | undefined;
  private modelMap: Record<string, string>;
  private apiKey: string;

  constructor(apiKey: string, options: GoogleImageProviderOptions) {
    this.name = options.name;
    this.proxy = options.proxy;
    this.modelMap = options.modelMap ?? {};
    this.apiKey = apiKey;
    const httpOptions: HttpOptions = {
      apiVersion: "v1beta",
      timeout: 30 * 60 * 1000,
      // The default makes one fetch and preserves the HTTP status on ApiError.
      ...(options.baseUrl
        ? { baseUrl: normalizeGeminiBaseUrl(options.baseUrl) }
        : {}),
    };
    this.client = new GoogleGenAI({ apiKey, httpOptions });
    this.models = options.models.map((model) => {
      const nativeModel =
        model.capabilityModel ??
        this.modelMap[model.id] ??
        model.model ??
        model.id;
      const { providerAspectRatio: _, ...caps } =
        resolveImageCapabilitiesForProtocol(nativeModel, "gemini");
      const wire = resolveGeminiWireSpec(nativeModel);
      return {
        ...model,
        protocol: "gemini",
        imageCapabilities: {
          ...caps,
          requestFields: [
            ...(model.protocol === "gemini" ? ["contents"] : []),
            "aspectRatio",
            ...(wire.supportsImageSize ? ["imageSize"] : []),
            ...(caps.thinkingLevels ? ["thinkingLevel"] : []),
            ...(caps.backgrounds?.length ? ["background"] : []),
            ...(caps.nativeUpscale || caps.svg ? ["task"] : []),
          ],
          providerAspectRatio: wire.providerAspectRatio,
        },
      };
    });
  }

  async decomposeLayers(
    params: LayerDecompositionProviderParams<AbortSignal>,
  ): Promise<RawDecomposedLayer[]> {
    const entry = this.models.find(({ id }) => id === params.model);
    const capabilities = entry?.imageCapabilities;
    if (capabilities?.layerDecomposition !== "prompt-multi-image")
      throw new GenerationError(
        this.name,
        "unsupported_option",
        "所选接口不支持拆图层。",
      );
    validatePromptLayerDecompositionParams(params, capabilities, this.name);
    const { signal } = params;
    const options = capabilities.layerDecompositionOptions;
    const apiModel =
      this.modelMap[params.model] ?? entry?.model ?? params.model;
    const imageSize = (
      params.resolution ??
      options?.defaultResolution ??
      "2k"
    ).toUpperCase();
    const aspectRatio =
      params.aspectRatio === "auto" ? undefined : params.aspectRatio;
    try {
      const imageParts = await this.prepareInputImageParts(
        [params.image],
        signal,
      );
      signal?.throwIfAborted();
      structuredLogger.info("gemini_layer_decomposition_request", {
        provider: this.name,
        apiModel,
        requestedLayers:
          params.layers?.length ??
          params.numLayers ??
          options?.defaultNumLayers ??
          4,
        imageSize,
        aspectRatio: aspectRatio ?? "auto",
        hasNamedLayers: Boolean(params.layers),
      });
      const response = await runWithOutboundProxy(this.proxy, () =>
        this.client.models.generateContent({
          model: apiModel,
          contents: [
            {
              role: "user",
              parts: [
                ...imageParts,
                {
                  text: buildPromptLayerDecompositionInstruction(
                    params,
                    options,
                  ),
                },
              ],
            },
          ],
          config: {
            responseModalities: ["IMAGE"],
            ...(signal ? { abortSignal: signal } : {}),
            imageConfig: { imageSize, ...(aspectRatio ? { aspectRatio } : {}) },
            thinkingConfig: { thinkingLevel: ThinkingLevel.HIGH },
          },
        }),
      );
      signal?.throwIfAborted();
      const candidate = this.assertCandidateSafe(response);
      const images = (candidate?.content?.parts ?? []).flatMap((part) => {
        if (part.thought || !part.inlineData?.data || !part.inlineData.mimeType)
          return [];
        const mime = normalizeMimeType(part.inlineData.mimeType);
        if (mime === SVG_MIME || !mime.startsWith("image/")) return [];
        const b64Json = part.inlineData.data.replace(/\s+/g, "");
        return b64Json ? [b64Json] : [];
      });
      assertDecomposedLayerCount(images.length, this.name);
      structuredLogger.info("gemini_layer_decomposition_response", {
        provider: this.name,
        apiModel,
        returnedLayers: images.length,
      });
      return applyRequestedLayerMetadata(
        images.map((b64Json, zIndex) => ({
          b64Json,
          zIndex,
          url: undefined,
          name: undefined,
          description: undefined,
          size: undefined,
          outputFormat: undefined,
          boundingBox: undefined,
        })),
        params.layers,
      );
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof GenerationError) throw error;
      const statusCode = extractProviderErrorStatus(error);
      throw new GenerationError(
        this.name,
        "api_error",
        formatProviderHttpError("Gemini", error, this.apiKey),
        {
          cause: error,
          ...(statusCode !== undefined ? { statusCode } : {}),
        },
      );
    }
  }

  private async prepareInputImageParts(
    urls: readonly string[],
    signal?: AbortSignal,
  ) {
    signal?.throwIfAborted();
    return Promise.all(
      urls.map(async (url) => {
        const { mimeType, data } = await fetchAsBase64(
          this.name,
          url.replace(/^(data:[^;,]+)(?:;[^;,]+)+(?=;base64,)/i, "$1"),
          signal,
        );
        const normalized = normalizeMimeType(mimeType);
        const prefix = Buffer.from(
          data.slice(0, Math.ceil(IMAGE_SIGNATURE_BYTES / 3) * 4),
          "base64",
        ).subarray(0, IMAGE_SIGNATURE_BYTES);
        if (
          !GENERATE_CONTENT_IMAGE_MIME_TYPES.includes(normalized) ||
          (await detectImageMimeType(
            prefix,
            GENERATE_CONTENT_IMAGE_MIME_TYPES,
          )) !== normalized
        )
          throw new GenerationError(
            this.name,
            "unsupported_input",
            "Gemini generateContent requires a supported raster image with a matching MIME type.",
          );
        return { inlineData: { mimeType: normalized, data } };
      }),
    );
  }

  private assertCandidateSafe(response: GenerateContentResponse) {
    const candidate = response.candidates?.[0];
    if (
      candidate?.finishReason &&
      SAFETY_FINISH_REASONS.has(candidate.finishReason)
    )
      throw new GenerationError(
        this.name,
        "safety_filter",
        `Image generation blocked by safety filter (reason: ${candidate.finishReason})`,
      );
    if (response.promptFeedback?.blockReason)
      throw new GenerationError(
        this.name,
        "safety_filter",
        `Prompt blocked by safety filter (reason: ${response.promptFeedback.blockReason})`,
      );
    return candidate;
  }

  validateParams(params: ImageGenerateParams): void {
    const entry = this.models.find((item) => item.id === params.model);
    const caps = entry?.imageCapabilities;
    if (
      params.task === "upscale" &&
      caps?.nativeUpscale &&
      (!params.inputImages?.length ||
        params.inputImages.length > (caps.maxInputImages ?? 0))
    )
      throw new GenerationError(
        this.name,
        "invalid_input",
        `Gemini upscale requires 1 to ${caps.maxInputImages} input images.`,
      );
    assertCapabilities(caps, params);
    if (
      !caps &&
      (params.background !== undefined || params.outputFormat === "svg")
    )
      throw new GenerationError(
        this.name,
        "unsupported_option",
        "This Gemini route does not support background or SVG output.",
      );
    const model =
      entry?.capabilityModel ??
      this.modelMap[params.model] ??
      entry?.model ??
      params.model;
    try {
      resolveImageModelOptions({ ...params, model }, "gemini");
    } catch (error) {
      throw new GenerationError(
        this.name,
        "invalid_input",
        error instanceof Error
          ? error.message
          : "Invalid Gemini image options.",
      );
    }
  }

  async generate(params: ImageGenerateParams): Promise<GeneratedImage> {
    this.validateParams(params);
    const entry = this.models.find((item) => item.id === params.model);
    const apiModel = this.modelMap[params.model] ?? params.model;
    const ruleModel =
      entry?.capabilityModel ??
      this.modelMap[params.model] ??
      entry?.model ??
      apiModel;
    const wire = resolveGeminiWireSpec(ruleModel);
    const options = resolveImageModelOptions(
      { ...params, model: ruleModel },
      "gemini",
    );
    const upscale =
      options.task === "upscale" && wire.upscaleMode === "task-upscale";
    const svg =
      options.outputFormat === "svg" && wire.svgMode === "task-svg-layering";
    const aspectRatio = options.aspectRatio;
    const imageSize =
      options.resolution === "auto" || !wire.supportsImageSize
        ? undefined
        : (wire.imageSizeMap?.[options.resolution] ??
          options.resolution.toUpperCase());

    const inputImages = params.inputImages ?? [];
    structuredLogger.debug("gemini_image_request", {
      provider: this.name,
      apiModel,
      apiMode: "generateContent",
      aspectRatioMode: params.aspectRatioMode ?? null,
      hasAspectRatio: !params.aspectRatioMode && !upscale,
      imageSize: imageSize ?? null,
      inputImageCount: inputImages.length,
      ...(upscale ? { task: "UPSCALE" } : svg ? { task: "SVG_LAYERING" } : {}),
    });
    let inlineData: { data?: string; mimeType?: string } | undefined;
    try {
      const parts = await this.prepareInputImageParts(
        inputImages,
        params.signal,
      );
      params.signal?.throwIfAborted();
      const sendAspectRatio = !upscale && !params.aspectRatioMode;
      const imageConfigExtensions = {
        ...(upscale
          ? { task: "UPSCALE" }
          : svg
            ? { task: "SVG_LAYERING" }
            : {}),
        ...(!svg && options.background
          ? { background: options.background.toUpperCase() }
          : {}),
      };
      const response = await runWithOutboundProxy(this.proxy, () =>
        this.client.models.generateContent({
          model: apiModel,
          contents: [
            {
              role: "user",
              parts: upscale ? parts : [{ text: params.prompt }, ...parts],
            },
          ],
          config: {
            responseModalities: svg ? ["TEXT", "IMAGE"] : ["IMAGE"],
            ...(params.signal ? { abortSignal: params.signal } : {}),
            ...(wire.extensionsInExtraBody &&
            Object.keys(imageConfigExtensions).length
              ? {
                  httpOptions: {
                    extraBody: {
                      generationConfig: { imageConfig: imageConfigExtensions },
                    },
                  },
                }
              : {}),
            ...(sendAspectRatio || imageSize
              ? {
                  imageConfig: {
                    ...(sendAspectRatio ? { aspectRatio } : {}),
                    ...(imageSize ? { imageSize } : {}),
                  },
                }
              : {}),
            ...(!upscale && options.thinkingLevel
              ? {
                  thinkingConfig: {
                    thinkingLevel:
                      options.thinkingLevel === "high"
                        ? ThinkingLevel.HIGH
                        : options.thinkingLevel === "medium"
                          ? ThinkingLevel.MEDIUM
                          : ThinkingLevel.MINIMAL,
                  },
                }
              : {}),
          },
        }),
      );
      params.signal?.throwIfAborted();

      const candidate = this.assertCandidateSafe(response);
      const outputParts = candidate?.content?.parts?.filter(
        (part) => !part.thought,
      );
      inlineData = outputParts?.find((part) => {
        if (!part.inlineData?.data) return false;
        const mime = normalizeMimeType(part.inlineData.mimeType ?? "image/png");
        return svg
          ? mime === SVG_MIME
          : mime !== SVG_MIME && mime.startsWith("image/");
      })?.inlineData;
      if (svg) {
        let data = inlineData?.data;
        for (const part of outputParts ?? []) {
          if (data) break;
          data = svgTextAsBase64(part.text);
        }
        if (!data)
          throw new GenerationError(
            this.name,
            "invalid_output",
            "Gemini SVG_LAYERING 未返回 image/svg+xml 内容。",
          );
        inlineData = { data, mimeType: SVG_MIME };
      }
    } catch (err) {
      params.signal?.throwIfAborted();
      if (err instanceof GenerationError) throw err;
      const statusCode = extractProviderErrorStatus(err);
      throw new GenerationError(
        this.name,
        "api_error",
        formatProviderHttpError("Gemini", err, this.apiKey),
        {
          cause: err,
          ...(statusCode !== undefined ? { statusCode } : {}),
        },
      );
    }

    if (!inlineData?.data) {
      throw new GenerationError(
        this.name,
        "no_output",
        "Gemini returned no image data in response",
      );
    }

    const mimeType = normalizeMimeType(inlineData.mimeType ?? "image/png");
    const dataUri = `data:${mimeType};base64,${inlineData.data}`;
    const { width, height } = calculateImageModelSize(
      {
        ...params,
        model: ruleModel,
      },
      "gemini",
    );

    return { url: dataUri, mimeType, width, height };
  }
}

function normalizeMimeType(mimeType: string): string {
  return mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
}

function svgTextAsBase64(text: string | undefined): string | undefined {
  if (!text) return undefined;
  const source = text
    .trim()
    .replace(/^```(?:svg|xml)?\s*\n([\s\S]*?)\n```$/i, "$1")
    .trimStart()
    .replace(/^<\?xml\s[^?]*\?>/, "")
    .trim();
  if (!/^<svg(?=[\s>])[\s\S]*<\/svg>$/.test(source)) return undefined;
  try {
    return sanitizeSvg(source).toString("base64");
  } catch {
    return undefined;
  }
}
