// Adapted from zhengxinlan1995-code/Atelier-Canvas (fill.ts, MIT).
import {
  PHOTOCRAFT_FILL_MAX_PIXELS,
  type PhotoCraftRect,
  type RegionEditStrategy,
} from "@zora/shared";
import sharp from "sharp";

const limits = { limitInputPixels: PHOTOCRAFT_FILL_MAX_PIXELS };

export function computeFillSquareGeometry(width: number, height: number) {
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 1 ||
    height < 1 ||
    width * height > PHOTOCRAFT_FILL_MAX_PIXELS
  )
    throw new Error("PhotoCraft 填充裁切尺寸无效或超过 32 MP。");
  const side = Math.max(width, height);
  const size = Math.min(2048, Math.max(512, Math.ceil(side / 16) * 16));
  const scaledWidth = Math.max(1, Math.round((width * size) / side));
  const scaledHeight = Math.max(1, Math.round((height * size) / side));
  return {
    size,
    scaledWidth,
    scaledHeight,
    left: Math.floor((size - scaledWidth) / 2),
    top: Math.floor((size - scaledHeight) / 2),
  };
}

export async function validatePhotoCraftFillPng(
  input: Buffer,
  crop: PhotoCraftRect,
) {
  const { format, width, height, pages, depth } = await sharp(
    input,
    limits,
  ).metadata();
  if (
    format !== "png" ||
    (pages ?? 1) !== 1 ||
    width !== crop.width ||
    height !== crop.height
  )
    throw new Error("PhotoCraft 填充图像或蒙版的 PNG 尺寸与裁切区域不一致。");
  if (depth !== "uchar")
    throw new Error("PhotoCraft 填充图像与蒙版须为 8-bit PNG。");
}

export async function preparePhotoCraftFillInputs(
  image: Buffer,
  mask: Buffer,
  crop: PhotoCraftRect,
  strategy: RegionEditStrategy,
  maskMode: "transparent" | "white-mask" = "transparent",
) {
  await Promise.all([
    validatePhotoCraftFillPng(image, crop),
    validatePhotoCraftFillPng(mask, crop),
  ]);
  const { size, scaledWidth, scaledHeight, left, top } =
    computeFillSquareGeometry(crop.width, crop.height);
  const background = "#eeeeee";
  const [source, coverage] = await Promise.all([
    sharp(image, limits)
      .toColourspace("srgb")
      .flatten({ background })
      .resize(scaledWidth, scaledHeight, { fit: "fill", kernel: "lanczos3" })
      .extend({
        left,
        top,
        right: size - scaledWidth - left,
        bottom: size - scaledHeight - top,
        background,
      })
      .png()
      .toBuffer(),
    sharp(mask, limits)
      .toColourspace("srgb")
      .ensureAlpha()
      .resize(scaledWidth, scaledHeight, { fit: "fill", kernel: "lanczos3" })
      .raw()
      .toBuffer(),
  ]);
  const pixels = Buffer.alloc(size * size * 4);
  const transparentMask = strategy === "mask" && maskMode === "transparent";
  if (strategy === "mask") {
    for (let alpha = 3; alpha < pixels.length; alpha += 4) pixels[alpha] = 255;
  }
  for (let y = 0; y < scaledHeight; y++) {
    for (let x = 0; x < scaledWidth; x++) {
      const from = (y * scaledWidth + x) * 4;
      const to = ((y + top) * size + x + left) * 4;
      const v = Math.round(
        ((coverage[from] ?? 0) * (coverage[from + 3] ?? 0)) / 255,
      );
      pixels[to] = strategy === "mask" ? v : 192;
      pixels[to + 1] = strategy === "mask" ? v : 65;
      pixels[to + 2] = strategy === "mask" ? v : 245;
      pixels[to + 3] =
        strategy === "mask"
          ? transparentMask
            ? 255 - v
            : 255
          : Math.round(v * 0.42);
    }
  }
  const overlay = await sharp(pixels, {
    raw: { width: size, height: size, channels: 4 },
  })
    .png()
    .toBuffer();
  if (strategy === "mask") return { source, editMask: overlay };
  return {
    source,
    guide: await sharp(source, limits)
      .composite([{ input: overlay }])
      .png()
      .toBuffer(),
  };
}

export async function restorePhotoCraftFillOutput(
  input: Buffer,
  crop: PhotoCraftRect,
) {
  const { size, scaledWidth, scaledHeight, left, top } =
    computeFillSquareGeometry(crop.width, crop.height);
  const image = sharp(input, limits);
  const { width, height, pages } = await image.metadata();
  if (
    !width ||
    !height ||
    (pages ?? 1) !== 1 ||
    Math.abs(width / height - 1) > 0.03
  )
    throw new Error("模型返回的画幅与填充请求不一致，无法写入文档。");
  const x = Math.min(width - 1, Math.round((left * width) / size));
  const y = Math.min(height - 1, Math.round((top * height) / size));
  return image
    .extract({
      left: x,
      top: y,
      width: Math.max(1, Math.round(((left + scaledWidth) * width) / size) - x),
      height: Math.max(
        1,
        Math.round(((top + scaledHeight) * height) / size) - y,
      ),
    })
    .resize(crop.width, crop.height, { kernel: "lanczos3", fit: "fill" })
    .toColourspace("srgb")
    .png()
    .toBuffer();
}

export function buildPhotoCraftFillPrompt(
  prompt: string,
  strategy: RegionEditStrategy,
  references: number,
) {
  const selection =
    strategy === "mask"
      ? "使用蒙版定位唯一可修改的区域。"
      : "第二张图是同一图片的选区定位参考，紫色半透明部分是唯一可修改区域。不要把紫色或标记画入结果。";
  const referenceInstruction = references
    ? `第${strategy === "mask" ? "二" : "三"}张起是用户参考图，仅参考其主体、材质或风格来编辑选区。`
    : "";
  return [
    `在第一张原图中执行局部生成式填充。${selection}${referenceInstruction}`,
    prompt.trim() ||
      "移除选区内原有内容，根据周围像素自然补全背景、纹理、线条和光影，不添加新物体。",
    "只修改选区内的内容。输出与第一张图片完全相同的正方形画幅和构图，不裁切、不移动、不缩放。",
  ].join("\n");
}
