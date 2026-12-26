// Adapted from stablyai/orca (NativeChatEffortSlider.tsx @ 778b35d9), MIT License, Copyright (c) 2026 Lovecast Inc.
"use client";

import { usePrefersReducedMotion } from "@/components/ui/motif/use-prefers-reduced-motion";
import { effectiveThinkingEffort } from "@/hooks/use-thinking-effort";
import type { ChatModelThinkingCapability, ThinkingEffort } from "@zora/shared";
import { useRef, useState } from "react";
import { buildEffortStops } from "./effort-levels";

const THUMB_PX = 22;
const unsupported = "当前模型不支持思考强度调节";
const glide =
  "pointer-events-none absolute inset-y-0 left-0 w-[calc(100%-22px)] transition-transform duration-180 ease-[cubic-bezier(.22,.8,.3,1)] group-data-[dragging]/effort:transition-none motion-reduce:transition-none";
const steps: Record<string, number> = {
  ArrowLeft: -1,
  ArrowDown: -1,
  PageDown: -1,
  ArrowRight: 1,
  ArrowUp: 1,
  PageUp: 1,
};

export function UnifiedEffortSlider({
  capability,
  value,
  onChange,
}: {
  capability?: ChatModelThinkingCapability | undefined;
  value: ThinkingEffort;
  onChange: (value: ThinkingEffort) => void;
}) {
  const stops = buildEffortStops(capability);
  const disabled = stops.length === 0;
  const last = stops.length - 1;
  const rest = Math.max(
    0,
    stops.findIndex(
      (stop) =>
        stop.value === effectiveThinkingEffort(value, { thinking: capability }),
    ),
  );
  const [preview, setPreview] = useState<{
    fraction: number;
    moved: boolean;
  }>();
  const gesture = useRef<{
    pointer: number;
    start: number;
    fraction: number;
    moved: boolean;
  }>(null);
  const reduced = usePrefersReducedMotion();
  const fraction = preview?.fraction ?? (last > 0 ? rest / last : 0);
  const index = Math.max(0, Math.round(fraction * last));
  const current = stops[index];
  const position = (element: HTMLElement, x: number) => {
    const bounds = element.getBoundingClientRect();
    return Math.min(
      1,
      Math.max(
        0,
        (x - bounds.left - THUMB_PX / 2) / Math.max(1, bounds.width - THUMB_PX),
      ),
    );
  };
  const commit = (next: number) => {
    const stop = stops[next];
    if (stop && stop.value !== value) onChange(stop.value);
  };
  const stopDrag = (pointer: number) => {
    if (gesture.current?.pointer !== pointer) return;
    gesture.current = null;
    setPreview(undefined);
  };

  return (
    <div className="flex w-full min-w-0 items-center gap-2">
      <span
        aria-hidden="true"
        className="relative grid max-w-20 shrink-0 truncate text-xs font-medium"
      >
        {[...new Set(["超高", ...stops.map(({ label }) => label)])].map(
          (label) => (
            <span
              key={label}
              className="invisible col-start-1 row-start-1 truncate"
            >
              {label}
            </span>
          ),
        )}
        <span className="absolute inset-0 truncate">
          {current?.label ?? "—"}
        </span>
      </span>
      <div
        role="slider"
        aria-label="思考强度"
        aria-disabled={disabled || undefined}
        aria-valuemin={0}
        aria-valuemax={Math.max(0, last)}
        aria-valuenow={index}
        aria-valuetext={current?.label ?? unsupported}
        title={disabled ? unsupported : undefined}
        tabIndex={disabled ? undefined : 0}
        data-dragging={preview?.moved || undefined}
        className={`group/effort relative h-7 min-w-0 flex-1 touch-none select-none outline-none ${disabled ? "opacity-50" : "cursor-pointer"}`}
        onPointerDown={(event) => {
          if (disabled || gesture.current || event.button !== 0) return;
          event.preventDefault();
          event.currentTarget.focus({ preventScroll: true });
          event.currentTarget.setPointerCapture?.(event.pointerId);
          const at = position(event.currentTarget, event.clientX);
          const snapped = last > 0 ? Math.round(at * last) / last : 0;
          gesture.current = {
            pointer: event.pointerId,
            start: event.clientX,
            fraction: snapped,
            moved: false,
          };
          setPreview({ fraction: snapped, moved: false });
        }}
        onPointerMove={(event) => {
          const drag = gesture.current;
          if (
            drag?.pointer !== event.pointerId ||
            (!drag.moved && Math.abs(event.clientX - drag.start) < 3)
          )
            return;
          drag.moved = true;
          drag.fraction = position(event.currentTarget, event.clientX);
          setPreview({ fraction: drag.fraction, moved: true });
        }}
        onPointerUp={(event) => {
          const drag = gesture.current;
          if (drag?.pointer !== event.pointerId) return;
          stopDrag(event.pointerId);
          commit(Math.round(drag.fraction * last));
        }}
        onPointerCancel={(event) => stopDrag(event.pointerId)}
        onLostPointerCapture={(event) => stopDrag(event.pointerId)}
        onKeyDown={(event) => {
          if (disabled) return;
          const step = steps[event.key];
          const next =
            event.key === "Home"
              ? 0
              : event.key === "End"
                ? last
                : step === undefined
                  ? undefined
                  : Math.min(last, Math.max(0, rest + step));
          if (next === undefined) return;
          event.preventDefault();
          commit(next);
        }}
      >
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-1.5 h-4 overflow-hidden rounded-full bg-foreground/12 dark:bg-white/15"
        >
          {!disabled && (
            <span
              className={glide}
              style={{ transform: `translateX(${fraction * 100}%)` }}
            >
              <span className="absolute inset-y-0 right-[calc(100%-11px)] w-[1000%] bg-foreground dark:bg-neutral-100" />
            </span>
          )}
        </span>
        {stops.map(({ value }, at) => (
          <span
            key={value}
            aria-hidden="true"
            data-effort-stop={value}
            data-on={at <= index || undefined}
            className="pointer-events-none absolute top-3 -ml-0.5 size-1 rounded-full bg-foreground/45 data-[on]:bg-background/70"
            style={{
              left: `calc(11px + (100% - 22px) * ${last > 0 ? at / last : 0})`,
            }}
          />
        ))}
        {!disabled && (
          <span
            aria-hidden="true"
            className={glide}
            style={{ transform: `translateX(${fraction * 100}%)` }}
          >
            <span
              data-effort-thumb=""
              className="absolute top-0.75 left-0 size-5.5 rounded-full bg-background shadow-sm ring-1 ring-foreground/30 group-hover/effort:ring-foreground/50 group-focus-visible/effort:outline-2 group-focus-visible/effort:outline-offset-2 group-focus-visible/effort:outline-foreground/60"
            >
              {!reduced && stops.length > 1 && index === last && (
                <span
                  data-effort-glow=""
                  className="absolute inset-0 animate-pulse rounded-full shadow-[0_0_8px_var(--color-neutral-500)] opacity-25"
                />
              )}
            </span>
          </span>
        )}
      </div>
    </div>
  );
}
