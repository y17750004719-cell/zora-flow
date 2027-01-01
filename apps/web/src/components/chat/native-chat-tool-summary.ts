// Adapted from stablyai/orca (native-chat module @ 6c9fe0e2), MIT License, Copyright (c) 2026 Lovecast Inc.
// Also adapted from stablyai/orca at 4182feee1eec6adb631e6157673b8d93bd1b4c80.
import type { ToolBlock } from "@zora/shared";
import {
  formatToolSourceBrand,
  getToolConfig,
  isToolFailure,
  resolveWebToolAction,
} from "./utils";

export function getToolCategory(block: ToolBlock) {
  switch (block.toolName) {
    case "design_render":
    case "design_create_shape":
    case "design_import_svg":
    case "design_set_text":
    case "design_set_font":
    case "design_set_fill":
    case "design_set_image_fill":
    case "design_set_stroke":
    case "design_set_radius":
    case "design_set_effects":
    case "design_set_layout":
    case "design_update_node":
    case "design_batch_update":
    case "design_clone_nodes":
    case "design_reparent_node":
    case "design_delete_nodes":
    case "design_boolean":
      return "design_edit";
    case "view_images":
    case "list_images":
      return "view_image";
    case "image_search":
    case "link_preview":
      return "search_ref";
    case "project_search":
    case "grep":
    case "Grep":
    case "grep_search":
    case "glob":
    case "Glob":
    case "ls":
      return "search_project";
    case "read_file":
    case "Read":
    case "edit_file":
    case "Edit":
    case "write_file":
    case "Write":
      return "file_io";
    case "bash":
    case "Bash":
    case "execute":
    case "run_command":
      return "command";
    case "generate_image":
    case "generate_video":
      return block.toolName;
    default:
      return resolveWebToolAction(block.toolName, block.input, block.output)
        ? "web"
        : `tool:${block.toolName}`;
  }
}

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
  const category =
    first &&
    steps.every((step) => getToolCategory(step) === getToolCategory(first))
      ? getToolCategory(first)
      : undefined;
  const categoryLabel =
    category === "design_edit" && steps.length > 1
      ? "编辑设计稿"
      : category === "view_image"
        ? "查看参考图"
        : category === "search_ref"
          ? "搜索参考图"
          : category === "search_project"
            ? "搜索项目"
            : category === "file_io" && names.length > 1
              ? "读写文件"
              : undefined;
  return {
    label:
      category === "command"
        ? `${running ? "正在执行" : failures ? "执行" : "已执行"} ${steps.length} 条命令`
        : categoryLabel || names.length === 1
          ? `${categoryLabel ?? names[0]} × ${steps.length}`
          : `${steps.length} 项操作`,
    detail: `${oneWeb?.target ?? (steps.length > 1 && steps.some((step) => resolveWebToolAction(step.toolName, step.input, step.output)) ? counts.join("、") : names.join("、"))} · ${status}`,
    failures,
    source: sources.length === 1 ? sources[0] : undefined,
  };
}
