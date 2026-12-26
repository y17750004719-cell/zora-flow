import {
  type AgentRunnerRateLimits,
  agentRunnerRateLimitsSchema,
} from "@zora/shared";

type Window = NonNullable<AgentRunnerRateLimits["primary"]>;
type Snapshot = Partial<
  Omit<AgentRunnerRateLimits, "primary" | "secondary">
> & {
  primary?: Partial<Window> | null;
  secondary?: Partial<Window> | null;
};

function present<T extends object>(value?: T | null): Partial<T> {
  return Object.fromEntries(
    Object.entries(value ?? {}).filter(([, field]) => field != null),
  ) as Partial<T>;
}

function mergeWindow(previous: Window | null, next?: Partial<Window> | null) {
  const window = {
    windowDurationMins: null,
    resetsAt: null,
    ...previous,
    ...present(next),
  };
  return window.usedPercent == null ? null : window;
}

export class CodexRateLimits {
  snapshot: AgentRunnerRateLimits | null = null;

  update(next: Snapshot, replace = false) {
    const previous = replace ? null : this.snapshot;
    const result = agentRunnerRateLimitsSchema.safeParse({
      ordinaryUsageAllowed: null,
      planType: null,
      spendControlReached: null,
      rateLimitReachedType: null,
      ...previous,
      ...present(next),
      primary: mergeWindow(previous?.primary ?? null, next.primary),
      secondary: mergeWindow(previous?.secondary ?? null, next.secondary),
      updatedAt: new Date().toISOString(),
    });
    if (result.success) this.snapshot = result.data;
    return this.snapshot;
  }
}

export function formatCodexRateLimitError(
  errorInfo: unknown,
  snapshot: AgentRunnerRateLimits | null,
) {
  if (
    typeof errorInfo !== "string" ||
    ![
      "usageLimitExceeded",
      "rateLimitExceeded",
      "sessionBudgetExceeded",
      "apiKeySpendLimitExceeded",
    ].includes(errorInfo)
  )
    return undefined;
  const formatWindow = (label: string, window: Window | null | undefined) => {
    if (!window) return "";
    const reset =
      window.resetsAt == null
        ? "预计重置时间未知"
        : `预计于 ${new Date(window.resetsAt * 1000).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })}（北京时间）重置`;
    return `${label}额度已用 ${window.usedPercent}%，${reset}。`;
  };
  return `Codex 已达到用量限制。${formatWindow("5 小时", snapshot?.primary)}${formatWindow("7 天", snapshot?.secondary)}可切回 Zora 内置继续对话。`;
}
