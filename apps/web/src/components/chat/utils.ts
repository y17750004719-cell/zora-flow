/**
 * Shared utility functions for chat components.
 *
 * Extracted to avoid duplication across chat sub-components
 * and to allow tree-shaking of unused helpers.
 */

import type { ToolBlock } from "@zora/shared";

/** Regex patterns for detecting image URLs in markdown content */
const IMAGE_URL_RE = /\.(png|jpe?g|webp|gif|svg)(\?.*)?$/i;
const SUPABASE_STORAGE_RE = /supabase\.\w+\/storage\/v1\//i;

/**
 * Check if a URL points to an image resource.
 * Matches common image extensions and Supabase storage URLs.
 */
export function isImageUrl(url: string): boolean {
  return IMAGE_URL_RE.test(url) || SUPABASE_STORAGE_RE.test(url);
}

/** Tool display configuration */
export type ToolDisplayConfig = {
  label: string;
  icon: string;
};

const TOOL_CONFIG: Record<string, ToolDisplayConfig> = {
  remember_fact: { label: "记住偏好", icon: "tool" },
  forget_fact: { label: "遗忘记忆", icon: "tool" },
  read_memory_topic: { label: "读取记忆主题", icon: "tool" },
  update_soul: { label: "更新灵魂", icon: "tool" },
  ask_user: { label: "确认方案", icon: "tool" },
  image_search: { label: "搜索参考图", icon: "search" },
  list_image_models: { label: "查看模型目录", icon: "search" },
  list_skills: { label: "查看技能列表", icon: "search" },
  read_skill: { label: "读取技能", icon: "search" },
  link_preview: { label: "链接预览", icon: "globe" },
  list_images: { label: "查找图片", icon: "search" },
  view_images: { label: "查看图片", icon: "eye" },
  inspect_canvas: { label: "分析画布", icon: "eye" },
  ls: { label: "列出目录", icon: "search" },
  glob: { label: "查找文件", icon: "search" },
  grep: { label: "搜索文件", icon: "search" },
  think: { label: "\u601d\u8003\u4e2d", icon: "tool" },
  generate_image: {
    label: "\u751f\u6210\u56fe\u7247",
    icon: "image",
  },
  generate_video: {
    label: "\u751f\u6210\u89c6\u9891",
    icon: "video",
  },
  get_brand_kit: {
    label: "\u54c1\u724c\u5de5\u5177\u5305",
    icon: "palette",
  },
  project_search: {
    label: "\u641c\u7d22\u9879\u76ee",
    icon: "search",
  },
  web_search: { label: "\u7f51\u9875\u641c\u7d22", icon: "search" },
  web_fetch: { label: "\u7f51\u9875\u6293\u53d6", icon: "search" },
  task: { label: "\u6267\u884c\u4efb\u52a1", icon: "tool" },
};

export function getToolConfig(toolName: string): ToolDisplayConfig {
  return (
    TOOL_CONFIG[toolName] ?? {
      label: formatToolName(toolName),
      icon: "tool",
    }
  );
}

export function getToolSummary(
  toolName: string,
  input?: Record<string, unknown>,
): string {
  switch (toolName) {
    case "image_search":
      return typeof input?.query === "string" && input.query.trim()
        ? `搜索参考图：${input.query.trim()}`
        : "搜索参考图";
    case "link_preview":
      return typeof input?.url === "string"
        ? `链接预览：${input.url}`
        : "链接预览";
    case "list_images":
      return typeof input?.query === "string" && input.query.trim()
        ? `查找图片：${input.query.replace(/\s+/g, " ").trim()}`
        : "查找图片";
    case "view_images":
      return Array.isArray(input?.imageRefs)
        ? `查看图片：${input.imageRefs.length} 张`
        : "查看图片";
    case "execute":
    case "bash":
      return typeof input?.command === "string" && input.command.trim()
        ? `执行命令：${input.command.replace(/\s+/g, " ").trim()}`
        : "执行命令";
    case "read_file":
    case "write_file":
    case "edit_file": {
      const label =
        toolName === "read_file"
          ? "读取文件"
          : toolName === "write_file"
            ? "写入文件"
            : "编辑文件";
      const path = input?.file_path ?? input?.path;
      return typeof path === "string" && path
        ? `${label}：${path.split(/[\\/]/).pop()}`
        : label;
    }
    case "generate_image":
    case "generate_video": {
      const label = getToolConfig(toolName).label;
      return typeof input?.prompt === "string" && input.prompt.trim()
        ? `${label}：${input.prompt.replace(/\s+/g, " ").trim()}`
        : typeof input?.model === "string"
          ? formatModelDisplayName(input.model)
          : label;
    }
    case "project_search":
      return typeof input?.query === "string" && input.query.trim()
        ? `搜索项目：${input.query.replace(/\s+/g, " ").trim()}`
        : getToolConfig(toolName).label;
    case "web_search":
      return typeof input?.query === "string" && input.query.trim()
        ? `\u7f51\u9875\u641c\u7d22\uff1a${input.query.replace(/\s+/g, " ").trim()}`
        : getToolConfig(toolName).label;
    case "web_fetch":
      return typeof input?.url === "string" && input.url
        ? `\u7f51\u9875\u6293\u53d6\uff1a${input.url}`
        : getToolConfig(toolName).label;
    case "ls":
    case "glob":
    case "grep": {
      const detail = input?.pattern ?? input?.path;
      return typeof detail === "string" && detail
        ? `${getToolConfig(toolName).label}：${detail}`
        : getToolConfig(toolName).label;
    }
    default:
      return getToolConfig(toolName).label;
  }
}

export function isToolFailure(block: ToolBlock): boolean {
  const output = block.output;
  const exitCode = output?.exitCode ?? output?.exit_code;
  const text = block.outputSummary ?? "";
  return Boolean(
    output?.error ||
      output?.success === false ||
      (typeof exitCode === "number" && exitCode !== 0) ||
      /^(?:Error:|处理失败：)/.test(text) ||
      /\[Command failed with exit code -?\d+\]/.test(text),
  );
}

/** Convert raw tool name to human-readable: "generate_image" -> "Generate Image" */
export function formatToolName(name: string): string {
  return name.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

/** Format raw model ID to human-readable: "google/nano-banana-pro" -> "Nano Banana Pro" */
export function formatModelDisplayName(model: string): string {
  const slug = model.split("/").pop() ?? model;
  return slug
    .split("-")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

/** Convert camelCase/snake_case param name to readable lowercase */
export function formatParamName(name: string): string {
  return name
    .replace(/([A-Z])/g, " $1")
    .replace(/_/g, " ")
    .trim()
    .toLowerCase();
}

/** Check if text looks like a human-readable string (not JSON) */
export function isHumanReadable(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) return false;
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) return false;
  return true;
}

export function safeHttpUrl(value: string): string | undefined {
  try {
    const url = new URL(value);
    return (url.protocol === "http:" || url.protocol === "https:") &&
      !url.username &&
      !url.password
      ? url.href
      : undefined;
  } catch {
    return undefined;
  }
}
