// Adapted from zhengxinlan1995-code/Atelier-Canvas@7119127ddabfbdb87dcce78c0bacb833fa6b9521 (MIT License, Copyright (c) 2026 桥豆麻衣酱工作室).
import type { ImageMarker } from "@zora/shared";
import {
  imageBlobToDataUrl,
  loadSameOriginImageBitmap,
} from "./same-origin-image";

export const MAX_IMAGE_MARKERS = 20;

export function normalizeMarkerCoord(value: number) {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
}

export function buildMarkerEditPrompt(
  markers: readonly ImageMarker[],
  { mode }: { mode: "dual" | "single" },
) {
  const instructions = markers.flatMap(({ x, y, instruction }, index) => {
    const note = instruction.trim();
    return note
      ? [
          `#${index + 1} (x: ${(x * 100).toFixed(2)}%, y: ${(y * 100).toFixed(2)}%): ${note}`,
        ]
      : [];
  });
  if (!instructions.length)
    throw new Error("请至少为 1 个标记点填写修改指令。");
  return [
    mode === "dual"
      ? "Image 1 is the clean original. Edit image 1. Use image 2 only as a numbered location guide."
      : "Use the numbered markers on the input image to locate each edit. Completely erase all numbered circles and outlines and restore the image underneath.",
    "Apply the following edits only at the indicated positions. Coordinates are percentages from the top-left corner. Preserve all other areas. Output the edited image with no annotations, borders, circles, or marker numbers.",
    ...instructions,
  ].join("\n");
}

async function encodeCanvas(
  canvas: HTMLCanvasElement,
  type: string,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (value) =>
        value ? resolve(value) : reject(new Error("标注参考图无法编码。")),
      type,
      0.88,
    );
  });
  return imageBlobToDataUrl(blob, signal);
}

export async function renderAnnotatedMarkerImage({
  assetId,
  accessToken,
  markers,
  signal,
  budget,
}: {
  assetId: string;
  accessToken: string;
  markers: readonly ImageMarker[];
  signal: AbortSignal;
  budget: number;
}) {
  const bitmap = await loadSameOriginImageBitmap(
    assetId,
    accessToken,
    signal,
    2048,
  );
  const canvas = document.createElement("canvas");
  try {
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("浏览器无法绘制标注参考图。");
    const draw = (scale: number, opaque: boolean) => {
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      if (opaque) {
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const radius = Math.max(
        10,
        Math.round(Math.min(canvas.width, canvas.height) * 0.029),
      );
      ctx.lineWidth = Math.max(2, radius / 6);
      ctx.strokeStyle = "#ffffff";
      ctx.font = `bold ${Math.round(radius * 1.08)}px sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      markers.forEach(({ x, y }, index) => {
        const bound = (value: number, extent: number) =>
          Math.min(
            Math.max(radius + ctx.lineWidth, value * extent),
            Math.max(extent / 2, extent - radius - ctx.lineWidth),
          );
        const cx = bound(x, canvas.width);
        const cy = bound(y, canvas.height);
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.fillStyle = "#111111";
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = "#ffffff";
        ctx.fillText(String(index + 1), cx, cy + 1);
      });
    };
    draw(1, false);
    const png = await encodeCanvas(canvas, "image/png", signal);
    if (png.length <= budget) return png;
    draw(0.75, true);
    const jpeg = await encodeCanvas(canvas, "image/jpeg", signal);
    if (jpeg.length <= budget) return jpeg;
    throw new Error("参考图片编码后不能超过 24 MB。");
  } finally {
    bitmap.close();
    canvas.width = canvas.height = 1;
  }
}
