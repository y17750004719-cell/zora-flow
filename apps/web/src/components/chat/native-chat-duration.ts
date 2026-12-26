// Adapted from stablyai/orca (native-chat module @ 6c9fe0e2), MIT License, Copyright (c) 2026 Lovecast Inc.
export function formatNativeChatDuration(durationMs?: number) {
  if (durationMs == null || durationMs < 1000) return "不足 1 秒";
  const seconds = Math.round(durationMs / 1000);
  if (seconds < 60) return `${seconds} 秒`;
  return `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
}
