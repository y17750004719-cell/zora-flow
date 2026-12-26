"use client";

import type {
  AgentRunnerRateLimitWindow,
  AgentRunnerRateLimits,
} from "@zora/shared";

function RateLimitWindow({ window }: { window: AgentRunnerRateLimitWindow }) {
  const minutes = window.windowDurationMins;
  const label = !minutes
    ? "额度窗口"
    : minutes % 1440 === 0
      ? `${minutes / 1440} 天额度窗口`
      : minutes % 60 === 0
        ? `${minutes / 60} 小时额度窗口`
        : `${minutes} 分钟额度窗口`;
  const reset =
    window.resetsAt === null ? null : new Date(window.resetsAt * 1000);
  const color =
    window.usedPercent >= 95
      ? "[&::-webkit-progress-value]:bg-destructive [&::-moz-progress-bar]:bg-destructive"
      : window.usedPercent >= 75
        ? "[&::-webkit-progress-value]:bg-amber-600 [&::-moz-progress-bar]:bg-amber-600 dark:[&::-webkit-progress-value]:bg-amber-400 dark:[&::-moz-progress-bar]:bg-amber-400"
        : "[&::-webkit-progress-value]:bg-primary [&::-moz-progress-bar]:bg-primary";
  return (
    <div className="space-y-1">
      <div className="flex justify-between gap-2">
        <span>{label}</span>
        <span>{window.usedPercent}%</span>
      </div>
      <progress
        aria-label={label}
        max={100}
        value={window.usedPercent}
        className={`block h-2 w-full appearance-none overflow-hidden rounded-full [&::-webkit-progress-bar]:bg-muted ${color}`}
      />
      {reset && (
        <p className="text-muted-foreground">
          {reset.toDateString() === new Date().toDateString()
            ? "今日"
            : reset.toLocaleDateString("zh-CN", {
                month: "long",
                day: "numeric",
              })}{" "}
          {reset.toLocaleTimeString("zh-CN", {
            hour: "2-digit",
            minute: "2-digit",
            hourCycle: "h23",
          })}{" "}
          重置
        </p>
      )}
    </div>
  );
}

/** @deprecated Replaced by Agent Center and Provider Accounts settings. */
export function CodexRateLimitPanel({
  limits,
  refreshing,
  onRefresh,
}: {
  limits: AgentRunnerRateLimits | null;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  const unavailable = !limits?.primary && !limits?.secondary;
  return (
    <section
      aria-label="Codex 额度"
      className="space-y-3 rounded-lg border border-border p-3 text-sm"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h3 className="font-medium">Codex 额度</h3>
          {limits?.planType && (
            <span className="rounded-full bg-muted px-2 py-0.5 capitalize">
              {limits.planType}
            </span>
          )}
        </div>
        <button
          type="button"
          disabled={refreshing}
          onClick={onRefresh}
          className="rounded px-2 py-1 hover:bg-muted disabled:opacity-50"
        >
          {refreshing ? "正在刷新" : "刷新额度"}
        </button>
      </div>
      {limits?.spendControlReached || limits?.ordinaryUsageAllowed === false ? (
        <output className="text-destructive">
          {limits.spendControlReached ? "已达到支出上限" : "常规额度暂不可用"}
        </output>
      ) : limits?.ordinaryUsageAllowed === true ? (
        <output>常规额度可用</output>
      ) : null}
      {unavailable && (
        <p className="text-muted-foreground">
          当前账号无订阅窗口统计或暂不可用。
        </p>
      )}
      {limits?.primary && <RateLimitWindow window={limits.primary} />}
      {limits?.secondary && <RateLimitWindow window={limits.secondary} />}
      {limits && (
        <p className="text-muted-foreground">
          上次刷新 {new Date(limits.updatedAt).toLocaleString("zh-CN")}
        </p>
      )}
    </section>
  );
}
