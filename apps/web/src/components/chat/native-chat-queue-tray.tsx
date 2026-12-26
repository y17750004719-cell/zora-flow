// Adapted from stablyai/orca (native-chat module @ 6c9fe0e2), MIT License, Copyright (c) 2026 Lovecast Inc.
import type { QueuedMessage } from "@zora/shared";
import {
  ArrowUp,
  ChevronDown,
  CornerDownLeft,
  ListOrdered,
  Pencil,
  X,
} from "lucide-react";
import { useState } from "react";

export function NativeChatQueueTray({
  queue,
  onRemove,
  onPromoteToFront,
  onEdit,
  onInterruptAndSend,
}: {
  queue: QueuedMessage[];
  onRemove: (id: string) => void;
  onPromoteToFront: (id: string) => void;
  onEdit?: (id: string) => void;
  onInterruptAndSend?: (id: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  if (!queue.length) return null;
  return (
    <div className="mx-2 mb-[-8px] rounded-t-xl border border-b-0 border-[var(--chat-composer-border)] bg-[var(--chat-composer-surface)] px-2 pb-2">
      <button
        type="button"
        onClick={() => setExpanded((value) => !value)}
        aria-label={`待发送 (${queue.length})`}
        aria-expanded={expanded}
        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-xs text-muted-foreground hover:text-foreground"
      >
        <span className="flex min-w-0 items-center gap-2">
          <ListOrdered className="size-3.5 shrink-0" />
          待发送 ({queue.length}){" "}
          {!expanded && <span className="truncate">{queue[0]?.text}</span>}
        </span>
        <ChevronDown
          className={`size-3.5 transition-transform ${expanded ? "rotate-180" : ""}`}
        />
      </button>
      {expanded &&
        queue.map((item, index) => (
          <div
            key={item.id}
            className="flex items-center gap-1 border-t border-border/35 py-1.5 text-xs"
          >
            <span className="min-w-0 flex-1 truncate text-foreground/90">
              {item.text}
            </span>
            {onEdit && (
              <button
                type="button"
                className="rounded p-1 hover:bg-foreground/[0.08]"
                title="编辑"
                aria-label={`编辑待发送消息 ${index + 1}`}
                onClick={() => onEdit(item.id)}
              >
                <Pencil className="size-3.5" />
              </button>
            )}
            <button
              type="button"
              className="rounded p-1 hover:bg-foreground/[0.08]"
              title="插队"
              aria-label={`插队待发送消息 ${index + 1}`}
              onClick={() => onPromoteToFront(item.id)}
            >
              <ArrowUp className="size-3.5" />
            </button>
            {onInterruptAndSend && (
              <button
                type="button"
                className="rounded p-1 hover:bg-foreground/[0.08]"
                title="中断并发送"
                aria-label={`中断并发送待发送消息 ${index + 1}`}
                onClick={() => onInterruptAndSend(item.id)}
              >
                <CornerDownLeft className="size-3.5" />
              </button>
            )}
            <button
              type="button"
              className="rounded p-1 hover:bg-foreground/[0.08]"
              title="取消"
              aria-label={`取消待发送消息 ${index + 1}`}
              onClick={() => onRemove(item.id)}
            >
              <X className="size-3.5" />
            </button>
          </div>
        ))}
    </div>
  );
}
