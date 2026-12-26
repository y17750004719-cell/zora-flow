"use client";

import { type RefObject, useEffect, useRef } from "react";
import { NativeChatPickerPopover } from "./chat/native-chat-picker-popover";

export type SkillCommandItem = {
  id: string;
  label: string;
  slug: string;
  description: string;
  category: string;
};

type SkillCommandPickerProps = {
  items: SkillCommandItem[];
  query: string;
  onSelect: (item: SkillCommandItem) => void;
  onClose: () => void;
  anchorRef?: RefObject<HTMLElement | null>;
};

export function SkillCommandPicker({
  items,
  query,
  onSelect,
  onClose,
  anchorRef,
}: SkillCommandPickerProps) {
  const containerRef = useRef<HTMLDivElement>(null);

  // 过滤匹配的 skills
  const filteredItems = items.filter((item) => {
    const q = query.toLowerCase();
    return (
      item.label.toLowerCase().includes(q) ||
      item.slug.toLowerCase().includes(q) ||
      item.description.toLowerCase().includes(q)
    );
  });

  // 点击外部关闭
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        onClose();
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [onClose]);

  // ESC 关闭
  useEffect(() => {
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.isComposing) {
        onClose();
      }
    };
    document.addEventListener("keydown", handleEsc);
    return () => document.removeEventListener("keydown", handleEsc);
  }, [onClose]);

  return (
    <NativeChatPickerPopover {...(anchorRef ? { anchorRef } : {})}>
      <div ref={containerRef} className="w-full overflow-y-auto">
        <div className="p-2 space-y-1">
          {filteredItems.length === 0 && (
            <p className="p-1 text-xs text-muted-foreground">
              {items.length === 0 ? "暂无可用 Skill" : "未找到匹配的 Skill"}
            </p>
          )}
          {filteredItems.map((item) => (
            <button
              key={item.id}
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  onSelect(item);
                  onClose();
                }
              }}
              onClick={() => onSelect(item)}
              className="w-full flex items-start gap-2 p-2 rounded-md hover:bg-muted transition-colors text-left"
            >
              {/* SK 图标 */}
              <div className="flex-shrink-0 w-8 h-8 rounded-md bg-muted border border-border flex items-center justify-center">
                <span className="text-[10px] font-medium text-muted-foreground">
                  SK
                </span>
              </div>

              {/* Skill 信息 */}
              <div className="flex-1 min-w-0">
                <div className="text-sm font-medium text-foreground truncate">
                  {item.label}
                </div>
                <div className="text-xs text-muted-foreground line-clamp-2">
                  {item.description}
                </div>
              </div>
            </button>
          ))}
        </div>
      </div>
    </NativeChatPickerPopover>
  );
}
