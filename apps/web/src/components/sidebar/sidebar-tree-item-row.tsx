"use client";

import { OpenPencilIcon } from "@/components/icons/open-pencil-icon";
import { PhotoCraftIcon } from "@/components/icons/photocraft-icon";
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { useDraggable } from "@dnd-kit/core";
import { CSS } from "@dnd-kit/utilities";
import type { ProjectFolder, ProjectTreeItem } from "@zora/shared";
import { GripVertical, Pin, Workflow } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { sidebarControl, sidebarNeutral } from "./sidebar-context";
import { SidebarRowMenu, rowButton } from "./sidebar-folder-row";

const types = {
  canvas: { icon: Workflow, label: "画布" },
  "open-pencil": { icon: OpenPencilIcon, label: ".fig" },
  photocraft: { icon: PhotoCraftIcon, label: ".pcraft" },
};

export function SidebarTreeItemRow({
  item,
  folders,
  active,
  disabled,
  open,
  attach,
  move,
  pin,
  rename,
  remove,
}: {
  item: ProjectTreeItem;
  folders: ProjectFolder[];
  active: boolean;
  disabled: boolean;
  open: () => void;
  attach?: (() => void) | undefined;
  move: (folderId: string | null) => void;
  pin: () => void;
  rename: () => void;
  remove: () => void;
}) {
  const [menu, setMenu] = useState(false);
  const drag = useDraggable({ id: item.key, disabled });
  const { icon: Icon, label } = types[item.kind];
  const href =
    item.kind === "canvas" ? `/workflow?id=${item.canvasId}` : undefined;
  const className = cn(sidebarControl, rowButton, "shrink text-foreground");
  const content = (
    <>
      <Icon className="size-4 shrink-0 text-muted-foreground" />
      <span className="truncate">{item.title}</span>
      {item.pinned && (
        <Pin
          aria-label="已置顶"
          className="size-3 shrink-0 text-muted-foreground"
        />
      )}
    </>
  );

  return (
    <div
      ref={drag.setNodeRef}
      data-tree-item-key={item.key}
      onContextMenu={(event) => {
        event.preventDefault();
        if (!disabled) setMenu(true);
      }}
      style={{ transform: CSS.Translate.toString(drag.transform) }}
      className={cn(
        "relative ml-4 flex items-center rounded-md hover:bg-foreground/[0.04]",
        active && "bg-foreground/[0.08]",
        drag.isDragging && "z-10 opacity-55",
      )}
    >
      <button
        type="button"
        ref={drag.setActivatorNodeRef}
        {...drag.attributes}
        {...drag.listeners}
        disabled={disabled}
        aria-label={`移动 ${item.title}`}
        className={cn(
          sidebarControl,
          "grid h-7 w-4 touch-none cursor-grab place-items-center",
        )}
      >
        <GripVertical className="size-3" />
      </button>
      {href ? (
        <Link
          href={href}
          aria-current={active ? "page" : undefined}
          title={`${item.title} · ${label}`}
          className={className}
        >
          {content}
        </Link>
      ) : (
        <button
          type="button"
          onClick={open}
          aria-current={active ? "true" : undefined}
          disabled={disabled}
          title={`${item.title} · ${label}`}
          className={className}
        >
          {content}
        </button>
      )}
      <SidebarRowMenu
        label={`${item.title} 的项目操作`}
        open={menu}
        onOpenChange={setMenu}
        disabled={disabled}
      >
        <DropdownMenuItem onClick={open}>打开</DropdownMenuItem>
        {attach && (
          <DropdownMenuItem onClick={attach}>添加到当前画布</DropdownMenuItem>
        )}
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>移动到</DropdownMenuSubTrigger>
          <DropdownMenuSubContent className={sidebarNeutral}>
            <DropdownMenuItem
              disabled={item.folderId === null}
              onClick={() => move(null)}
            >
              未归档
            </DropdownMenuItem>
            {folders.map((folder) => (
              <DropdownMenuItem
                key={folder.id}
                disabled={folder.id === item.folderId}
                onClick={() => move(folder.id)}
              >
                {folder.name}
              </DropdownMenuItem>
            ))}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuItem onClick={pin}>
          {item.pinned ? "取消置顶" : "置顶"}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={rename}>重命名</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={remove}>删除</DropdownMenuItem>
      </SidebarRowMenu>
    </div>
  );
}
