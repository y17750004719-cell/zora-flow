export type ToolRiskLevel = "safe" | "medium" | "high" | "prohibited";

export type ToolCapability =
  | "filesystem.read"
  | "filesystem.write"
  | "canvas.read"
  | "canvas.write"
  | "generation.image"
  | "generation.video"
  | "web.read"
  | "search"
  | "system.execute"
  | "bot.memory.read"
  | "bot.memory.write"
  | "bot.soul.write";

export type ToolPermission = {
  /** Whether the tool avoids file, canvas, and command mutations. */
  readonly: boolean;
  /** Approval is independent of the tool's risk level. */
  requiresApproval: boolean;
  /** Operations the tool can perform. */
  capabilities: ToolCapability[];
  /** Safe/medium tools are allowed; high/prohibited tools are denied. */
  riskLevel: ToolRiskLevel;
  /** Optional explanation of the permission. */
  reason?: string;
};

export const TOOL_PERMISSIONS: Record<string, ToolPermission> = {
  remember_fact: {
    readonly: false,
    requiresApproval: false,
    capabilities: ["bot.memory.write"],
    riskLevel: "medium",
  },
  forget_fact: {
    readonly: false,
    requiresApproval: false,
    capabilities: ["bot.memory.write"],
    riskLevel: "medium",
  },
  read_memory_topic: {
    readonly: true,
    requiresApproval: false,
    capabilities: ["bot.memory.read"],
    riskLevel: "safe",
  },
  update_soul: {
    readonly: false,
    requiresApproval: false,
    capabilities: ["bot.soul.write"],
    riskLevel: "medium",
  },
  ask_user: {
    readonly: true,
    requiresApproval: false,
    capabilities: [],
    riskLevel: "safe",
  },
  list_images: {
    readonly: true,
    requiresApproval: false,
    capabilities: ["canvas.read"],
    riskLevel: "safe",
  },
  view_images: {
    readonly: true,
    requiresApproval: false,
    capabilities: ["canvas.read"],
    riskLevel: "safe",
  },
  ls: {
    readonly: true,
    requiresApproval: false,
    capabilities: ["filesystem.read"],
    riskLevel: "safe",
  },
  read_file: {
    readonly: true,
    requiresApproval: false,
    capabilities: ["filesystem.read"],
    riskLevel: "safe",
  },
  glob: {
    readonly: true,
    requiresApproval: false,
    capabilities: ["filesystem.read"],
    riskLevel: "safe",
  },
  grep: {
    readonly: true,
    requiresApproval: false,
    capabilities: ["filesystem.read"],
    riskLevel: "safe",
  },
  project_search: {
    readonly: true,
    requiresApproval: false,
    capabilities: ["filesystem.read"],
    riskLevel: "safe",
  },
  web_search: {
    readonly: true,
    requiresApproval: false,
    capabilities: ["web.read"],
    riskLevel: "medium",
  },
  web_fetch: {
    readonly: true,
    requiresApproval: false,
    capabilities: ["web.read"],
    riskLevel: "medium",
  },
  image_search: {
    readonly: true,
    requiresApproval: false,
    capabilities: ["web.read", "search"],
    riskLevel: "medium",
  },
  link_preview: {
    readonly: true,
    requiresApproval: false,
    capabilities: ["web.read"],
    riskLevel: "medium",
  },
  inspect_canvas: {
    readonly: true,
    requiresApproval: false,
    capabilities: ["canvas.read"],
    riskLevel: "safe",
  },
  task: {
    readonly: false,
    requiresApproval: false,
    capabilities: [],
    riskLevel: "medium",
  },
  write_todos: {
    readonly: false,
    requiresApproval: false,
    capabilities: [],
    riskLevel: "medium",
  },
  generate_image: {
    readonly: false,
    requiresApproval: false,
    capabilities: ["generation.image", "canvas.write"],
    riskLevel: "medium",
  },
  generate_video: {
    readonly: false,
    requiresApproval: false,
    capabilities: ["generation.video", "canvas.write"],
    riskLevel: "medium",
  },
  write_file: {
    readonly: false,
    requiresApproval: false,
    capabilities: ["filesystem.write"],
    riskLevel: "prohibited",
  },
  edit_file: {
    readonly: false,
    requiresApproval: false,
    capabilities: ["filesystem.write"],
    riskLevel: "prohibited",
  },
  edit_image: {
    readonly: false,
    requiresApproval: false,
    capabilities: ["canvas.write"],
    riskLevel: "prohibited",
  },
  persist_sandbox_file: {
    readonly: false,
    requiresApproval: false,
    capabilities: ["filesystem.write"],
    riskLevel: "prohibited",
  },
  execute: {
    readonly: false,
    requiresApproval: false,
    capabilities: ["system.execute"],
    riskLevel: "prohibited",
  },
  bash: {
    readonly: false,
    requiresApproval: false,
    capabilities: ["system.execute"],
    riskLevel: "prohibited",
  },
  shell: {
    readonly: false,
    requiresApproval: false,
    capabilities: ["system.execute"],
    riskLevel: "prohibited",
  },
};

export function getToolPermission(toolName: string): ToolPermission | null {
  return Object.hasOwn(TOOL_PERMISSIONS, toolName)
    ? (TOOL_PERMISSIONS[toolName] ?? null)
    : null;
}

export function isToolProhibited(toolName: string): boolean {
  const permission = getToolPermission(toolName);
  return (
    !permission ||
    (permission.riskLevel !== "safe" && permission.riskLevel !== "medium")
  );
}

export function isToolRequiresApproval(toolName: string): boolean {
  return getToolPermission(toolName)?.requiresApproval ?? false;
}

export function isToolReadonly(toolName: string): boolean {
  return getToolPermission(toolName)?.readonly ?? false;
}

export function filterProhibitedTools<T>(tools: readonly T[]): T[] {
  return tools.filter(
    (tool) =>
      typeof tool === "object" &&
      tool !== null &&
      "name" in tool &&
      typeof tool.name === "string" &&
      !isToolProhibited(tool.name),
  );
}
