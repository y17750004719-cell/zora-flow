// Adapted from zhengxinlan1995-code/Atelier-Canvas@7119127ddabfbdb87dcce78c0bacb833fa6b9521 (MIT License, Copyright (c) 2026 桥豆麻衣酱工作室).
import { localMediaUrl } from "@/lib/local-media-url";
import { authHeaders } from "@/lib/server-api/client";
import { MAX_WORKFLOW_IMAGE_FILE_SIZE } from "../hooks/use-workflow-upload";

const MAX_VIDEO_BLOB_BYTES = 256 * 1024 * 1024;
const READ_ERROR = "无法读取视频文件，请确认素材存在后重试。";
const DECODE_ERROR = "视频解码失败或加载超时，当前浏览器可能不支持该视频编码。";

export type CapturedVideoFrame = {
  blob: Blob;
  width: number;
  height: number;
  timeSeconds: number;
};
type VideoSource = { url: string; release: () => void };

export async function loadSameOriginVideoSource(
  assetId: string,
  accessToken: string,
  signal: AbortSignal,
): Promise<VideoSource> {
  const url = localMediaUrl("", assetId);
  const direct = () => ({
    url: `${url}?frame-preview=${crypto.randomUUID()}`,
    release() {
      /* Direct sources do not own an object URL. */
    },
  });
  try {
    const response = await fetch(url, {
      headers: authHeaders(accessToken),
      cache: "no-store",
      signal,
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    if (Number(response.headers.get("Content-Length")) > MAX_VIDEO_BLOB_BYTES) {
      await response.body?.cancel();
      return direct();
    }
    if (!response.body) throw new Error("视频文件为空。");
    const reader = response.body.getReader();
    const chunks: Blob[] = [];
    let bytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > MAX_VIDEO_BLOB_BYTES) {
          await reader.cancel();
          return direct();
        }
        chunks.push(new Blob([new Uint8Array(value)]));
      }
    } finally {
      reader.releaseLock();
    }
    signal.throwIfAborted();
    if (!bytes) throw new Error("视频文件为空。");
    const objectUrl = URL.createObjectURL(
      new Blob(chunks, { type: response.headers.get("Content-Type") ?? "" }),
    );
    return { url: objectUrl, release: () => URL.revokeObjectURL(objectUrl) };
  } catch (cause) {
    signal.throwIfAborted();
    throw new Error(READ_ERROR, { cause });
  }
}

function validateVideo({
  duration,
  videoWidth,
  videoHeight,
}: HTMLVideoElement) {
  if (
    !Number.isFinite(duration) ||
    duration <= 0 ||
    videoWidth <= 0 ||
    videoHeight <= 0
  )
    throw new Error("视频时长或分辨率无效，无法提取视频帧。");
  if (videoWidth * videoHeight > 16_777_216)
    throw new Error("视频单帧分辨率超过上限，暂不支持本地抽帧。");
}

function waitForVideo(
  video: HTMLVideoElement,
  event: "loadeddata" | "seeked",
  signal: AbortSignal,
  timeout: number,
  timeoutMessage: string,
  start: () => void,
) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const finish = (error?: unknown) => {
      window.clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      video.removeEventListener(event, ready);
      video.removeEventListener("error", failed);
      if (error) reject(error);
      else resolve();
    };
    const ready = () => finish();
    const failed = () => finish(new Error(DECODE_ERROR));
    const abort = () => finish(signal.reason);
    const timer = window.setTimeout(
      () => finish(new Error(timeoutMessage)),
      timeout,
    );
    signal.addEventListener("abort", abort, { once: true });
    video.addEventListener(event, ready);
    video.addEventListener("error", failed);
    try {
      start();
    } catch (error) {
      finish(error);
    }
  });
}

export function disposeVideo(video: HTMLVideoElement) {
  video.pause();
  video.removeAttribute("src");
  video.load();
}

export async function openVideo(
  video: HTMLVideoElement,
  url: string,
  signal: AbortSignal,
) {
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  if (/^https?:/.test(url)) video.crossOrigin = "anonymous";
  await waitForVideo(video, "loadeddata", signal, 15_000, DECODE_ERROR, () => {
    video.src = url;
  });
  validateVideo(video);
}

