import { randomUUID } from "node:crypto";
import { type LayerFrameItem, MAX_LAYER_FRAME_EDGE } from "@zora/shared";
import type { ProviderProxyConfig } from "@zora/shared";
import sharp from "sharp";
import type { RawDecomposedLayer } from "../../generation/providers/layer-decomposition.js";
import { detectImageMimeType } from "../../lib/file-validation.js";
import { structuredLogger } from "../../utils/structured-logger.js";
import { JobServiceError } from "./job-service.js";
import {
  LAYER_IMAGE_PIXEL_LIMIT,
  type LayerFrameAssetIO,
  compositeLayerFrame,
} from "./layer-frame-composite.js";

import {
  MAX_LAYER_IMAGE_BYTES,
  downloadLayerImage,
} from "./layer-image-download.js";

async function readLayer(
  layer: RawDecomposedLayer,
  signal?: AbortSignal,
  proxy?: ProviderProxyConfig | undefined,
): Promise<Buffer> {
  signal?.throwIfAborted();
  if (layer.b64Json) {
    if (
      layer.b64Json.length > Math.ceil(MAX_LAYER_IMAGE_BYTES / 3) * 4 ||
      !/^[a-z0-9+/]+={0,2}$/i.test(layer.b64Json) ||
      layer.b64Json.length % 4 === 1
    )
      throw new Error("图层的 Base64 数据无效。");
    const buffer = Buffer.from(layer.b64Json, "base64");
    if (buffer.length > MAX_LAYER_IMAGE_BYTES)
      throw new Error("图层文件超过大小限制。");
    return buffer;
  }
  return downloadLayerImage(layer.url ?? "", signal, proxy);
}

type Rectangle = { left: number; top: number; width: number; height: number };

function alphaBounds(
  alpha: Buffer,
  width: number,
  height: number,
): Rectangle | undefined {
  let left = width;
  let top = height;
  let right = -1;
  let bottom = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if ((alpha[y * width + x] ?? 0) <= 8) continue;
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x);
      bottom = Math.max(bottom, y);
    }
  }
  if (right >= left)
    return { left, top, width: right - left + 1, height: bottom - top + 1 };
}

function boundsInCanvas(
  layer: RawDecomposedLayer,
  width: number,
  height: number,
) {
  const normalized = layer.boundingBox?.normalized;
  const bounds = normalized ?? layer.boundingBox?.absolute;
  if (!bounds) return;
  const [x1, y1, x2, y2] = bounds;
  const clamp = (value: number, dimension: number) =>
    Math.max(0, Math.min(dimension, normalized ? value * dimension : value));
  const left = clamp(x1, width);
  const top = clamp(y1, height);
  const w = clamp(x2, width) - left;
  const h = clamp(y2, height) - top;
  if (w > 0 && h > 0) return { left, top, width: w, height: h };
}

export async function normalizeDecomposedLayer(
  buffer: Buffer,
  layer: RawDecomposedLayer,
  canvasWidth: number,
  canvasHeight: number,
) {
  const start = Date.now();
  if (!(await detectImageMimeType(buffer)))
    throw new Error("模型返回了非图片图层。");
  const input = sharp(buffer, {
    limitInputPixels: LAYER_IMAGE_PIXEL_LIMIT,
  })
    .rotate()
    .ensureAlpha();
  const {
    autoOrient: { width, height },
  } = await input.metadata();
  const alpha = await input.clone().extractChannel("alpha").raw().toBuffer();
  const crop = alphaBounds(alpha, width, height);
  if (!crop) return;
  const box = boundsInCanvas(layer, canvasWidth, canvasHeight);
  const fitsBoxRatio =
    box && Math.abs(width / height - box.width / box.height) <= 0.02;
  const fillsImage =
    crop.left <= width * 0.02 &&
    crop.top <= height * 0.02 &&
    crop.left + crop.width >= width * 0.98 &&
    crop.top + crop.height >= height * 0.98;
  const cropped =
    box &&
    ((fillsImage &&
      Math.abs(width - box.width) <= 4 &&
      Math.abs(height - box.height) <= 4) ||
      (fitsBoxRatio &&
        (Math.abs(width / height - canvasWidth / canvasHeight) > 0.02 ||
          (fillsImage && (width !== canvasWidth || height !== canvasHeight)))));
  structuredLogger.info("layer_decomposition_normalize", {
    mode: box ? "bounding_box" : "alpha-trim",
    cropped: Boolean(cropped),
    elapsedMs: Date.now() - start,
  });
  if (box && cropped)
    return { buffer: await input.png().toBuffer(), box, width, height };
  const region = { ...crop };
  if (box) {
    region.left = Math.max(
      0,
      Math.min(width - 1, Math.floor((box.left * width) / canvasWidth)),
    );
    region.top = Math.max(
      0,
      Math.min(height - 1, Math.floor((box.top * height) / canvasHeight)),
    );
    region.width = Math.max(
      1,
      Math.min(
        width - region.left,
        Math.ceil(((box.left + box.width) * width) / canvasWidth) - region.left,
      ),
    );
    region.height = Math.max(
      1,
      Math.min(
        height - region.top,
        Math.ceil(((box.top + box.height) * height) / canvasHeight) -
          region.top,
      ),
    );
  }
  return {
    buffer: await input.extract(region).png().toBuffer(),
    box: box ?? {
      left: (crop.left * canvasWidth) / width,
      top: (crop.top * canvasHeight) / height,
      width: (crop.width * canvasWidth) / width,
      height: (crop.height * canvasHeight) / height,
    },
    width: region.width,
    height: region.height,
  };
}

