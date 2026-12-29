// Adapted from stablyai/orca (native-chat module @ 6c9fe0e2), MIT License, Copyright (c) 2026 Lovecast Inc.
"use client";
import { ChevronRight } from "lucide-react";
import { useId } from "react";
import { formatNativeChatDuration } from "./native-chat-duration";
import { useNestedDisclosure } from "./turn-disclosure-store";
export function NativeChatReasoningRow({
  text,
  durationMs,
  disclosureKey = "thinking",
}: { text: string; durationMs?: number; disclosureKey?: string }) {
  const [expanded, setExpanded] = useNestedDisclosure(disclosureKey);
  const id = useId();
  return (
    <div>
      <button
        type="button"
        aria-label="思考过程"
        aria-expanded={expanded}
        aria-controls={id}
        onClick={() => setExpanded(!expanded)}
        className="inline-flex items-center gap-1.5 rounded-md px-1.5 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-foreground/[0.05] hover:text-foreground"
      >
        {durationMs == null
          ? "思考过程"
          : `思考了 ${formatNativeChatDuration(durationMs)}`}
        <ChevronRight
          className={`size-3.5 transition-transform duration-150 motion-reduce:transition-none ${expanded ? "rotate-90" : ""}`}
        />
      </button>
      <div
        className={`grid transition-[grid-template-rows,opacity] duration-150 ease-out motion-reduce:transition-none ${expanded ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"}`}
      >
        <div className="overflow-hidden">
          <section
            id={id}
            aria-label="思考内容"
            aria-hidden={!expanded}
            inert={!expanded}
            className="ml-2 mt-1 max-h-80 overflow-y-auto whitespace-pre-wrap border-l border-border/45 pl-3 text-xs leading-relaxed text-muted-foreground/90"
          >
            {text}
          </section>
        </div>
      </div>
    </div>
  );
}
