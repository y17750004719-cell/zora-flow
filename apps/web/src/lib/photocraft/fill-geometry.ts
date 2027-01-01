// Adapted from zhengxinlan1995-code/Atelier-Canvas (fill.ts, MIT).
import type { PhotoCraftRect, PhotoCraftSelection } from "@zora/shared";

export type PhotoCraftFillPreview = { url: string; crop: PhotoCraftRect };

export function fillBarPosition(
  selection: PhotoCraftSelection,
  width: number,
  height: number,
) {
  const { viewport: v, screen: s } = selection;
  const gap = 8;
  const maxX = Math.max(v.x + gap, v.x + v.width - width - gap);
  const maxY = Math.max(v.y + gap, v.y + v.height - height - gap);
  const below = s.y + s.height + gap;
  return {
    left: Math.min(maxX, Math.max(v.x + gap, s.x + (s.width - width) / 2)),
    top: Math.min(
      maxY,
      Math.max(
        v.y + gap,
        below + height + gap <= v.y + v.height ? below : s.y - height - gap,
      ),
    ),
  };
}

export function fillPreviewPosition(
  selection: PhotoCraftSelection,
  crop: PhotoCraftRect,
) {
  const [x0, y0, x1, y1] = selection.bounds;
  const { screen, viewport } = selection;
  const sx = screen.width / (x1 - x0);
  const sy = screen.height / (y1 - y0);
  return {
    left: screen.x + (crop.x - x0) * sx - viewport.x,
    top: screen.y + (crop.y - y0) * sy - viewport.y,
    width: crop.width * sx,
    height: crop.height * sy,
  };
}

export async function createFillBlurPreview(
  image: ArrayBuffer,
  mask: ArrayBuffer,
  crop: PhotoCraftRect,
): Promise<PhotoCraftFillPreview | null> {
  const scale = Math.min(1, 512 / Math.max(crop.width, crop.height));
  const width = Math.max(1, Math.round(crop.width * scale));
  const height = Math.max(1, Math.round(crop.height * scale));
  function canvas() {
    const element = document.createElement("canvas");
    element.width = width;
    element.height = height;
    return element;
  }
  const preview = canvas();
  const coverage = canvas();
  const ctx = preview.getContext("2d");
  const maskCtx = coverage.getContext("2d", { willReadFrequently: true });
  if (!ctx || !maskCtx) return null;

  let source: ImageBitmap | undefined;
  let selection: ImageBitmap | undefined;
  try {
    const resize = {
      resizeWidth: width,
      resizeHeight: height,
      resizeQuality: "high",
    } as const;
    source = await createImageBitmap(
      new Blob([image], { type: "image/png" }),
      resize,
    );
    selection = await createImageBitmap(
      new Blob([mask], { type: "image/png" }),
      resize,
    );
    ctx.filter = "blur(6px)";
    ctx.drawImage(source, 0, 0);
    ctx.filter = "none";
    ctx.fillStyle = "#ffffff18";
    ctx.fillRect(0, 0, width, height);
    maskCtx.drawImage(selection, 0, 0);
    const pixels = maskCtx.getImageData(0, 0, width, height);
    for (let i = 0; i < pixels.data.length; i += 4)
      pixels.data[i + 3] = Math.round(
        ((pixels.data[i] ?? 0) * (pixels.data[i + 3] ?? 0)) / 255,
      );
    maskCtx.putImageData(pixels, 0, 0);
    ctx.globalCompositeOperation = "destination-in";
    ctx.drawImage(coverage, 0, 0);
    return { url: preview.toDataURL("image/png"), crop };
  } catch (error) {
    console.warn("PhotoCraft 无法绘制填充预览", error);
    return null;
  } finally {
    source?.close();
    selection?.close();
  }
}
