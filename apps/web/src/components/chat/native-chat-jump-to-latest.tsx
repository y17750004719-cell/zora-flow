// Adapted from stablyai/orca (native-chat module @ 6c9fe0e2), MIT License, Copyright (c) 2026 Lovecast Inc.
"use client";
import { ArrowDown } from "lucide-react";
export function NativeChatJumpToLatest({
  visible,
  onJump,
}: { visible: boolean; onJump: () => void }) {
  return (
    <button
      type="button"
      aria-label="回到底部"
      onClick={onJump}
      onMouseDown={(event) => event.preventDefault()}
      className={
        visible
          ? "absolute bottom-3 left-1/2 z-10 size-8 -translate-x-1/2 rounded-full border border-foreground/10 bg-background/75 text-foreground shadow-sm backdrop-blur-md"
          : "pointer-events-none absolute bottom-3 left-1/2 z-10 size-8 -translate-x-1/2 rounded-full border border-foreground/10 bg-background/75 text-foreground opacity-0 shadow-sm backdrop-blur-md"
      }
    >
      <ArrowDown className="mx-auto size-4" />
    </button>
  );
}
