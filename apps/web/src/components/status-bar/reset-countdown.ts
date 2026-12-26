// Adapted from stablyai/orca (src/shared/agent-usage/rate-limits/rate-limit-reset-format.ts @ 77cb0af3), MIT License, Copyright (c) 2026 Lovecast Inc.

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

export type ResetUnit = "minute" | "hour" | "day";

export function validResetAt(
  resetsAtMs: number | null | undefined,
): number | null {
  return resetsAtMs != null && Number.isFinite(new Date(resetsAtMs).getTime())
    ? resetsAtMs
    : null;
}

export function resetAtSecondsToMs(
  resetsAtSec: number | null | undefined,
): number | null {
  if (resetsAtSec == null || !Number.isFinite(resetsAtSec) || resetsAtSec <= 0)
    return null;
  return validResetAt(resetsAtSec * 1000);
}

function defaultZhUnit(value: number, unit: ResetUnit): string {
  switch (unit) {
    case "minute":
      return `${value}分钟`;
    case "hour":
      return `${value}小时`;
    case "day":
      return `${value}天`;
  }
}

/**
 * Floor remaining duration to whole Chinese units (`4小时 56分钟`, `4天`, `4天 3小时`, `47分钟`);
 * values under 1 minute or non-positive return `即将重置`.
 */
export function formatResetDuration(
  ms: number,
  formatUnit: (value: number, unit: ResetUnit) => string = defaultZhUnit,
): string {
  if (!Number.isFinite(ms) || ms <= 0) return "即将重置";
  const totalMins = Math.floor(ms / MINUTE_MS);
  if (totalMins < 1) return "即将重置";
  if (totalMins < 60) return formatUnit(totalMins, "minute");
  const hours = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  if (hours >= 24) {
    const days = Math.floor(hours / 24);
    const remHours = hours % 24;
    return remHours > 0
      ? `${formatUnit(days, "day")} ${formatUnit(remHours, "hour")}`
      : formatUnit(days, "day");
  }
  return mins > 0
    ? `${formatUnit(hours, "hour")} ${formatUnit(mins, "minute")}`
    : formatUnit(hours, "hour");
}

/** Compact Chinese label for a Unix-second `resetsAt` timestamp (e.g. `4小时 56分钟`, `4天`, `即将重置`). */
export function formatResetCountdownFromSeconds(
  resetsAtSec: number | null | undefined,
  nowMs: number,
  options?: { compactDays?: boolean | undefined },
): string | null {
  const targetMs = resetAtSecondsToMs(resetsAtSec);
  if (targetMs === null) return null;
  const remainingMs = targetMs - nowMs;
  if (options?.compactDays && remainingMs >= DAY_MS) {
    const days = Math.floor(remainingMs / DAY_MS);
    return `${days}天`;
  }
  return formatResetDuration(remainingMs);
}

/** Full Chinese countdown copy (`4小时 56分钟后重置` / `即将重置`) for tooltips and detail cards. */
export function formatResetCountdown(ms: number): string {
  const duration = formatResetDuration(ms);
  return duration === "即将重置" ? "即将重置" : `${duration}后重置`;
}

/**
 * Schedule a single wakeup just past the next floored minute/hour label boundary
 * across all future reset timestamps (ms), avoiding per-second polling.
 */
export function getResetCountdownNextTickDelay(
  nowMs: number,
  resetTimesMs: readonly number[],
): number | null {
  let nextDelay: number | null = null;
  for (const resetAt of resetTimesMs) {
    if (!Number.isFinite(resetAt) || resetAt <= nowMs) {
      continue;
    }
    const remainingMs = resetAt - nowMs;
    const tickUnitMs = remainingMs >= DAY_MS ? HOUR_MS : MINUTE_MS;
    // +1ms so the timer fires just past the floored boundary the displayed label changes on.
    const delayMs = (remainingMs % tickUnitMs) + 1;
    nextDelay = nextDelay === null ? delayMs : Math.min(nextDelay, delayMs);
  }
  return nextDelay;
}

export function getResetCountdownNextTickDelayFromSeconds(
  nowMs: number,
  resetTimesSec: readonly (number | null | undefined)[],
): number | null {
  const timesMs: number[] = [];
  for (const sec of resetTimesSec) {
    const ms = resetAtSecondsToMs(sec);
    if (ms !== null) timesMs.push(ms);
  }
  return getResetCountdownNextTickDelay(nowMs, timesMs);
}
