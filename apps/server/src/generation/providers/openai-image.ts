import {
  type ImageModelCapabilities,
  type OpenAIImageWireSpec,
  calculateImageModelSize,
  imageModelSupportsAspectRatio,
  isLayerDecompositionOnlyModel,
  resolveImageCapabilitiesForProtocol,
  resolveImageModelOptions,
  resolveOpenAIWireSpec,
} from "@zora/shared";
import { fileTypeFromBuffer } from "file-type";
import OpenAI, { toFile } from "openai";

import { hasSvgRoot } from "../../lib/file-validation.js";
import { structuredLogger } from "../../utils/structured-logger.js";
import { assertCapabilities } from "../image-capabilities.js";
import { imageOutputOptionsSchema } from "../image-options.js";
import type {
  GeneratedImage,
  ImageGenerateParams,
  ImageProvider,
  ModelInfo,
} from "../types.js";
import {
  GenerationError,
  downloadImageBuffer,
  extractProviderErrorStatus,
  formatProviderHttpError,
} from "../utils.js";
import {
  type LayerDecompositionProviderParams,
  applyRequestedLayerMetadata,
  buildPromptLayerDecompositionInstruction,
  parseDecomposedLayersResponse,
  requestLayerDecomposition,
  validatePromptLayerDecompositionParams,
} from "./layer-decomposition.js";
import {
  buildOpenAIRequestFields,
  validateOpenAIGifSize,
} from "./openai-image-options.js";

export class OpenAIImageProvider implements ImageProvider {
  readonly name: string;
  readonly models: readonly ModelInfo[];
  private client: OpenAI;
  private modelMap: Record<string, string>;
  private apiKey: string;

  constructor(
    apiKey: string,
    baseURL?: string,
    options?: {
      name?: string;
      models?: readonly ModelInfo[];
      modelMap?: Record<string, string>;
      /** Test-only transport override; production uses the OpenAI SDK default. */
      fetch?: typeof fetch;
    },
  ) {
    this.name = options?.name ?? "openai";
    this.models = (options?.models ?? []).map((model) => {
      const capabilityModel =
        model.capabilityModel ??
        options?.modelMap?.[model.id] ??
        model.model ??
        model.id;
      const imageCapabilities = buildOpenAIProtocolCapabilities(
        capabilityModel,
        model.protocol,
      );
      return {
        ...model,
        protocol: model.protocol ?? "openai-image",
        imageCapabilities,
      };
    });
    this.modelMap = options?.modelMap ?? {};
    this.apiKey = apiKey;
    this.client = new OpenAI({
      apiKey,
      maxRetries: 0,
      timeout: 30 * 60 * 1000,
      ...(baseURL ? { baseURL: normalizeOpenAIImageBaseURL(baseURL) } : {}),
      ...(options?.fetch ? { fetch: options.fetch } : {}),
    });
  }

  async decomposeLayers(params: LayerDecompositionProviderParams<AbortSignal>) {
    const entry = this.models.find(({ id }) => id === params.model);
    const capabilities = entry?.imageCapabilities;
    const mode = capabilities?.layerDecomposition;
    if (entry?.protocol !== "openai-image" || !capabilities || !mode)
      throw new GenerationError(
        this.name,
        "unsupported_option",
        "所选接口不支持拆图层。",
      );
    const model = this.modelMap[params.model] ?? entry.model ?? params.model;
    params.signal?.throwIfAborted();
    if (mode === "prompt-multi-image")
      return this.decomposePromptLayers(
        { ...params, model },
        capabilities,
        resolveOpenAIWireSpec(entry.capabilityModel ?? model),
      );

    return requestLayerDecomposition(
      this.client,
      this.name,
      mode,
      {
        model,
        image: await normalizeSeedreamInputImage(
          params.image,
          this.name,
          params.signal,
        ),
        prompt: params.prompt,
        signal: params.signal,
      },
      (error) =>
        formatProviderHttpError(
          "OpenAI",
          error,
          this.apiKey,
          describeOpenAIError,
        ),
    );
  }

