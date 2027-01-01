// Adapted from stablyai/orca, commit 4182feee1eec6adb631e6157673b8d93bd1b4c80 (MIT), Copyright (c) 2026 Lovecast Inc.
/**
 * Shared utility functions for chat components.
 *
 * Extracted to avoid duplication across chat sub-components
 * and to allow tree-shaking of unused helpers.
 */

import { type ToolBlock, redactMediaDetailText } from "@zora/shared";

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
  design_list_local_fonts: { label: "查询本机字体", icon: "tool" },
  design_list_documents: { label: "查看设计稿", icon: "tool" },
  design_create_document: { label: "新建设计稿", icon: "tool" },
  design_duplicate_document: { label: "复制设计稿", icon: "tool" },
  design_get_page_tree: { label: "查看图层树", icon: "tool" },
  design_get_node: { label: "查看图层", icon: "tool" },
  design_find_nodes: { label: "查找图层", icon: "tool" },
  design_get_jsx: { label: "查看布局结构", icon: "tool" },
  design_render: { label: "生成设计布局", icon: "tool" },
  design_create_shape: { label: "添加图形", icon: "tool" },
  design_import_svg: { label: "导入矢量图", icon: "tool" },
  design_set_text: { label: "修改文案", icon: "tool" },
  design_set_font: { label: "调整字体", icon: "tool" },
  design_set_fill: { label: "调整填充", icon: "tool" },
  design_set_image_fill: { label: "嵌入图片", icon: "tool" },
  design_set_stroke: { label: "调整描边", icon: "tool" },
  design_set_radius: { label: "调整圆角", icon: "tool" },
  design_set_effects: { label: "调整效果", icon: "tool" },
  design_set_layout: { label: "调整自动布局", icon: "tool" },
  design_update_node: { label: "调整图层", icon: "tool" },
  design_batch_update: { label: "批量调整图层", icon: "tool" },
  design_clone_nodes: { label: "复制图层", icon: "tool" },
  design_reparent_node: { label: "移动图层", icon: "tool" },
  design_delete_nodes: { label: "删除图层", icon: "tool" },
  design_boolean: { label: "合并图形", icon: "tool" },
  design_analyze_overlaps: { label: "检查版面重叠", icon: "tool" },
  design_export_image: { label: "预览设计封面", icon: "tool" },
  bash: { label: "执行命令", icon: "tool" },
  execute: { label: "执行命令", icon: "tool" },
  read_file: { label: "读取文件", icon: "tool" },
  edit_file: { label: "编辑文件", icon: "tool" },
  write_file: { label: "写入文件", icon: "tool" },
  write_todos: { label: "更新待办", icon: "tool" },
  plan: { label: "执行计划", icon: "tool" },
  collab_agent: { label: "协同子代理", icon: "tool" },
  mcp_tool: { label: "外部工具", icon: "tool" },
  tool: { label: "工具", icon: "tool" },
  remember_fact: { label: "记住偏好", icon: "tool" },
  forget_fact: { label: "遗忘记忆", icon: "tool" },
  read_memory_topic: { label: "读取记忆主题", icon: "tool" },
  update_soul: { label: "更新灵魂", icon: "tool" },
  ask_user: { label: "确认方案", icon: "tool" },
  image_search: { label: "搜索参考图", icon: "search" },
  list_image_models: { label: "查看生图模型", icon: "search" },
  list_skills: { label: "查看技能", icon: "search" },
  read_skill: { label: "读取技能", icon: "search" },
  link_preview: { label: "链接预览", icon: "globe" },
  list_images: { label: "列出画布图片", icon: "search" },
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
  web_fetch: { label: "\u7f51\u9875\u6293\u53d6", icon: "globe" },
  task: { label: "子任务", icon: "tool" },
};

const TOOL_ALIASES: Record<string, string> = {
  Read: "read_file",
  Edit: "edit_file",
  Write: "write_file",
  Bash: "bash",
  Glob: "glob",
  Grep: "grep",
  WebSearch: "web_search",
  WebFetch: "web_fetch",
  websearch: "web_search",
  search_web: "web_search",
  google_web_search: "web_search",
  "web search": "web_search",
  webfetch: "web_fetch",
  read_url_content: "web_fetch",
  fetch_url: "web_fetch",
  Agent: "task",
  TodoWrite: "write_todos",
  run_command: "bash",
  grep_search: "grep",
};

export function getToolConfig(toolName: string): ToolDisplayConfig {
  const normalized = TOOL_ALIASES[toolName] ?? toolName;
  return (
    TOOL_CONFIG[normalized] ?? {
      label: redactMediaDetailText(formatToolName(toolName)).replace(
        /\/(?:Users|home|Volumes|private|tmp)\/[^\s]*/g,
        "[已隐藏]",
      ),
      icon: "tool",
    }
  );
}

