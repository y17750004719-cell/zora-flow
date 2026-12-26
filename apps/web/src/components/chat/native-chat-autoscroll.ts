// Adapted from stablyai/orca (native-chat module @ 6c9fe0e2), MIT License, Copyright (c) 2026 Lovecast Inc.
export const NATIVE_CHAT_BOTTOM_THRESHOLD_PX = 48;
export const NATIVE_CHAT_FOLLOW_REARM_PX = 4;
export function distanceFromBottom(
  v: Pick<HTMLElement, "scrollTop" | "scrollHeight" | "clientHeight">,
) {
  return Math.max(0, v.scrollHeight - v.clientHeight - v.scrollTop);
}
export function isNearBottom(d: number, t = NATIVE_CHAT_BOTTOM_THRESHOLD_PX) {
  return d <= t;
}
export function shouldShowJumpToLatest(d: number) {
  return d > NATIVE_CHAT_BOTTOM_THRESHOLD_PX;
}
export function nextFollowingEnd(d: number, f: boolean) {
  return f || d <= NATIVE_CHAT_FOLLOW_REARM_PX;
}
export function readerGestureLeavesEnd(p: number, n: number) {
  return n < p;
}
