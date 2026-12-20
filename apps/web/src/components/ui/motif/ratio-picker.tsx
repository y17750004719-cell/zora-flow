"use client";

import { cn } from "@/lib/utils";
import { parseImageRatio } from "@zora/shared";
import { Scan } from "lucide-react";

const DEFAULT_OPTIONS = ["1:1", "16:9", "9:16", "4:3", "3:4"] as const;
const ADAPTIVE = new Set(["adaptive", "auto", "自动", "自适应"]);

export type RatioOption =
  | string
  | { value: string; label?: string; disabled?: boolean; title?: string };

export interface RatioIconProps {
  ratio: string;
  size?: number;
  showReferenceBox?: boolean;
  className?: string;
}

export interface RatioPickerProps {
  "aria-label"?: string;
  className?: string;
  columns?: number;
  disabled?: boolean;
  onChange: (value: string) => void;
  options?: readonly RatioOption[];
  size?: "sm" | "md";
  value: string;
}

export function RatioIcon({
  ratio,
  size = 16,
  showReferenceBox,
  className,
}: RatioIconProps) {
  const adaptive = ADAPTIVE.has(ratio.toLowerCase());
  let aspect = 1;
  if (!adaptive) {
    try {
      aspect = parseImageRatio(ratio);
    } catch {
      // A provider label without a numeric ratio uses a square.
    }
  }
  const bound = size - 2;
  return (
    <span
      aria-hidden="true"
      className={cn(
        "relative inline-grid shrink-0 place-items-center",
        className,
      )}
      style={{ width: size, height: size }}
    >
      {adaptive ? (
        <Scan aria-hidden="true" className="size-3.5 opacity-80" />
      ) : (
        <>
          {showReferenceBox && (
            <span className="absolute inset-0 rounded-[3px] border border-dashed border-current/25" />
          )}
          <span
            className="rounded-[2px] border border-current"
            style={{
              width: bound * Math.min(aspect, 1),
              height: bound * Math.min(1 / aspect, 1),
            }}
          />
        </>
      )}
    </span>
  );
}

export function RatioPicker({
  "aria-label": ariaLabel,
  className,
  disabled,
  onChange,
  options = DEFAULT_OPTIONS,
  columns = Math.max(1, Math.min(options.length, 4)),
  size = "md",
  value,
}: RatioPickerProps) {
  return (
    <div
      aria-label={ariaLabel}
      role={ariaLabel ? "group" : undefined}
      className={cn("grid gap-1.5", className)}
      style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
    >
      {options.map((option) => {
        const choice = typeof option === "string" ? { value: option } : option;
        const selected = value === choice.value;
        return (
          <button
            key={choice.value}
            type="button"
            title={choice.title}
            aria-pressed={selected}
            disabled={disabled || choice.disabled}
            onClick={() => onChange(choice.value)}
            className={cn(
              "flex flex-col items-center justify-center gap-1.5 rounded-lg border px-1 text-[11px] leading-none tabular-nums transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50",
              size === "sm" ? "h-11" : "h-13",
              selected
                ? "border-foreground/80 bg-muted/75 font-semibold text-foreground shadow-subtle dark:bg-card"
                : "border-border/50 bg-muted/20 text-muted-foreground enabled:hover:border-border enabled:hover:bg-muted/50 enabled:hover:text-foreground",
            )}
          >
            <RatioIcon
              ratio={choice.value}
              size={18}
              showReferenceBox={selected}
            />
            {choice.label ??
              (choice.value === "adaptive" ? "自适应" : choice.value)}
          </button>
        );
      })}
    </div>
  );
}
