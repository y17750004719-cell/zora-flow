// Adapted from stablyai/orca (src/renderer/src/components/status-bar/usage/useResetCountdownClock.ts @ 77cb0af3), MIT License, Copyright (c) 2026 Lovecast Inc.
"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  getResetCountdownNextTickDelay,
  resetAtSecondsToMs,
  validResetAt,
} from "./reset-countdown";

const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

function normalizeResetTimesKey(
  resetTimes: readonly (number | null | undefined)[],
  unit: "seconds" | "ms",
): string {
  const converted: number[] = [];
  for (const value of resetTimes) {
    const ms =
      unit === "seconds" ? resetAtSecondsToMs(value) : validResetAt(value);
    if (ms !== null) converted.push(ms);
  }
  return converted.sort((a, b) => a - b).join("|");
}

function parseResetTimesKey(key: string): number[] {
  return key.length === 0 ? [] : key.split("|").map((value) => Number(value));
}

/**
 * Advance `now` only at the soonest reset label boundary (minute/hour),
 * pausing while disabled or while the document is hidden.
 * Defaults to Unix-second `resetsAt` values matching `AgentRunnerRateLimitWindow`.
 */
export function useResetCountdownClock(
  resetTimes: readonly (number | null | undefined)[],
  enabled = true,
  unit: "seconds" | "ms" = "seconds",
): number {
  const [scheduledNow, setScheduledNow] = useState(() => Date.now());
  const key = useMemo(
    () => normalizeResetTimesKey(resetTimes, unit),
    [resetTimes, unit],
  );
  const timesMs = useMemo(() => parseResetTimesKey(key), [key]);
  const previousRef = useRef({ key, enabled });

  useIsomorphicLayoutEffect(() => {
    const previous = previousRef.current;
    previousRef.current = { key, enabled };
    if (previous.key !== key || (!previous.enabled && enabled)) {
      setScheduledNow(Date.now());
    }
  }, [key, enabled]);

  useEffect(() => {
    if (!enabled || timesMs.length === 0 || typeof window === "undefined") {
      return;
    }
    const isHidden = () => typeof document !== "undefined" && document.hidden;
    let timeout: number | null = null;
    const schedule = (now: number) => {
      if (timeout !== null) {
        window.clearTimeout(timeout);
        timeout = null;
      }
      if (isHidden()) return;
      const delayMs = getResetCountdownNextTickDelay(now, timesMs);
      if (delayMs !== null) {
        timeout = window.setTimeout(() => {
          setScheduledNow(Date.now());
        }, delayMs);
      }
    };
    schedule(scheduledNow);
    const onVisibilityChange = () => {
      if (isHidden()) {
        if (timeout !== null) {
          window.clearTimeout(timeout);
          timeout = null;
        }
      } else {
        const nextNow = Date.now();
        setScheduledNow(nextNow);
        schedule(nextNow);
      }
    };
    const doc = typeof document === "undefined" ? null : document;
    doc?.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      if (timeout !== null) {
        window.clearTimeout(timeout);
      }
      doc?.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [enabled, scheduledNow, timesMs]);

  return scheduledNow;
}
