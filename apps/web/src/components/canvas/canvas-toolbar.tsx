"use client";

import {
  FileText,
  Hand,
  ImageUp,
  MousePointer2,
  Plus,
  Sparkles,
  Video,
} from "lucide-react";
import type { MouseEvent, Ref } from "react";

export type CanvasTool = "hand" | "selection" | "image";
type ToolGroup =
  | { kind: "tool"; type: CanvasTool }
  | { kind: "separator"; id: string };
const TOOL_GROUPS: ToolGroup[] = [
  { kind: "tool", type: "hand" },
  { kind: "tool", type: "selection" },
  { kind: "separator", id: "separator-1" },
  { kind: "tool", type: "image" },
];
const TOOL_ICONS: Record<
  CanvasTool,
  React.ComponentType<{ className?: string }>
> = {
  hand: Hand,
  selection: MousePointer2,
  image: ImageUp,
};
const TOOL_LABELS: Record<CanvasTool, string> = {
  hand: "拖拽画布 (H)",
  selection: "选择 (V)",
  image: "图片 (9)",
};

const iconButtonClass =
  "flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-foreground/60 outline-none transition-colors hover:bg-foreground/[0.04] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1";

export function CanvasToolbar({
  activeTool,
  onToolChange,
  onCreateImage,
  onCreateVideo,
  onCreateText,
  onAddNode,
  workflowTools,
  chatOpen = false,
  sidebarWidth = 400,
  toolbarRef,
}: {
  activeTool: Exclude<CanvasTool, "image">;
  onToolChange: (tool: CanvasTool) => void;
  onCreateImage: () => void;
  onCreateVideo: () => void;
  onCreateText?: () => void;
  onAddNode?: (event: MouseEvent<HTMLButtonElement>) => void;
  workflowTools?: {
    type: string;
    label: string;
    iconSrc?: string | undefined;
    create: () => void;
  }[];
  chatOpen?: boolean;
  sidebarWidth?: number;
  toolbarRef?: Ref<HTMLDivElement>;
}) {
  return (
    <div
      ref={toolbarRef}
      className="absolute bottom-5 z-30 flex items-center gap-0.5 rounded-xl border border-border bg-card/75 p-1 shadow-card backdrop-blur-lg transition-[left,transform] duration-200"
      style={{
        left: "50%",
        transform: chatOpen
          ? `translateX(calc(-50% - ${sidebarWidth / 2}px))`
          : "translateX(-50%)",
      }}
    >
      {TOOL_GROUPS.map((tool) => {
        if (tool.kind === "separator")
          return <div key={tool.id} className="mx-0.5 h-6 w-px bg-border" />;
        const Icon = TOOL_ICONS[tool.type];
        const active = activeTool === tool.type;
        return (
          <button
            key={tool.type}
            type="button"
            title={TOOL_LABELS[tool.type]}
            aria-label={
              tool.type === "image" ? "图片素材" : TOOL_LABELS[tool.type]
            }
            aria-pressed={tool.type === "image" ? undefined : active}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onToolChange(tool.type)}
            className={`flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 ${active ? "bg-foreground/[0.08] text-foreground" : "text-foreground/60 hover:bg-foreground/[0.04] hover:text-foreground"}`}
          >
            <Icon className="size-4" />
          </button>
        );
      })}
      {workflowTools?.map((tool) => (
        <button
          type="button"
          title={tool.label}
          aria-label={tool.label}
          className={
            tool.iconSrc
              ? iconButtonClass
              : "rounded px-2 py-1 text-sm hover:bg-muted"
          }
          key={tool.type}
          onClick={tool.create}
        >
          {tool.iconSrc ? (
            <img
              src={tool.iconSrc}
              alt=""
              className="size-4"
              draggable={false}
            />
          ) : (
            tool.label
          )}
        </button>
      ))}
      <div className="mx-0.5 h-6 w-px bg-border" />
      {onAddNode && (
        <button
          type="button"
          title="添加节点"
          aria-label="添加节点"
          aria-haspopup="menu"
          data-node-menu-trigger
          className={iconButtonClass}
          onClick={onAddNode}
        >
          <Plus className="size-4" aria-hidden="true" />
        </button>
      )}
      {onCreateText && (
        <button
          type="button"
          title="添加文本 (T)"
          aria-label="添加文本"
          onClick={onCreateText}
          className={iconButtonClass}
        >
          <FileText className="size-4" />
        </button>
      )}
      <button
        type="button"
        title="AI 生成图片"
        aria-label="图片生成"
        onClick={onCreateImage}
        className={iconButtonClass}
      >
        <Sparkles className="size-4" />
      </button>
      <button
        type="button"
        title="AI 生成视频"
        aria-label="视频生成"
        onClick={onCreateVideo}
        className={iconButtonClass}
      >
        <Video className="size-4" />
      </button>
    </div>
  );
}
