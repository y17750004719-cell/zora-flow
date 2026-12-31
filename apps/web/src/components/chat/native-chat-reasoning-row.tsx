// Adapted from stablyai/orca (native-chat module @ 6c9fe0e2), MIT License, Copyright (c) 2026 Lovecast Inc.
"use client";
import { Lightbulb } from "lucide-react";
import { useId } from "react";
import { useNestedDisclosure } from "./turn-disclosure-store";
export function NativeChatReasoningRow({
  text,
  durationMs,
  isActive = false,
  disclosureKey = "thinking",
}: {
  text: string;
  durationMs?: number;
  isActive?: boolean;
  disclosureKey?: string;
}) {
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
        className="flex max-w-full items-center gap-2.5 rounded-[7px] py-0.5 pr-1.5 text-left text-[14.2px] leading-normal text-zinc-700 transition-colors hover:bg-foreground/[0.05] hover:text-foreground dark:text-neutral-300"
      >
        <Lightbulb
          aria-hidden="true"
          className="size-4 shrink-0"
          strokeWidth={1.8}
        />
        <span>
          {isActive
            ? "思考中…"
            : durationMs !== undefined && durationMs >= 1000
              ? `思考完成 · ${Math.round(durationMs / 1000)} 秒`
              : "思考完成"}
        </span>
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
            className="ml-[7.5px] mt-2.5 max-h-80 overflow-y-auto whitespace-pre-wrap border-l border-foreground/[0.11] py-0.5 pl-[18px] text-[13.8px] leading-[1.7] text-muted-foreground dark:text-[#9e9e9e]"
          >
            {text}
          </section>
        </div>
      </div>
    </div>
  );
}
