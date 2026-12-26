// Adapted from stablyai/orca (native-chat module @ 6c9fe0e2), MIT License, Copyright (c) 2026 Lovecast Inc.
import { CornerDownRight, X } from "lucide-react";
export function NativeChatReplyStrip({
  target,
  onCancel,
}: { target: { text: string; author: string }; onCancel: () => void }) {
  return (
    <div className="flex items-center gap-2 border-l-2 border-foreground/30 bg-muted/70 px-2 py-1 text-xs">
      <CornerDownRight className="size-3.5 shrink-0" />
      <span className="min-w-0 flex-1 truncate">
        <strong>回复 {target.author}</strong> · {target.text}
      </span>
      <button
        type="button"
        aria-label="取消引用"
        onClick={onCancel}
        className="rounded p-0.5 hover:bg-foreground/[0.08]"
      >
        <X className="size-3.5" />
      </button>
    </div>
  );
}