async function readLayerDecompositionSource(
  assets: LayerFrameAssetIO,
  sourceId: string,
) {
  const source = sharp(await assets.read(sourceId), {
    limitInputPixels: LAYER_IMAGE_PIXEL_LIMIT,
  }).rotate();
  const {
    hasAlpha,
    autoOrient: { width: canvasWidth, height: canvasHeight },
  } = await source.metadata();
  if (Math.max(canvasWidth, canvasHeight) > MAX_LAYER_FRAME_EDGE)
    throw new JobServiceError(
      "job_create_failed",
      "源图尺寸超过拆图层上限。",
      400,
    );
  return { source, hasAlpha, canvasWidth, canvasHeight };
}

export async function readLayerDecompositionCanvasMetadata(
  assets: LayerFrameAssetIO,
  sourceId: string,
) {
  const { canvasWidth, canvasHeight } = await readLayerDecompositionSource(
    assets,
    sourceId,
  );
  return { canvasWidth, canvasHeight };
}

export async function prepareLayerDecompositionInput(
  assets: LayerFrameAssetIO,
  sourceId: string,
  options?: { targetResolution?: string | undefined },
) {
  const { source, hasAlpha, canvasWidth, canvasHeight } =
    await readLayerDecompositionSource(assets, sourceId);
  const hasTransparency =
    hasAlpha &&
    (await source.clone().extractChannel("alpha").raw().toBuffer()).some(
      (alpha) => alpha < 255,
    );
  const maxEdge =
    options?.targetResolution?.toLowerCase() === "4k"
      ? MAX_LAYER_FRAME_EDGE
      : 2048;
  const resized = source.resize(maxEdge, maxEdge, {
    fit: "inside",
    withoutEnlargement: true,
  });
  const inputMime = hasTransparency ? "image/png" : "image/jpeg";
  const { data, info } = await (hasTransparency
    ? resized.png({ compressionLevel: 9 })
    : resized.jpeg({ quality: 90 })
  ).toBuffer({ resolveWithObject: true });
  structuredLogger.info("layer_decomposition_input", {
    sourceId,
    inputMime,
    inputBytes: data.length,
    modelInputWidth: info.width,
    modelInputHeight: info.height,
  });
  return {
    dataUrl: `data:${inputMime};base64,${data.toString("base64")}`,
    canvasWidth,
    canvasHeight,
    modelInputWidth: info.width,
    modelInputHeight: info.height,
  };
}

