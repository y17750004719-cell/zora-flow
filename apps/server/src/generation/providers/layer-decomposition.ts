import type {
  LayerDecompositionProviderParams,
  RawDecomposedLayer,
} from "@zora/addon-sdk";
export type {
  LayerDecompositionProviderParams,
  RawDecomposedLayer,
} from "@zora/addon-sdk";
import {
  type ImageModelCapabilities,
  type LayerDecompositionCapabilities,
  MAX_LAYERS_PER_FRAME,
  layerDecompositionOptionsSchema,
  validateLayerDecompositionRequestForCapabilities,
} from "@zora/shared";
import type OpenAI from "openai";
import { z } from "zod";
import { GenerationError } from "../utils.js";

const coordinate = z.union([
  z.number().finite(),
  z.string().trim().min(1).transform(Number).pipe(z.number().finite()),
]);
const bounds = z.tuple([coordinate, coordinate, coordinate, coordinate]);
const normalizedBounds = bounds.transform(
  ([x1, y1, x2, y2]): [number, number, number, number] | undefined => {
    if (x1 < 0 || y1 < 0 || x2 <= x1 || y2 <= y1 || x2 > 1000 || y2 > 1000)
      return undefined;
    const scale = x2 <= 1 && y2 <= 1 ? 1 : 1000;
    return [x1 / scale, y1 / scale, x2 / scale, y2 / scale];
  },
);
const layerSchema = z.object({
  url: z.string().min(1).optional(),
  b64_json: z
    .string()
    .transform((value) => value.replace(/\s+/g, "") || undefined)
    .optional(),
  z_index: z.number().int().optional(),
  zindex: z.number().int().optional(),
  name: z.string().optional(),
  size: z.string().optional(),
  output_format: z.string().optional(),
  outputType: z.string().optional(),
  description: z.string().optional(),
  bounding_box: z.unknown(),
  boundingBox: z.unknown(),
});

export function validatePromptLayerDecompositionParams(
  params: LayerDecompositionProviderParams<AbortSignal>,
  capabilities: ImageModelCapabilities,
  provider: string,
) {
  const { numLayers, layers, resolution, aspectRatio, seed } = params;
  const fields = {
    numLayers,
    layers: layers ? [...layers] : undefined,
    resolution,
    aspectRatio,
    seed,
  };
  const options = Object.values(fields).some((value) => value !== undefined)
    ? fields
    : undefined;
  const invalid = validateLayerDecompositionRequestForCapabilities(
    { note: params.prompt ?? "", options },
    capabilities,
  );
  if (invalid) throw new GenerationError(provider, "invalid_input", invalid);
  const parsed = layerDecompositionOptionsSchema.optional().safeParse(options);
  if (!parsed.success)
    throw new GenerationError(
      provider,
      "invalid_input",
      parsed.error.issues.find((issue) => issue.code === "custom")?.message ??
        "拆图层进阶参数无效。",
    );
  if (!params.image.trim())
    throw new GenerationError(
      provider,
      "invalid_input",
      "拆图层需要输入图片。",
    );
}

export function buildPromptLayerDecompositionInstruction(
  params: LayerDecompositionProviderParams<AbortSignal>,
  options?: LayerDecompositionCapabilities,
): string {
  const count =
    params.layers?.length ?? params.numLayers ?? options?.defaultNumLayers ?? 4;
  const prompt = [
    `Decompose this image into exactly ${count} separate, full-canvas PNG layers with identical dimensions. Return one image per layer in back-to-front order, with no collage or text.`,
    "Keep every element at its EXACT original pixel coordinates and scale. Do not re-center, enlarge, shift, or crop any layer.",
    "Layer 1 is the fully opaque background. Remove the foreground and seamlessly inpaint the areas it covered. Each subsequent layer isolates distinct foreground elements at their original positions on a transparent RGBA canvas.",
    ...(params.layers
      ? params.layers.map(
          (description, index) =>
            `(${index + 1}) ${description} ${
              index === 0
                ? "(clean, fully inpainted opaque background)"
                : "(isolated at its exact original position and scale on a transparent background)"
            }`,
        )
      : [
          "Choose coherent foreground groups and order them from farthest to nearest.",
        ]),
  ];
  const note = params.prompt?.trim();
  if (note) prompt.push(`Additional decomposition instructions: ${note}`);
  return prompt.join("\n");
}