export function getToolSummary(
  toolName: string,
  input?: Record<string, unknown>,
): string {
  const normalized = TOOL_ALIASES[toolName] ?? toolName;
  const web = resolveWebToolAction(toolName, input);
  if (web) return web.target ? `${web.label}：${web.target}` : web.label;
  switch (normalized) {
    case "design_create_document":
    case "design_duplicate_document":
    case "design_set_text":
    case "design_set_font":
    case "design_find_nodes": {
      const label = getToolConfig(toolName).label;
      const detail =
        input?.title ?? input?.text ?? input?.family ?? input?.name;
      return typeof detail === "string" && detail.trim()
        ? `${label}：${detail.trim().replace(/\s+/g, " ").slice(0, 48)}`
        : label;
    }
    case "collab_agent": {
      const labels: Record<string, string> = {
        spawnAgent: "启动子代理",
        sendInput: "通知子代理",
        sendMessage: "发送消息",
        followupTask: "追加子任务",
        wait: "等待子代理",
        closeAgent: "关闭子代理",
        resumeAgent: "恢复子代理",
        interruptAgent: "中断子代理",
        listAgents: "查看子代理",
      };
      const label = labels[String(input?.action)] ?? "协同子代理";
      return typeof input?.prompt === "string" && input.prompt
        ? `${label}：${input.prompt}`
        : Array.isArray(input?.agents) && typeof input.agents[0] === "string"
          ? `${label}：${input.agents[0]}`
          : label;
    }
    case "task": {
      const value = [input?.subagent_type, input?.description]
        .filter((v) => typeof v === "string" && v)
        .join(" · ");
      return value ? `子任务：${value}` : "子任务";
    }
    case "write_todos":
      return Array.isArray(input?.todos)
        ? `更新待办：${input.todos.length} 项`
        : "更新待办";
    case "read_memory_topic":
    case "read_skill":
      return typeof input?.slug === "string"
        ? `${getToolConfig(toolName).label}：${input.slug}`
        : getToolConfig(toolName).label;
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
        ? `列出画布图片：${input.query.replace(/\s+/g, " ").trim()}`
        : "列出画布图片";
    case "view_images":
      return Array.isArray(input?.imageRefs)
        ? `查看图片：${input.imageRefs.length} 张`
        : typeof input?.path === "string"
          ? `查看图片：${input.path.split(/[\\/]/).pop()}`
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
        normalized === "read_file"
          ? "读取文件"
          : normalized === "write_file"
            ? "写入文件"
            : "编辑文件";
      const path =
        input?.file_path ??
        input?.path ??
        (Array.isArray(input?.files) ? input.files[0] : undefined);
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
      output?.errorCode ||
      output?.success === false ||
      (typeof exitCode === "number" && exitCode !== 0) ||
      /^(?:Error:|处理失败：)/.test(text) ||
      /\[Command failed with exit code -?\d+\]/.test(text),
  );
}

export function formatToolSourceBrand(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const brands = [
    "Codex",
    "Antigravity",
    "Claude",
    "Gemini",
    "OpenCode",
    "Copilot",
  ];
  return brands.find((brand) =>
    raw.toLowerCase().includes(brand.toLowerCase()),
  );
}

export function resolveWebToolAction(
  toolName: string,
  input?: Record<string, unknown>,
  output?: Record<string, unknown>,
) {
  const normalized =
    TOOL_ALIASES[toolName] ??
    TOOL_ALIASES[toolName.toLowerCase()] ??
    toolName.toLowerCase();
  if (normalized !== "web_search" && normalized !== "web_fetch") return null;
  const data = { ...output, ...input };
  if (output?.actionType !== undefined) data.actionType = output.actionType;
  const query = typeof data.query === "string" ? data.query : undefined;
  const pattern = typeof data.pattern === "string" ? data.pattern : undefined;
  const url = typeof data.url === "string" ? data.url : undefined;
  const safe = url && safeHttpUrl(url);
  const domain = safe ? new URL(safe).hostname : undefined;
  const kind =
    data.actionType === "find_in_page"
      ? "find_in_page"
      : data.actionType === "open_page" || normalized === "web_fetch"
        ? "open_page"
        : "search";
  const label =
    kind === "find_in_page"
      ? "页内查找"
      : kind === "open_page"
        ? data.actionType
          ? "浏览网页"
          : "网页抓取"
        : "网页搜索";
  const target =
    kind === "search"
      ? query
      : kind === "find_in_page"
        ? pattern && domain
          ? `${pattern}（${domain}）`
          : pattern
        : data.actionType
          ? safe
            ? `${domain}${new URL(safe).pathname === "/" ? "" : new URL(safe).pathname}`
            : undefined
          : url;
  return {
    kind,
    label,
    icon: kind === "open_page" ? "globe" : "search",
    target,
    domain,
    query,
    pattern,
    url,
    source: formatToolSourceBrand(data.source),
  };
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
