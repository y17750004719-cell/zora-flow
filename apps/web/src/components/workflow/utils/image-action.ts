import type { ImageActionKind } from "@zora/addon-sdk";

export type ImageAction = ImageActionKind;
export const actionLabels = {
  cutout: "抠图",
  erase: "擦除",
  repaint: "重绘",
  expand: "扩图",
  upscale: "高清",
  decompose: "拆图层",
};