export function applyRequestedLayerMetadata(
  layers: RawDecomposedLayer[],
  requestedDescriptions?: readonly string[],
): RawDecomposedLayer[] {
  return layers.map((layer, index) => ({
    ...layer,
    name: layer.name || (index === 0 ? "背景层" : `图层 ${index}`),
    description:
      layer.description ?? requestedDescriptions?.[index]?.slice(0, 500),
  }));
}

export function assertDecomposedLayerCount(count: number, provider: string) {
  if (!count)
    throw new GenerationError(
      provider,
      "no_output",
      "拆图层未返回任何图层数据。",
    );
  if (count === 1)
    throw new GenerationError(
      provider,
      "invalid_output",
      "模型仅返回 1 张图，请确认接口支持拆图层。",
    );
  if (count > MAX_LAYERS_PER_FRAME)
    throw new GenerationError(
      provider,
      "invalid_output",
      "模型返回的图层数量超过上限。",
    );
}

export function parseDecomposedLayersResponse(
  response: unknown,
  provider: string,
) {
  const result = z
    .object({ data: z.array(z.unknown()).optional() })
    .safeParse(response);
  if (!result.success)
    throw new GenerationError(
      provider,
      "invalid_output",
      "模型返回了无法识别的图层数据。",
    );
  const layers = result.data.data ?? [];
  assertDecomposedLayerCount(layers.length, provider);
  return layers
    .map((layer, index) => {
      const parsed = layerSchema.safeParse(layer);
      if (!parsed.success || !(parsed.data.url || parsed.data.b64_json))
        throw new GenerationError(
          provider,
          "invalid_output",
          "模型返回的图层缺少有效图片。",
        );
      const {
        url,
        b64_json,
        z_index,
        zindex,
        name,
        description,
        size,
        output_format,
        outputType,
        bounding_box,
        boundingBox,
      } = parsed.data;
      const boxValue = bounding_box ?? boundingBox;
      const box = z
        .object({
          absolute: bounds.optional(),
          normalized: normalizedBounds.optional().catch(undefined),
        })
        .safeParse(boxValue);
      const tuple = bounds.safeParse(boxValue);
      return {
        url,
        b64Json: b64_json,
        zIndex: z_index ?? zindex ?? index,
        name,
        description,
        size,
        outputFormat: output_format ?? outputType,
        boundingBox: box.success
          ? box.data
          : tuple.success
            ? tuple.data.every((value) => value >= 0 && value <= 1) &&
              tuple.data[2] > tuple.data[0] &&
              tuple.data[3] > tuple.data[1]
              ? { normalized: tuple.data }
              : { absolute: tuple.data }
            : undefined,
      };
    })
    .sort((a, b) => a.zIndex - b.zIndex);
}

export async function requestLayerDecomposition(
  client: OpenAI,
  provider: string,
  mode: "parameter" | "dedicated-model",
  params: LayerDecompositionProviderParams<AbortSignal>,
  formatError: (error: unknown) => string,
): Promise<RawDecomposedLayer[]> {
  const { signal, ...paramsBody } = params;
  const body = {
    ...paramsBody,
    prompt:
      params.prompt?.trim() ||
      "Decompose the image into separate transparent layers.",
    output_format: "png",
    ...(mode === "parameter"
      ? { layer_decomposition: true }
      : { response_format: "url", size: "2k" }),
  };
  try {
    const response = await client.post("/images/generations", {
      body,
      maxRetries: 0,
      ...(signal ? { signal } : {}),
    });
    return parseDecomposedLayersResponse(response, provider);
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof GenerationError) throw error;
    throw new GenerationError(provider, "api_error", formatError(error));
  }
}
