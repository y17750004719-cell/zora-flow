import { type VideoResolution, parseImageRatio } from "@zora/shared";
import type { VideoModelInfo } from "./server-api";

export function getImageDisplayDimensions(
  aspectRatio: string,
  displayMaxSize = 400,
): { width: number; height: number } {
  let ratio = 1;
  try {
    ratio = parseImageRatio(aspectRatio);
  } catch {
    /* Invalid stored ratios fall back to a square. */
  }
  const dims = { w: ratio, h: 1 };
  const scale = Math.min(displayMaxSize / dims.w, displayMaxSize / dims.h);
  return {
    width: Math.round(dims.w * scale),
    height: Math.round(dims.h * scale),
  };
}

const RATIO_DIMENSIONS: Record<string, { w: number; h: number }> = {
  "16:9": { w: 1024, h: 576 },
  "9:16": { w: 576, h: 1024 },
};
const DEFAULT_RATIO_DIMENSIONS = { w: 1024, h: 576 };

export function getVideoDisplayDimensions(
  aspectRatio: string,
  displayMaxSize = 400,
): { width: number; height: number } {
  const dims = RATIO_DIMENSIONS[aspectRatio] ?? DEFAULT_RATIO_DIMENSIONS;
  const scale = Math.min(displayMaxSize / dims.w, displayMaxSize / dims.h);
  return {
    width: Math.round(dims.w * scale),
    height: Math.round(dims.h * scale),
  };
}

const VIDEO_RESOLUTIONS = ["720p", "1080p", "4k"] as const;

export function supportedResolutions(
  model?: VideoModelInfo,
): readonly VideoResolution[] {
  if (model?.limits?.allowedResolutions)
    return model.limits.allowedResolutions.filter(
      (resolution): resolution is VideoResolution =>
        ["360p", "480p", "720p", "1080p", "4k"].includes(resolution),
    );
  const max = model?.limits?.maxResolution;
  if (max === "2160p") return VIDEO_RESOLUTIONS;
  if (max === "1080p") return VIDEO_RESOLUTIONS.slice(0, 2);
  return VIDEO_RESOLUTIONS.slice(0, 1);
}