  private async decomposePromptLayers(
    params: LayerDecompositionProviderParams<AbortSignal>,
    capabilities: ImageModelCapabilities,
    wire: OpenAIImageWireSpec,
  ) {
    validatePromptLayerDecompositionParams(params, capabilities, this.name);
    const { signal } = params;
    const options = capabilities.layerDecompositionOptions;
    const thinking = wire.thinkingLevelField;
    try {
      const image = await this.prepareEditImages(
        [params.image],
        signal,
        wire.rejectSvgInput,
      );
      signal?.throwIfAborted();
      const body = {
        model: params.model,
        image,
        prompt: buildPromptLayerDecompositionInstruction(params, options),
        aspect_ratio: params.aspectRatio ?? "auto",
        image_size: (
          params.resolution ??
          options?.defaultResolution ??
          "2k"
        ).toUpperCase(),
        ...(thinking
          ? { [thinking.name]: thinking.casing === "upper" ? "HIGH" : "high" }
          : {}),
      };
      // Keep the backdrop opaque and leave the optional relay output format unset.
      structuredLogger.info("openai_layer_decomposition_request", {
        provider: this.name,
        apiModel: params.model,
        requestedLayers:
          params.layers?.length ??
          params.numLayers ??
          options?.defaultNumLayers ??
          4,
        imageSize: body.image_size,
        aspectRatio: body.aspect_ratio,
        hasNamedLayers: Boolean(params.layers),
      });
      const response = await this.client.images.edit(
        body,
        signal ? { signal } : undefined,
      );
      signal?.throwIfAborted();
      const layers = parseDecomposedLayersResponse(response, this.name);
      structuredLogger.info("openai_layer_decomposition_response", {
        provider: this.name,
        apiModel: params.model,
        returnedLayers: layers.length,
      });
      return applyRequestedLayerMetadata(layers, params.layers);
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof GenerationError) throw error;
      const statusCode = extractProviderErrorStatus(error);
      throw new GenerationError(
        this.name,
        "api_error",
        formatProviderHttpError(
          "OpenAI",
          error,
          this.apiKey,
          describeOpenAIError,
        ),
        {
          cause: error,
          ...(statusCode !== undefined ? { statusCode } : {}),
        },
      );
    }
  }

  validateParams(params: ImageGenerateParams): void {
    this.validateRequest(params);
  }

  private validateRequest(initialParams: ImageGenerateParams) {
    const params = {
      ...initialParams,
      ...imageOutputOptionsSchema.parse(initialParams),
    };
    const entry = this.models.find(({ id }) => id === params.model);
    const mappedModel = this.modelMap[params.model];
    const ruleModel =
      entry?.capabilityModel ?? mappedModel ?? entry?.model ?? params.model;
    const wire: OpenAIImageWireSpec = resolveOpenAIWireSpec(ruleModel);
    const { providerAspectRatio: declaredAspectRatio, ...baseCaps } =
      entry?.imageCapabilities ?? buildOpenAIProtocolCapabilities(ruleModel);
    const providerAspectRatio = entry ? declaredAspectRatio : undefined;
    const caps = {
      ...baseCaps,
      ...(providerAspectRatio ? { providerAspectRatio } : {}),
    };
    const validation = {
      provider: this.name,
      errorCodes: {
        format: "unsupported_format",
        inputCount: "invalid_input",
        outputCount: "invalid_input",
      },
    };
    if (!wire.legacyFallbackWireQuality && !caps.inputModes.length) {
      const baseCaps = resolveImageCapabilitiesForProtocol(ruleModel, "openai");
      if (isLayerDecompositionOnlyModel(baseCaps))
        assertCapabilities(baseCaps, params, validation);
    }
    if (params.editMask && caps.supportsEditMask) {
      if (params.outputFormat === "gif" || params.outputFormat === "svg")
        throw new GenerationError(
          this.name,
          "unsupported_format",
          "OpenAI mask editing requires static images.",
        );
      if (!params.inputImages?.length)
        throw new GenerationError(
          this.name,
          "invalid_input",
          "OpenAI mask editing requires an input image.",
        );
    }

    // Uncatalogued gateways historically accept one reference through Images edits.
    const validationCaps =
      wire.legacyFallbackWireQuality && caps.maxInputImages !== 0
        ? { ...caps, inputModes: ["text-to-image", "image-to-image"] as const }
        : caps;
    const sizing = {
      ...params,
      model: ruleModel,
      ...(params.aspectRatioMode && providerAspectRatio === "size-auto"
        ? { resolution: "auto" }
        : {}),
    };
    try {
      // The framing resolver owns the diagnostics for legacy ratio-only routes.
      const checkFramingFirst =
        wire.framing === "aspect-ratio" &&
        (!caps.outputFormats.length || params.size !== undefined);
      const framing = checkFramingFirst
        ? calculateImageModelSize(sizing, "openai")
        : undefined;
      assertCapabilities(
        validationCaps,
        {
          ...params,
          ...(wire.framing === "size" && params.size === "auto"
            ? { size: undefined }
            : {}),
        },
        validation,
      );
      const dimensions = framing ?? calculateImageModelSize(sizing, "openai");
      validateOpenAIGifSize(sizing, this.name, dimensions);
      return {
        params,
        caps,
        wire,
        ruleModel,
        providerAspectRatio,
        dimensions,
        model: mappedModel ?? params.model,
      };
    } catch (error) {
      if (error instanceof GenerationError) throw error;
      const statusCode = extractProviderErrorStatus(error);
      throw new GenerationError(
        this.name,
        "invalid_input",
        error instanceof Error
          ? error.message
          : "Invalid OpenAI image options.",
      );
    }
  }

  async generate(initialParams: ImageGenerateParams): Promise<GeneratedImage> {
    const {
      params,
      caps,
      wire,
      ruleModel,
      providerAspectRatio,
      dimensions,
      model,
    } = this.validateRequest(initialParams);
    const { width, height, size } = dimensions;
    const options = resolveImageModelOptions(
      { ...params, model: ruleModel },
      "openai",
    );
    const upscale =
      params.task === "upscale" && wire.upscaleMode === "task-upscale";
    const mimeType = getOutputMimeType(
      upscale ? undefined : params.outputFormat,
    );
    const fields = buildOpenAIRequestFields(
      params,
      caps,
      wire,
      options,
      size,
      providerAspectRatio,
    );
    if (params.outputFormat === "gif") {
      structuredLogger.info("openai_gif_generation", {
        provider: this.name,
        model: params.model,
        frameCount: params.frameCount,
        frameDurationMs: params.frameDurationMs,
      });
    }

    try {
      const payload = { model, prompt: params.prompt, ...fields };
      const requestOptions = params.signal
        ? { signal: params.signal }
        : undefined;
      if (
        wire.inputTransport === "edits-multipart" &&
        params.inputImages?.length
      ) {
        structuredLogger.info("openai_image_edit_mode", {
          provider: this.name,
        });
        const response = await this.client.images.edit(
          {
            ...payload,
            image: await this.prepareEditImages(
              params.inputImages,
              params.signal,
              wire.rejectSvgInput,
            ),
            ...(params.editMask
              ? {
                  mask: await toFile(params.editMask, "mask.png", {
                    type: "image/png",
                  }),
                }
              : {}),
          } as unknown as Parameters<typeof this.client.images.edit>[0],
          requestOptions,
        );
        return this.extractOpenAIImageOutput(
          response,
          { mimeType, width, height },
          true,
        );
      }

      let image: string[] | undefined;
      if (wire.inputTransport === "generations-json") {
        structuredLogger.info("openai_image_generation", {
          provider: this.name,
          model: params.model,
          inputImageCount: params.inputImages?.length ?? 0,
          size,
        });
        if (params.inputImages?.length)
          image = await Promise.all(
            params.inputImages.map((url) =>
              normalizeSeedreamInputImage(url, this.name, params.signal),
            ),
          );
      }
      const response = await this.client.images.generate(
        {
          ...payload,
          ...(image ? { image } : {}),
        } as unknown as Parameters<typeof this.client.images.generate>[0],
        requestOptions,
      );
      return this.extractOpenAIImageOutput(response, {
        mimeType,
        width,
        height,
      });
    } catch (error) {
      params.signal?.throwIfAborted();
      if (error instanceof GenerationError) throw error;
      const statusCode = extractProviderErrorStatus(error);
      throw new GenerationError(
        this.name,
        "api_error",
        formatProviderHttpError(
          "OpenAI",
          error,
          this.apiKey,
          describeOpenAIError,
        ),
        {
          cause: error,
          ...(statusCode !== undefined ? { statusCode } : {}),
        },
      );
    }
  }

  private prepareEditImages(
    urls: string[],
    signal?: AbortSignal,
    rejectSvg?: boolean,
  ) {
    const rejectSvgInput = () => {
      throw new GenerationError(
        this.name,
        "unsupported_input",
        "OpenAI image edits require raster input. SVG input is unsupported.",
      );
    };
    return Promise.all(
      urls.map(async (url, index) => {
        const buffer = await downloadImageBuffer(
          url,
          `${this.name}: failed to download input image for editing`,
          signal,
          rejectSvg
            ? (mimeType) => {
                if (
                  mimeType.split(";", 1)[0]?.trim().toLowerCase() ===
                  "image/svg+xml"
                )
                  rejectSvgInput();
              }
            : undefined,
        );
        if (rejectSvg && hasSvgRoot(buffer)) rejectSvgInput();
        const detected = await fileTypeFromBuffer(buffer);
        const mime =
          detected?.mime ??
          /^data:([^;]+);base64,/.exec(url)?.[1] ??
          "application/octet-stream";
        return toFile(
          buffer,
          `input-${index}.${detected?.ext ?? mime.split("/")[1] ?? "bin"}`,
          { type: mime },
        );
      }),
    );
  }

  private extractOpenAIImageOutput(
    response: unknown,
    info: Omit<GeneratedImage, "url">,
    edit = false,
  ): GeneratedImage {
    const output = (response as OpenAI.Images.ImagesResponse).data?.[0];
    if (output?.b64_json && (edit || !output.url))
      return {
        ...info,
        url: toOutputDataUrl(output.b64_json, info.mimeType, this.name),
      };
    if (output?.url) return { ...info, url: output.url };
    throw new GenerationError(
      this.name,
      "no_output",
      edit
        ? "OpenAI edit API returned no image data"
        : "OpenAI returned no image URL or base64 image data",
    );
  }
}

