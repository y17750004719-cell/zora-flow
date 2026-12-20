import {
  type ImageExpandPadding,
  MAX_IMAGE_EXPAND_PADDING,
} from "@zora/shared";

export const expandPresets = [
  { group: "general", id: "original", label: "原始比例", ratio: 0 },
  { group: "general", id: "1:1", label: "1:1", ratio: 1 },
  { group: "general", id: "3:4", label: "3:4", ratio: 3 / 4 },
  { group: "general", id: "2:3", label: "2:3", ratio: 2 / 3 },
  { group: "general", id: "9:16", label: "9:16", ratio: 9 / 16 },
  { group: "general", id: "4:3", label: "4:3", ratio: 4 / 3 },
  { group: "general", id: "3:2", label: "3:2", ratio: 3 / 2 },
  { group: "general", id: "16:9", label: "16:9", ratio: 16 / 9 },
  { group: "general", id: "4:5", label: "4:5", ratio: 4 / 5 },
  { group: "general", id: "5:4", label: "5:4", ratio: 5 / 4 },
  {
    group: "social",
    id: "social-post",
    label: "4:5",
    ratio: 4 / 5,
    detail: "帖子",
  },
  {
    group: "social",
    id: "social-story",
    label: "9:16",
    ratio: 9 / 16,
    detail: "快拍",
  },
  {
    group: "social",
    id: "social-cover",
    label: "820:312",
    ratio: 820 / 312,
    detail: "封面照片",
  },
  {
    group: "social",
    id: "social-avatar",
    label: "1:1",
    ratio: 1,
    detail: "头像",
  },
  {
    group: "social",
    id: "social-thumbnail",
    label: "16:9",
    ratio: 16 / 9,
    detail: "封面图",
  },
] as const;
export type ExpandPresetId = (typeof expandPresets)[number]["id"];
export type ExpandSide = keyof ImageExpandPadding;
export const emptyExpandPads: ImageExpandPadding = {
  left: 0,
  top: 0,
  right: 0,
  bottom: 0,
};
export type ExpandFrame = {
  left: number;
  top: number;
  width: number;
  height: number;
};

export function computeExpandPads(
  width: number,
  height: number,
  ratio: number,
): ImageExpandPadding {
  if (width <= 0 || height <= 0 || ratio <= 0) return emptyExpandPads;
  const x = Math.round((Math.max(width, height * ratio) - width) / 2);
  const y = Math.round((Math.max(height, width / ratio) - height) / 2);
  return { left: x, right: x, top: y, bottom: y };
}

export function computeContainedImageRect(
  frame: ExpandFrame,
  width: number,
  height: number,
) {
  const scale = Math.min(frame.width / width, frame.height / height);
  const w = width * scale;
  const h = height * scale;
  return {
    left: frame.left + (frame.width - w) / 2,
    top: frame.top + (frame.height - h) / 2,
    width: w,
    height: h,
    scale,
  };
}

export function expandedImageRect(
  image: ExpandFrame,
  pads: ImageExpandPadding,
  scale: number,
): ExpandFrame {
  return {
    left: image.left - pads.left * scale,
    top: image.top - pads.top * scale,
    width: image.width + (pads.left + pads.right) * scale,
    height: image.height + (pads.top + pads.bottom) * scale,
  };
}

export function expandOutputSize(
  width: number,
  height: number,
  pads: ImageExpandPadding,
) {
  const outW = width + pads.left + pads.right;
  const outH = height + pads.top + pads.bottom;
  return {
    outW,
    outH,
    hasPadding: outW > width || outH > height,
    tooBig:
      Object.values(pads).some((pad) => pad > MAX_IMAGE_EXPAND_PADDING) ||
      Math.max(outW / outH, outH / outW) > 10,
  };
}
