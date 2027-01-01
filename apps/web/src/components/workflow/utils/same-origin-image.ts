import { localMediaUrl } from "@/lib/local-media-url";
import { authHeaders } from "@/lib/server-api/client";

const loadError = "无法读取原图，请确认素材存在后重试。";

export async function loadSameOriginImageObjectUrl(
  assetId: string,
  accessToken: string,
  signal: AbortSignal,
) {
  const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(20_000)]);
  try {
    const response = await fetch(localMediaUrl("", assetId), {
      headers: authHeaders(accessToken),
      cache: "no-store",
      signal: requestSignal,
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const blob = await response.blob();
    requestSignal.throwIfAborted();
    if (!blob.size) throw new Error("图片文件为空。");
    if (blob.type === "image/svg+xml")
      throw new Error("图片工具仅支持光栅图片。");
    const url = URL.createObjectURL(blob);
    return { url, blob, release: () => URL.revokeObjectURL(url) };
  } catch (cause) {
    signal.throwIfAborted();
    throw new Error(loadError, { cause });
  }
}

export async function loadSameOriginImageElement(
  assetId: string,
  accessToken: string,
  signal: AbortSignal,
) {
  const source = await loadSameOriginImageObjectUrl(
    assetId,
    accessToken,
    signal,
  );
  const image = new Image();
  const decodeSignal = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
  try {
    await new Promise<void>((resolve, reject) => {
      const aborted = () => reject(decodeSignal.reason);
      decodeSignal.addEventListener("abort", aborted, { once: true });
      image.src = source.url;
      if (decodeSignal.aborted) aborted();
      void image
        .decode()
        .then(resolve, reject)
        .finally(() => {
          decodeSignal.removeEventListener("abort", aborted);
        });
    });
    signal.throwIfAborted();
    return image;
  } catch (cause) {
    image.removeAttribute("src");
    signal.throwIfAborted();
    throw new Error("原图解码失败或超时。", { cause });
  } finally {
    source.release();
  }
}

export async function loadSameOriginImageBitmap(
  assetId: string,
  accessToken: string,
  signal: AbortSignal,
  maxEdge?: number,
  onDimensions?: (width: number, height: number) => void,
) {
  const image = await loadSameOriginImageElement(assetId, accessToken, signal);
  const scale = Math.min(
    1,
    (maxEdge ?? Number.POSITIVE_INFINITY) /
      Math.max(image.naturalWidth, image.naturalHeight),
  );
  try {
    const bitmap = await createImageBitmap(image, {
      resizeWidth: Math.max(1, Math.round(image.naturalWidth * scale)),
      resizeHeight: Math.max(1, Math.round(image.naturalHeight * scale)),
      resizeQuality: "high",
    });
    if (signal.aborted) {
      bitmap.close();
      signal.throwIfAborted();
    }
    onDimensions?.(image.naturalWidth, image.naturalHeight);
    return bitmap;
  } finally {
    image.removeAttribute("src");
  }
}

export function imageBlobToDataUrl(blob: Blob, signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    const aborted = () => reader.abort();
    reader.onloadend = () => {
      signal.removeEventListener("abort", aborted);
      if (signal.aborted) reject(signal.reason);
      else if (typeof reader.result === "string") resolve(reader.result);
      else reject(new Error("无法读取参考图片。", { cause: reader.error }));
    };
    signal.addEventListener("abort", aborted, { once: true });
    reader.readAsDataURL(blob);
  });
}
