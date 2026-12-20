import {
  computeLayerCompositionSignature,
  layerCompositeRequestSchema,
} from "@zora/shared";
import sharp from "sharp";
import { structuredLogger } from "../../utils/structured-logger.js";
import { JobServiceError } from "./job-service.js";

export const LAYER_IMAGE_PIXEL_LIMIT = 24_000_000;
export type LayerFrameAssetIO = {
  read: (assetId: string) => Promise<Buffer>;
  write: (image: Buffer) => Promise<string>;
};

export async function compositeLayerFrame(
  assets: LayerFrameAssetIO,
  input: unknown,
) {
  const {
    canvasWidth: width,
    canvasHeight: height,
    layers,
  } = layerCompositeRequestSchema.parse(input);
  const visible = layers
    .filter((layer) => layer.visible)
    .sort((a, b) => a.zIndex - b.zIndex);
  if (!visible.length)
    throw new JobServiceError(
      "no_visible_layers",
      "当前图层画板没有可见图层，请至少显示一个图层。",
      400,
    );

  const start = Date.now();
  const overlays: sharp.OverlayOptions[] = [];
  for (const layer of visible) {
    const source = await assets.read(layer.assetId);
    const targetWidth = Math.max(1, Math.round(layer.width));
    const targetHeight = Math.max(1, Math.round(layer.height));
    const x = Math.round(layer.x);
    const y = Math.round(layer.y);
    const left = Math.max(0, -x);
    const top = Math.max(0, -y);
    const cropWidth = Math.min(targetWidth, width - x) - left;
    const cropHeight = Math.min(targetHeight, height - y) - top;
    if (cropWidth <= 0 || cropHeight <= 0) continue;
    if (targetWidth * targetHeight > LAYER_IMAGE_PIXEL_LIMIT)
      throw new JobServiceError(
        "job_create_failed",
        "图层尺寸超过可合成范围。",
        400,
      );
    const resized = await sharp(source, {
      limitInputPixels: LAYER_IMAGE_PIXEL_LIMIT,
    })
      .rotate()
      .resize(targetWidth, targetHeight, { fit: "fill" })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const clipped = await sharp(resized.data, {
      raw: resized.info,
      limitInputPixels: LAYER_IMAGE_PIXEL_LIMIT,
    })
      .extract({ left, top, width: cropWidth, height: cropHeight })
      .png({ compressionLevel: 1 })
      .toBuffer();
    overlays.push({
      input: clipped,
      left: Math.max(0, x),
      top: Math.max(0, y),
      blend: "over",
    });
  }
  const composite = await sharp({
    create: { width, height, channels: 4, background: "#00000000" },
  })
    .composite(overlays)
    .png({ compressionLevel: 6 })
    .toBuffer();
  const assetId = await assets.write(composite);
  structuredLogger.info("layer_frame_composited", {
    layerCount: layers.length,
    visibleCount: visible.length,
    compositedCount: overlays.length,
    elapsedMs: Date.now() - start,
  });
  return {
    assetId,
    width,
    height,
    mimeType: "image/png" as const,
    signature: computeLayerCompositionSignature({
      canvasWidth: width,
      canvasHeight: height,
      layers,
    }),
  };
}
