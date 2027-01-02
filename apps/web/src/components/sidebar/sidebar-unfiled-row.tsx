"use client";

import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { useDroppable } from "@dnd-kit/core";
import type { UnfiledGroup } from "@zora/shared";
import { ChevronRight, Inbox } from "lucide-react";
import { type ComponentProps, type ReactNode, useState } from "react";
import { sidebarControl } from "./sidebar-context";
import {
  SidebarCreateMenu,
  SidebarRowMenu,
  dropHighlight,
  rowButton,
} from "./sidebar-folder-row";

export const unfiledLabels = { canvas: "未归档画布", design: "未归档设计稿" };

export function SidebarUnfiledRow({
  group,
  count,
  collapsed,
  highlighted,
  disabled,
  toggle,
  rename,
  pin,
  children,
  actions,
}: {
  group: UnfiledGroup;
  count: number;
  collapsed: boolean;
  highlighted: boolean;
  disabled: boolean;
  toggle: () => void;
  rename: () => void;
  pin: () => void;
  children: ReactNode;
  actions: Omit<ComponentProps<typeof SidebarCreateMenu>, "label" | "disabled">;
}) {
  const id = `unfiled:${group}`;
  const title = unfiledLabels[group];
  const { setNodeRef } = useDroppable({ id, disabled });
  const [menu, setMenu] = useState(false);
  return (
    <>
      <div
        ref={setNodeRef}
        data-folder-id={id}
        onContextMenu={(event) => {
          event.preventDefault();
          if (!disabled && count > 0) setMenu(true);
        }}
        className={cn(
          "flex items-center rounded-md",
          highlighted && dropHighlight,
        )}
      >
        <button
          type="button"
          disabled={disabled}
          aria-expanded={!collapsed}
          onClick={toggle}
          className={cn(sidebarControl, rowButton, "pl-5 text-foreground")}
        >
          <ChevronRight
            className={cn(
              "size-3 shrink-0 text-muted-foreground",
              !collapsed && "rotate-90",
            )}
          />
          <Inbox className="size-4 shrink-0 text-muted-foreground" />
          <span className="truncate font-medium">{title}</span>
          <span className="ml-auto text-muted-foreground">{count}</span>
        </button>
        <SidebarCreateMenu
          label={`在 ${title} 中新建`}
          disabled={disabled}
          {...actions}
        />
        <SidebarRowMenu
          label={`${title} 的操作`}
          open={menu}
          onOpenChange={setMenu}
          disabled={disabled || count === 0}
        >
          <DropdownMenuItem onClick={rename}>重命名</DropdownMenuItem>
          <DropdownMenuItem onClick={pin}>置顶</DropdownMenuItem>
        </SidebarRowMenu>
      </div>
      {!collapsed && children}
    </>
  );
}
