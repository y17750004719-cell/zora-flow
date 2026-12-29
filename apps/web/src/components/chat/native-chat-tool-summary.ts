// Adapted from stablyai/orca (native-chat module @ 6c9fe0e2), MIT License, Copyright (c) 2026 Lovecast Inc.
// Also adapted from stablyai/orca at 4182feee1eec6adb631e6157673b8d93bd1b4c80.
import type { ToolBlock } from "@zora/shared";
import {
  formatToolSourceBrand,
  getToolConfig,
  isToolFailure,
  resolveWebToolAction,
} from "./utils";

export function summarizeToolRun(steps: ToolBlock[]) {
  const failures = steps.filter(
    (step) =>
      step.status === "completed" &&
      step.output?.jobPending !== true &&
      isToolFailure(step),
  ).length;
  const names = [
    ...new Set(
      steps.map(
        (step) =>
          resolveWebToolAction(step.toolName, step.input, step.output)?.label ??
          getToolConfig(step.toolName).label,
      ),
    ),
  ];
  const sources = [
    ...new Set(
      steps
        .map((step) =>
          formatToolSourceBrand(step.input?.source ?? step.output?.source),
        )
        .filter(Boolean),
    ),
  ];
  const counts = names.map(
    (name) =>
      `${name} ${steps.filter((step) => (resolveWebToolAction(step.toolName, step.input, step.output)?.label ?? getToolConfig(step.toolName).label) === name).length} 次`,
  );
  const first = steps[0];
  const oneWeb =
    steps.length === 1 && first
      ? resolveWebToolAction(first.toolName, first.input, first.output)
      : null;
  const nativeImage =
    steps.length === 1 &&
    steps[0]?.toolName === "generate_image" &&
    (steps[0].input?.model === "codex/native-image" ||
      steps[0].input?.model === "antigravity/native-image" ||
      steps[0].input?.title === "Codex 原生生图" ||
      steps[0].input?.title === "Antigravity 原生生图");
  const running = steps.some(
    (step) => step.status === "running" || step.output?.jobPending === true,
  );
  const status = steps.some((step) => step.output?.jobPending === true)
    ? "已提交 · 后台生成中"
    : running
      ? "运行中"
      : failures
        ? "失败"
        : "已完成";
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
      ? `${steps[0]?.input?.model === "antigravity/native-image" ? "Antigravity 原生生图" : steps[0]?.input?.model === "codex/native-image" ? "Codex 原生生图" : steps[0]?.input?.title} · ${status}`
      : `${oneWeb?.target ?? (steps.length > 1 && steps.some((step) => resolveWebToolAction(step.toolName, step.input, step.output)) ? counts.join("、") : names.join("、"))} · ${status}`,
    failures,
    source: sources.length === 1 ? sources[0] : undefined,
  };
}