function buildOpenAIProtocolCapabilities(
  ruleModel: string,
  protocol?: ModelInfo["protocol"],
): ImageModelCapabilities {
  const wire = resolveOpenAIWireSpec(ruleModel);
  const baseCaps = resolveImageCapabilitiesForProtocol(ruleModel, "openai");
  const {
    providerAspectRatio: _,
    supportsEditMask,
    nativeUpscale,
    layerDecomposition,
    layerDecompositionOptions,
    ...caps
  } = baseCaps;
  if (protocol !== "openai-image" && protocol !== undefined)
    return {
      ...caps,
      inputModes: caps.inputModes.filter((mode) => mode !== "image-to-image"),
      maxInputImages: 0,
    };
  const imageField =
    wire.inputTransport === "generations-json" ? "image" : "image[]";
  return {
    ...caps,
    ...(supportsEditMask ? { supportsEditMask } : {}),
    ...(nativeUpscale ? { nativeUpscale } : {}),
    ...(protocol === "openai-image" &&
    layerDecomposition &&
    (layerDecomposition !== "prompt-multi-image" ||
      wire.supportsPromptMultiImageDecomposition)
      ? {
          layerDecomposition,
          ...(layerDecompositionOptions ? { layerDecompositionOptions } : {}),
        }
      : {}),
    ...(wire.providerAspectRatio !== "none" &&
    (wire.inputTransport === "generations-json" ||
      imageModelSupportsAspectRatio(caps))
      ? { providerAspectRatio: wire.providerAspectRatio }
      : {}),
    ...(protocol === "openai-image" &&
    caps.inputModes.includes("image-to-image")
      ? {
          requestFields: [
            ...new Set([
              ...(caps.requestFields ?? []),
              imageField,
              ...(supportsEditMask ? ["mask"] : []),
            ]),
          ],
        }
      : {}),
  };
}

