// Adapted from zhengxinlan1995-code/Atelier-Canvas@7119127ddabfbdb87dcce78c0bacb833fa6b9521 (MIT License, Copyright (c) 2026 桥豆麻衣酱工作室).
export const CANVAS_AGENT_VIEWPORT_COALESCE_MS = 100;

export function createAgentViewportFlight<T>({
  start,
  isInteracting,
  isEnabled,
  setTimer,
  clearTimer,
  coalesceMs = CANVAS_AGENT_VIEWPORT_COALESCE_MS,
}: {
  start: (target: T) => void;
  isInteracting: () => boolean;
  isEnabled: () => boolean;
  setTimer: (callback: () => void, delayMs: number) => number;
  clearTimer: (id: number) => void;
  coalesceMs?: number;
}) {
  let pending: { target: T } | undefined;
  let timer: number | undefined;
  const flush = () => {
    timer = undefined;
    if (!isEnabled()) pending = undefined;
    if (!pending) return;
    if (isInteracting()) {
      timer = setTimer(flush, coalesceMs);
      return;
    }
    const { target } = pending;
    pending = undefined;
    start(target);
  };
  return {
    schedule(target: T) {
      if (!isEnabled()) return;
      pending = { target };
      timer ??= setTimer(flush, coalesceMs);
    },
    cancel() {
      if (timer !== undefined) clearTimer(timer);
      timer = undefined;
      pending = undefined;
    },
  };
}
