"use client";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { ProjectFolder } from "@zora/shared";
import {
  ChevronRight,
  Folder,
  FolderOpen,
  GripVertical,
  MoreHorizontal,
  Pin,
  Plus,
} from "lucide-react";
import { type MouseEvent, type ReactNode, useState } from "react";
import { sidebarControl, sidebarNeutral } from "./sidebar-context";

export const dropHighlight =
  "ring-1 ring-inset ring-foreground/30 bg-foreground/[0.07]";
export const rowButton =
  "flex h-7 min-w-0 flex-1 items-center gap-1.5 px-1 text-left text-xs";

export function SidebarRowMenu({
  label,
  children,
  open,
  onOpenChange,
  disabled,
}: {
  label: string;
  children: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  disabled: boolean;
}) {
  return (
    <DropdownMenu {...(open !== undefined && { open, onOpenChange })}>
      <DropdownMenuTrigger
        aria-label={label}
        title={label}
        disabled={disabled}
        className={cn(sidebarControl, "grid size-6 place-items-center")}
      >
        <MoreHorizontal className="size-4" />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        side="right"
        className={cn(sidebarNeutral, "w-auto min-w-36")}
      >
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

type CreateActions = {
  createCanvas?: () => void;
  createDesign?: () => void;
  createPhotoCraft?: () => void;
};

export function SidebarCreateMenu({
  label,
  disabled,
  createCanvas,
  createDesign,
  createPhotoCraft,
}: CreateActions & { label: string; disabled: boolean }) {
  if (!createCanvas && !createDesign && !createPhotoCraft) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={label}
        disabled={disabled}
        className={cn(sidebarControl, "grid size-6 place-items-center")}
      >
        <Plus className="size-4" />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="right"
        className={cn(sidebarNeutral, "w-auto min-w-36")}
      >
        {createCanvas && (
          <DropdownMenuItem onClick={createCanvas}>新建画布</DropdownMenuItem>
        )}
        {createDesign && (
          <DropdownMenuItem onClick={createDesign}>
            新建 OpenPencil 稿
          </DropdownMenuItem>
        )}
        {createPhotoCraft && (
          <DropdownMenuItem onClick={createPhotoCraft}>
            新建 PhotoCraft 稿
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function SidebarFolderRow({
  folder,
  collapsed,
  highlighted,
  disabled,
  toggle,
  rename,
  pin,
  remove,
  ...actions
}: {
  folder: ProjectFolder;
  collapsed: boolean;
  highlighted: boolean;
  disabled: boolean;
  toggle: () => void;
  rename: () => void;
  pin: () => void;
  remove: () => void;
} & CreateActions) {
  const [menu, setMenu] = useState(false);
  const drag = useSortable({ id: folder.id, disabled });
  const contextMenu = (event: MouseEvent) => {
    event.preventDefault();
    if (!disabled) setMenu(true);
  };
  const Icon = collapsed ? Folder : FolderOpen;

  return (
    <div
      ref={drag.setNodeRef}
      data-folder-id={folder.id}
      onContextMenu={contextMenu}
      style={
        drag.isDragging
          ? { transform: CSS.Translate.toString(drag.transform) }
          : undefined
      }
      className={cn(
        "relative flex items-center rounded-md hover:bg-foreground/[0.04]",
        highlighted && dropHighlight,
        drag.isDragging && "z-10 opacity-55",
      )}
    >
      <button
        type="button"
        ref={drag.setActivatorNodeRef}
        {...drag.attributes}
        {...drag.listeners}
        disabled={disabled}
        aria-label={`排序文件夹 ${folder.name}`}
        className={cn(
          sidebarControl,
          "grid h-7 w-4 touch-none cursor-grab place-items-center",
        )}
      >
        <GripVertical className="size-3" />
      </button>
      <button
        type="button"
        aria-expanded={!collapsed}
        title={folder.name}
        onClick={toggle}
        disabled={disabled}
        className={cn(sidebarControl, rowButton, "shrink text-foreground")}
      >
        <ChevronRight
          className={cn(
            "size-3 shrink-0 text-muted-foreground",
            !collapsed && "rotate-90",
          )}
        />
        <Icon className="size-4 shrink-0 text-muted-foreground" />
        <span className="truncate font-medium">{folder.name}</span>
        {folder.pinned && (
          <Pin
            aria-label="已置顶"
            className="size-3 shrink-0 text-muted-foreground"
          />
        )}
      </button>
      <SidebarCreateMenu
        label={`在 ${folder.name} 中新建`}
        disabled={disabled}
        {...actions}
      />
      <SidebarRowMenu
        label={`${folder.name} 的文件夹操作`}
        open={menu}
        onOpenChange={setMenu}
        disabled={disabled}
      >
        <DropdownMenuItem onClick={rename}>重命名</DropdownMenuItem>
        <DropdownMenuItem onClick={pin}>
          {folder.pinned ? "取消置顶" : "置顶"}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={remove}>删除文件夹</DropdownMenuItem>
      </SidebarRowMenu>
    </div>
  );
}