function normalizeOpenAIImageBaseURL(baseURL: string): string {
  const trimmed = baseURL.replace(/\/+$/, "");
  return /\/(?:api\/)?v\d+(?:beta\d*)?$/i.test(trimmed)
    ? trimmed
    : `${trimmed}/v1`;
}

export async function normalizeSeedreamInputImage(
  imageUrl: string,
  providerName: string,
  signal?: AbortSignal,
): Promise<string> {
  let buffer: Buffer;
  let declaredMime: string | undefined;
  if (/^data:/i.test(imageUrl)) {
    const match = /^data:([^;,]+);base64,([A-Za-z0-9+/]+={0,2})$/i.exec(
      imageUrl,
    );
    if (!match || !match[1] || !match[2] || match[2].length % 4 === 1)
      throw new GenerationError(
        providerName,
        "invalid_input",
        "Invalid Seedream input image data URI.",
      );
    buffer = Buffer.from(match[2], "base64");
    if (!buffer.length || buffer.toString("base64") !== match[2])
      throw new GenerationError(
        providerName,
        "invalid_input",
        "Invalid Seedream input image base64 data.",
      );
    declaredMime = match[1];
  } else {
    buffer = await downloadImageBuffer(
      imageUrl,
      `${providerName}: failed to download input image for Seedream`,
      signal,
    );
  }
  const detected = await fileTypeFromBuffer(buffer);
  const detectedMime = detected?.mime?.toLowerCase();
  const declared = declaredMime?.toLowerCase();
  if (detectedMime && !detectedMime.startsWith("image/"))
    throw new GenerationError(
      providerName,
      "invalid_input",
      "Seedream input must be a valid image.",
    );
  const mime =
    detectedMime ?? (declared?.startsWith("image/") ? declared : undefined);
  if (!mime)
    throw new GenerationError(
      providerName,
      "invalid_input",
      "Seedream input must be a valid image.",
    );
  const normalizedMime = mime === "image/jpg" ? "image/jpeg" : mime;
  return `data:${normalizedMime};base64,${buffer.toString("base64")}`;
}

