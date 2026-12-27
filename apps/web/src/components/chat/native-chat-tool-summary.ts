// Adapted from stablyai/orca (native-chat module @ 6c9fe0e2), MIT License, Copyright (c) 2026 Lovecast Inc.
import type { ToolBlock } from "@zora/shared";
import { isToolFailure } from "./utils";

const labels: Record<string, string> = {
  read_memory_topic: "读取记忆主题",
  generate_image: "生成图片",
  generate_video: "生成视频",
  image_search: "搜索参考图",
  link_preview: "预览链接",
  view_images: "查看图片",
  inspect_canvas: "检查画布",
  web_search: "搜索网页",
  web_fetch: "读取网页",
};

export function summarizeToolRun(steps: ToolBlock[]) {
  const failures = steps.filter(
    (step) =>
      step.status === "completed" &&
      step.output?.jobPending !== true &&
      isToolFailure(step),
  ).length;
  const names = [
    ...new Set(steps.map(({ toolName }) => labels[toolName] ?? toolName)),
  ];
  return {
    label:
      names.length === 0
        ? "思考过程"
        : names.length === 1
          ? names[0]
          : `${steps.length} 项操作`,
    detail: `${names.join("、")} · ${steps.some((step) => step.status === "running") ? "运行中" : "已完成"}`,
    failures,
  };
}