export async function finalizeLayerDecompositionJob(
  assets: LayerFrameAssetIO,
  sourceId: string,
  {
    canvasWidth,
    canvasHeight,
    modelInputWidth = canvasWidth,
    modelInputHeight = canvasHeight,
    aspectRatio,
  }: {
    canvasWidth: number;
    canvasHeight: number;
    modelInputWidth?: number;
    modelInputHeight?: number;
    aspectRatio?: string | undefined;
  },
  raw: RawDecomposedLayer[],
  signal?: AbortSignal,
  proxy?: ProviderProxyConfig | undefined,
) {
  const start = Date.now();
  const layers: LayerFrameItem[] = [];
  const firstLayer = raw[0];
  let firstBuffer: Buffer | undefined;
  if (firstLayer && raw.every((layer) => !layer.boundingBox)) {
    firstBuffer = await readLayer(firstLayer, signal, proxy);
    if (!(await detectImageMimeType(firstBuffer)))
      throw new Error("模型返回了非图片图层。");
    const {
      autoOrient: { width, height },
    } = await sharp(firstBuffer, {
      limitInputPixels: LAYER_IMAGE_PIXEL_LIMIT,
    }).metadata();
    const differs =
      Math.abs(width / canvasWidth - 1) > 0.02 ||
      Math.abs(height / canvasHeight - 1) > 0.02 ||
      Math.abs(width / height / (canvasWidth / canvasHeight) - 1) > 0.02;
    if ((aspectRatio && aspectRatio !== "auto") || differs) {
      // Unboxed layers share the provider's canvas, including its aspect ratio.
      const scale = Math.min(
        1,
        MAX_LAYER_FRAME_EDGE / Math.max(width, height),
        Math.sqrt(LAYER_IMAGE_PIXEL_LIMIT / (width * height)),
      );
      canvasWidth = Math.max(1, Math.round(width * scale));
      canvasHeight = Math.max(1, Math.round(height * scale));
    }
  }
  for (let offset = 0; offset < raw.length; offset += 4) {
    const batch = await Promise.all(
      raw.slice(offset, offset + 4).map(async (layer, index) => {
        const absolute = layer.boundingBox?.absolute;
        const mappedLayer: RawDecomposedLayer =
          absolute && !layer.boundingBox?.normalized
            ? {
                ...layer,
                boundingBox: {
                  normalized: [
                    absolute[0] / modelInputWidth,
                    absolute[1] / modelInputHeight,
                    absolute[2] / modelInputWidth,
                    absolute[3] / modelInputHeight,
                  ],
                },
              }
            : layer;
        const normalized = await normalizeDecomposedLayer(
          (offset === 0 && index === 0 ? firstBuffer : undefined) ??
            (await readLayer(layer, signal, proxy)),
          mappedLayer,
          canvasWidth,
          canvasHeight,
        );
        return normalized && { layer, normalized };
      }),
    );
    for (const item of batch) {
      signal?.throwIfAborted();
      if (!item) {
        structuredLogger.info("layer_decomposition_empty_layer", { sourceId });
        continue;
      }
      const { layer, normalized } = item;
      layers.push({
        id: randomUUID(),
        assetId: await assets.write(normalized.buffer),
        name:
          layer.name?.trim().slice(0, 64) ||
          (layers.length ? `图层 ${layers.length}` : "背景层"),
        ...(layer.description
          ? { description: layer.description.slice(0, 500) }
          : {}),
        x: normalized.box.left,
        y: normalized.box.top,
        width: normalized.box.width,
        height: normalized.box.height,
        naturalWidth: normalized.width,
        naturalHeight: normalized.height,
        zIndex: layers.length,
        visible: true,
        locked: false,
      });
    }
  }
  const frame = { canvasWidth, canvasHeight, layers };
  structuredLogger.info("layer_decomposition_normalized", {
    sourceId,
    layerCount: layers.length,
    skippedCount: raw.length - layers.length,
    elapsedMs: Date.now() - start,
  });
  if (!layers.length) throw new Error("模型未返回可见图层。");
  const composite = await compositeLayerFrame(assets, frame);
  return {
    ...frame,
    composite_asset_id: composite.assetId,
    composite_signature: composite.signature,
  };
}

export async function executeLayerDecompositionJob(
  assets: LayerFrameAssetIO,
  sourceId: string,
  decompose: (image: string) => Promise<RawDecomposedLayer[]>,
  signal?: AbortSignal,
  options?: {
    targetResolution?: string | undefined;
    aspectRatio?: string | undefined;
    proxy?: ProviderProxyConfig | undefined;
  },
) {
  const input = await prepareLayerDecompositionInput(assets, sourceId, options);
  const layers = await decompose(input.dataUrl);
  return finalizeLayerDecompositionJob(
    assets,
    sourceId,
    { ...input, aspectRatio: options?.aspectRatio },
    layers,
    signal,
    options?.proxy,
  );
}