function toOutputDataUrl(
  data: string,
  mimeType: string,
  providerName: string,
): string {
  if (mimeType === "image/svg+xml" && !hasSvgRoot(Buffer.from(data, "base64")))
    throw new GenerationError(
      providerName,
      "invalid_output",
      "OpenAI image API did not return valid SVG output.",
    );
  return `data:${mimeType};base64,${data}`;
}

function getOutputMimeType(
  format: ImageGenerateParams["outputFormat"],
): string {
  switch (format) {
    case "gif":
      return "image/gif";
    case "svg":
      return "image/svg+xml";
    case "webp":
      return "image/webp";
    case "jpg":
      return "image/jpeg";
    default:
      return "image/png";
  }
}

function describeOpenAIError(
  error: unknown,
  status: number | undefined,
): string {
  let message = error instanceof Error ? error.message : "Unknown OpenAI error";
  if (status === undefined && error instanceof Error) {
    const seen = new Set<Error>([error]);
    const nextCause = (current: Error): unknown =>
      current.cause ??
      (current instanceof AggregateError ? current.errors[0] : undefined);
    let cause = nextCause(error);
    let detail: string | undefined;
    while (cause instanceof Error && !seen.has(cause)) {
      seen.add(cause);
      const code =
        "code" in cause && typeof cause.code === "string" ? cause.code : "";
      const reason = cause.message.trim();
      if (code || reason) detail = [code, reason].filter(Boolean).join(": ");
      cause = nextCause(cause);
    }
    if (detail && detail !== message) message += ` (${detail})`;
  }
  return message;
}
