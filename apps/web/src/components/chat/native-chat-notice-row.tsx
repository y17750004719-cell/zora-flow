// Adapted from stablyai/orca (native-chat module @ 6c9fe0e2), MIT License, Copyright (c) 2026 Lovecast Inc.
"use client";
import { ChevronRight } from "lucide-react";
import React from "react";

export function NativeChatNoticeRow({
  title,
  detail,
  tone = "info",
}: { title: string; detail?: string; tone?: "info" | "warning" | "error" }) {
  const [open, setOpen] = React.useState(false);
  const isSummary = /较早的?对话|整理为摘要/.test(title);
  if (isSummary)
    return (
      <div className="my-3 flex flex-col gap-2 text-[12px] text-muted-foreground/70">
        <div className="flex items-center gap-2">
          <span className="h-px flex-1 bg-border/40" />
          <button
            type="button"
            onClick={() => detail && setOpen((value) => !value)}
            aria-expanded={detail ? open : undefined}
            className="flex shrink-0 items-center gap-1"
          >
            <ChevronRight
              className={`size-3.5 transition-transform ${open ? "rotate-90" : ""}`}
            />
            {title}
          </button>
          <span className="h-px flex-1 bg-border/40" />
        </div>
        {open && detail && (
          <pre className="whitespace-pre-wrap text-center">{detail}</pre>
        )}
      </div>
    );
  return (
    <output
      className={
        tone === "error"
          ? "my-2 block rounded-md border border-destructive/30 px-3 py-2 text-xs text-destructive"
          : "my-2 block rounded-md border border-border px-3 py-2 text-xs text-muted-foreground"
      }
    >
      {title}
      {detail && <pre className="mt-2 whitespace-pre-wrap">{detail}</pre>}
    </output>
  );
}