export async function seekVideo(
  video: HTMLVideoElement,
  time: number,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const target = Math.max(
    0,
    Math.min(time, computeTailFrameTime(video.duration)),
  );
  if (
    Math.abs(video.currentTime - target) < 0.00001 &&
    video.readyState >= 2 &&
    !video.seeking
  )
    return;
  await waitForVideo(
    video,
    "seeked",
    signal,
    10_000,
    "视频定位超时，请稍后重试。",
    () => {
      // A slider seek may already be in flight.
      if (!video.seeking || video.currentTime !== target)
        video.currentTime = target;
    },
  );
  signal.throwIfAborted();
}

function canvasBlob(canvas: HTMLCanvasElement, type: string) {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) =>
        blob?.size
          ? resolve(blob)
          : reject(new Error("无法编码视频帧，请重试。")),
      type,
      0.92,
    );
  });
}

async function capture(
  video: HTMLVideoElement,
  timeSeconds: number,
  signal: AbortSignal,
  sample: boolean,
) {
  signal.throwIfAborted();
  validateVideo(video);
  if (video.readyState < 2 || video.seeking)
    throw new Error("视频帧尚未就绪，请重试。");
  const width = video.videoWidth;
  const height = video.videoHeight;
  const canvas = document.createElement("canvas");
  try {
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("浏览器无法创建抽帧画布。");
    context.drawImage(video, 0, 0, width, height);
    let black = sample;
    let transparent = sample;
    if (sample) {
      for (let i = 0; i < 16 && (black || transparent); i++) {
        const x = Math.floor((((i % 4) + 0.5) * width) / 4);
        const y = Math.floor(((Math.floor(i / 4) + 0.5) * height) / 4);
        const [r, g, b, a] = context.getImageData(x, y, 1, 1).data;
        if (r || g || b) black = false;
        if (a) transparent = false;
      }
    }
    let blob = await canvasBlob(canvas, "image/png");
    if (blob.size > MAX_WORKFLOW_IMAGE_FILE_SIZE)
      blob = await canvasBlob(canvas, "image/webp");
    if (blob.size > MAX_WORKFLOW_IMAGE_FILE_SIZE)
      throw new Error("提取的图片超过 10 MB，请选择其他帧。");
    signal.throwIfAborted();
    return { frame: { blob, width, height, timeSeconds }, black, transparent };
  } catch (error) {
    if (error instanceof DOMException && error.name === "SecurityError")
      throw new Error("无法读取视频像素，请确认本地素材允许跨域读取。", {
        cause: error,
      });
    throw error;
  } finally {
    canvas.width = canvas.height = 1;
  }
}

export async function captureVideoElementFrame(
  video: HTMLVideoElement,
  timeSeconds: number,
  signal: AbortSignal,
) {
  video.pause();
  await seekVideo(video, timeSeconds, signal);
  return (await capture(video, video.currentTime, signal, false)).frame;
}

export const computeTailFrameTime = (duration: number) =>
  Math.max(0, duration - 0.05);

export async function extractVideoFrameAt(
  url: string,
  modeOrTime: "first" | "last" | number,
  signal: AbortSignal,
) {
  const video = document.createElement("video");
  try {
    await openVideo(video, url, signal);
    if (typeof modeOrTime === "number")
      return await captureVideoElementFrame(video, modeOrTime, signal);
    if (modeOrTime === "first") {
      const first = await capture(video, 0, signal, true);
      return first.transparent && video.duration > 0.05
        ? await captureVideoElementFrame(video, 0.01, signal)
        : first.frame;
    }
    const offsets = video.duration > 0.3 ? [0.05, 0.15, 0.3] : [0.05];
    let latestDecodable: CapturedVideoFrame | undefined;
    let failure: unknown;
    for (const offset of offsets) {
      try {
        await seekVideo(video, Math.max(0, video.duration - offset), signal);
        const { frame, black } = await capture(
          video,
          video.currentTime,
          signal,
          true,
        );
        if (!black) return frame;
        latestDecodable ??= frame;
      } catch (error) {
        signal.throwIfAborted();
        failure = error;
      }
    }
    if (latestDecodable) return latestDecodable;
    throw new Error("无法解码视频尾帧，请尝试使用时间轴选帧。", {
      cause: failure,
    });
  } finally {
    disposeVideo(video);
    video.remove();
  }
}

export function formatFrameTimecode(seconds: number) {
  const ms = Math.round(Math.max(0, seconds) * 1000);
  return `${String(Math.floor(ms / 60000)).padStart(2, "0")}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}.${String(ms % 1000).padStart(3, "0")}`;
}
