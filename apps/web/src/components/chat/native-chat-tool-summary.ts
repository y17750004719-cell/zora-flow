// Adapted from stablyai/orca (native-chat module @ 6c9fe0e2), MIT License, Copyright (c) 2026 Lovecast Inc.
import type { ToolBlock } from "@zora/shared";
import { getToolConfig, isToolFailure } from "./utils";

export function summarizeToolRun(steps: ToolBlock[]) {
  const failures = steps.filter(
    (step) =>
      step.status === "completed" &&
      step.output?.jobPending !== true &&
      isToolFailure(step),
  ).length;
  const names = [
    ...new Set(steps.map(({ toolName }) => getToolConfig(toolName).label)),
  ];
  const nativeImage =
    steps.length === 1 &&
    steps[0]?.toolName === "generate_image" &&
    (steps[0].input?.model === "codex/native-image" ||
      steps[0].input?.model === "antigravity/native-image" ||
      steps[0].input?.title === "Codex 原生生图" ||
      steps[0].input?.title === "Antigravity 原生生图");
  const running = steps.some((step) => step.status === "running");
  return {
    label: nativeImage
      ? running
        ? "正在生成图片"
        : "生成图片"
      : names.length === 0
        ? "思考过程"
        : names.length === 1
          ? names[0]
          : `${steps.length} 项操作`,
    detail: nativeImage
      ? `${steps[0]?.input?.model === "antigravity/native-image" ? "Antigravity 原生生图" : steps[0]?.input?.model === "codex/native-image" ? "Codex 原生生图" : steps[0]?.input?.title} · ${running ? "运行中" : "已完成"}`
      : `${names.join("、")} · ${running ? "运行中" : "已完成"}`,
    failures,
  };
}
