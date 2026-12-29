// Adapted from stablyai/orca (native-chat module @ 6c9fe0e2), MIT License, Copyright (c) 2026 Lovecast Inc.
import { useEffect, useState } from "react";
import { formatNativeChatDuration } from "./native-chat-duration";
export function NativeChatTurnStatus({
  startedAt,
  durationMs,
  status = "done",
  showPrefix = true,
}: {
  startedAt?: number;
  durationMs?: number;
  status?: "running" | "done" | "failed" | "canceled";
  showPrefix?: boolean;
}) {
  const [initialStart] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (status !== "running") return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [status]);
  const duration =
    durationMs ??
    (status !== "running"
      ? undefined
      : Math.max(0, now - (startedAt ?? initialStart)));
  const prefix =
    status === "canceled"
      ? "已停止 · "
      : status === "failed"
        ? "已中断 · "
        : status === "running"
          ? "已工作 "
          : "工作了 ";
  return (
    <span className="text-xs tabular-nums text-muted-foreground">
      {showPrefix ? prefix : " · "}
      {duration === undefined
        ? ""
        : status === "running" && duration < 1000
          ? "0 秒"
          : formatNativeChatDuration(duration)}
    </span>
  );
}
