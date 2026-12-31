"use client";

import { ArrowRight } from "lucide-react";

export function FollowUpSuggestions({
  suggestions,
  onApplySuggestion,
}: {
  suggestions: { id: string; label: string; prompt: string }[];
  onApplySuggestion: (prompt: string) => void;
}) {
  return (
    <fieldset
      aria-label="下一步建议"
      className="mt-1 min-w-0 border-0 p-0 flex flex-col items-start gap-[3px]"
    >
      {suggestions.map(({ id, label, prompt }) => (
        <button
          key={`${id}-${prompt}`}
          type="button"
          onClick={() => onApplySuggestion(prompt)}
          className="group/suggestion -ml-1 inline-flex max-w-full items-center gap-1.5 rounded-[7px] py-1 pl-1 pr-2 text-left text-[12.8px] leading-normal text-muted-foreground transition-colors hover:bg-foreground/[0.05] hover:text-foreground focus-visible:bg-foreground/[0.05] focus-visible:text-foreground"
        >
          <span className="[overflow-wrap:anywhere]">{label}</span>
          <ArrowRight
            aria-hidden="true"
            className="size-[13px] shrink-0 opacity-70 transition-[transform,opacity] group-hover/suggestion:opacity-100 motion-safe:group-hover/suggestion:translate-x-0.5"
          />
        </button>
      ))}
    </fieldset>
  );
}
