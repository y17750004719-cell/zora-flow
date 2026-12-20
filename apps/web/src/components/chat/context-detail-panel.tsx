"use client";

import type {
  ContextBreakdown,
  ContextStatus,
  SessionStats,
} from "@zora/shared";
import type { ReactNode } from "react";

const breakdownItems = [
  { key: "system", label: "系统提示词", color: "bg-sky-500" },
  { key: "tools", label: "工具定义", color: "bg-amber-500" },
  { key: "messages", label: "对话消息", color: "bg-emerald-500" },
  { key: "temporary", label: "临时内容", color: "bg-rose-500" },
  { key: "summary", label: "摘要", color: "bg-violet-500" },
] as const;
const breakdownDescriptions = {
  system: "本次请求的完整系统提示词，包括已注入的技能与指令。",
  tools: "模型本次可调用的工具及参数定义。",
  messages: "保留的对话与工具结果，包括历史图片引用，不含摘要。",
  temporary: "当前附件和本轮主动读取的图片；本轮结束后移出上下文。",
  summary: "替代较早历史的摘要，已单独计入总量。",
};

export function ContextDetailPanel({
  status,
  stats,
}: { status?: ContextStatus | undefined; stats?: SessionStats | undefined }) {
  return (
    <div className="space-y-4">
      <section aria-label="上下文占用">
        <h3 className="mb-2 font-medium">上下文已用</h3>
        <Occupancy status={status} />
      </section>
      <section aria-label="上下文构成" className="border-t border-border pt-4">
        <h3 className="mb-3 font-medium">上下文构成</h3>
        <Breakdown breakdown={status?.breakdown} />
      </section>
      <section aria-label="累计用量" className="border-t border-border pt-4">
        <h3 className="mb-3 font-medium">累计用量</h3>
        <Usage stats={stats} />
      </section>
      <section aria-label="性能指标" className="border-t border-border pt-4">
        <h3 className="mb-3 font-medium">性能指标</h3>
        <Performance stats={stats} />
      </section>
    </div>
  );
}

function Occupancy({ status }: { status?: ContextStatus | undefined }) {
  if (!status)
    return (
      <div className="py-5 text-center">
        <p className="font-medium">暂无统计</p>
        <p className="mt-2 text-muted-foreground">
          发送消息后自动更新。旧对话会在下次请求时重新统计。
        </p>
      </div>
    );
  const ratio = status.capacity
    ? (status.tokens / status.capacity) * 100
    : undefined;
  const triggerRatio = status.capacity
    ? (status.inputBudget / status.capacity) * 100
    : undefined;
  const localWindow = status.userLimit !== undefined;
  const modelCapacity = localWindow ? status.modelCapacity : status.capacity;
  return (
    <>
      <div className="mb-3 flex items-baseline justify-between gap-2 tabular-nums">
        <span className="font-medium">
          约 {status.tokens.toLocaleString("en-US")} tokens
        </span>
        <span className="text-muted-foreground">
          {ratio === undefined ? "容量未知" : `${Math.round(ratio)}% 已用`}
        </span>
      </div>
      {ratio === undefined ? (
        <div aria-hidden="true" className="mb-4 h-2 rounded-full bg-muted" />
      ) : (
        <div
          role="progressbar"
          tabIndex={0}
          aria-label="上下文已用比例"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.min(100, Math.max(0, ratio))}
          aria-valuetext={`约 ${status.tokens.toLocaleString("en-US")} tokens，${Math.round(ratio)}% 已用`}
          className="mb-4 h-2 overflow-hidden rounded-full bg-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
        >
          <div
            className={`h-full rounded-full ${
              status.tokens < status.inputBudget * 0.75
                ? "bg-foreground/85"
                : status.tokens < status.inputBudget
                  ? "bg-amber-600 dark:bg-amber-400"
                  : "bg-destructive"
            }`}
            style={{ width: `${Math.min(100, Math.max(0, ratio))}%` }}
          />
        </div>
      )}
      <dl className="space-y-2">
        {localWindow && (
          <>
            <MetricRow label="本地窗口" value={formatCount(status.capacity)} />
            <MetricRow label="用户上限" value={formatCount(status.userLimit)} />
          </>
        )}
        <MetricRow
          label="模型容量"
          value={
            modelCapacity === undefined ? "未知" : formatCount(modelCapacity)
          }
        />
        <MetricRow
          label="压缩触发"
          value={`${status.inputBudget.toLocaleString("en-US")}${triggerRatio === undefined ? "" : `（${Number(triggerRatio.toFixed(1))}%）`}`}
        />
        {status.thresholdRatio !== undefined && (
          <MetricRow
            label="配置比例"
            value={`${Number((status.thresholdRatio * 100).toFixed(1))}%`}
          />
        )}
        <MetricRow
          label="数据来源"
          value={
            status.source === "provider-based" ? "实测校正的估算" : "本地估算"
          }
        />
      </dl>
      {localWindow &&
        modelCapacity !== undefined &&
        status.userLimit !== undefined &&
        status.userLimit > modelCapacity && (
          <p className="mt-3 leading-5 text-amber-700 dark:text-amber-400">
            用户上限高于模型容量，已按模型容量限制。
          </p>
        )}
      {localWindow && modelCapacity === undefined && (
        <p className="mt-3 leading-5 text-muted-foreground">
          模型容量未知；本地窗口不代表供应商实际容量。
        </p>
      )}
      {status.lastProviderUsage && (
        <div className="mt-3 border-t border-border pt-3">
          <p className="mb-2 text-muted-foreground">上次请求 · 供应商统计</p>
          <div className="flex justify-between gap-2 tabular-nums">
            <span>
              输入{" "}
              {status.lastProviderUsage.inputTokens.toLocaleString("en-US")}
            </span>
            <span>
              输出{" "}
              {status.lastProviderUsage.outputTokens.toLocaleString("en-US")}
            </span>
          </div>
        </div>
      )}
      <p className="mt-3 leading-5 text-muted-foreground">
        预计下次请求的上下文用量，不含当前草稿。接近上限时会自动整理历史内容。
      </p>
    </>
  );
}

function Breakdown({
  breakdown,
}: { breakdown?: ContextBreakdown | undefined }) {
  if (!breakdown)
    return (
      <p className="py-5 text-center font-medium">发送消息后会显示构成估算</p>
    );
  return (
    <>
      <div className="mb-3 flex items-baseline justify-between gap-2">
        <span className="font-medium">分类估算</span>
        <span className="tabular-nums">
          {breakdown.total.toLocaleString("en-US")} tokens
        </span>
      </div>
      <div
        aria-label="上下文构成比例"
        className="mb-3 flex h-2 overflow-hidden rounded-full bg-muted"
      >
        {breakdownItems.map((item) => {
          const value = breakdown[item.key];
          return value > 0 && breakdown.total > 0 ? (
            <span
              key={item.key}
              className={item.color}
              style={{ width: `${(value / breakdown.total) * 100}%` }}
            />
          ) : null;
        })}
      </div>
      <div className="space-y-2">
        {breakdownItems.map((item) => {
          const value = breakdown[item.key];
          if (item.key === "summary" && value === 0) return null;
          const percent = breakdown.total
            ? Math.round((value / breakdown.total) * 100)
            : 0;
          return (
            <details key={item.key} className="group">
              <summary className="flex cursor-pointer items-center justify-between gap-3 rounded py-1 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring">
                <span className="flex min-w-0 items-center gap-2 text-muted-foreground">
                  <span
                    className={`h-2 w-2 shrink-0 rounded-full ${item.color}`}
                  />
                  {item.label}
                </span>
                <span className="shrink-0 tabular-nums">
                  {value.toLocaleString("en-US")} · {percent}%
                </span>
              </summary>
              <p className="mt-1 pl-4 leading-5 text-muted-foreground">
                {breakdownDescriptions[item.key]}
              </p>
            </details>
          );
        })}
      </div>
      <p className="mt-3 leading-5 text-muted-foreground">
        各项由服务端独立估算。总量可能与校准后的上下文占用不同；摘要已包含在总量中。
      </p>
    </>
  );
}

function Usage({ stats }: { stats?: SessionStats | undefined }) {
  const usage = stats?.usage.usage;
  if (!usage)
    return (
      <p className="py-5 text-center font-medium">
        {stats?.usage.runCount ? "供应商尚未报告 token 用量" : "暂无统计"}
      </p>
    );
  return (
    <>
      <p className="mb-3 font-medium tabular-nums">
        {usage.totalTokens.toLocaleString("en-US")} tokens
      </p>
      <dl className="space-y-2">
        <MetricRow label="输入" value={formatCount(usage.inputTokens)} />
        <MetricRow label="输出" value={formatCount(usage.outputTokens)} />
        <MetricRow
          label="缓存读取"
          value={formatCount(usage.cachedInputTokens)}
        />
        <MetricRow
          label="缓存写入"
          value={formatCount(usage.cacheWriteInputTokens)}
        />
        <MetricRow
          label="Reasoning"
          value={formatCount(usage.reasoningOutputTokens)}
        />
        <MetricRow
          label="成功运行"
          value={formatCount(stats?.usage.runCount)}
        />
        <MetricRow
          label="有 usage 的运行"
          value={formatCount(stats?.usage.reportedRunCount)}
        />
        {(
          [
            ["main", "主 Agent"],
            ["subagent", "子 Agent"],
            ["summary", "摘要调用"],
          ] as const
        ).map(([kind, label]) => {
          const kindUsage = stats?.usage.usageByKind?.[kind];
          return kindUsage ? (
            <MetricRow
              key={kind}
              label={label}
              value={`${formatCount(kindUsage.totalTokens)} tokens`}
            />
          ) : null;
        })}
      </dl>
      {!stats?.usage.usageComplete && (
        <p className="mt-3 leading-5 text-muted-foreground">
          部分调用未报告用量，当前仅累计已知样本。
        </p>
      )}
      <p className="mt-3 leading-5 text-muted-foreground">
        成功运行内的主 Agent、子 Agent
        与摘要调用累计，不因压缩或分页减少。缓存属于输入的子集，Reasoning
        属于输出的子集。
      </p>
      {!stats?.usage.cacheUsageComplete && (
        <p className="mt-3 leading-5 text-muted-foreground">
          部分供应商未报告缓存用量，缓存累计值可能不完整。
        </p>
      )}
    </>
  );
}

function Performance({ stats }: { stats?: SessionStats | undefined }) {
  const metrics = stats?.performance;
  if (!metrics || metrics.sampleCount === 0)
    return <p className="py-5 text-center font-medium">暂无统计样本</p>;
  const tools = Object.entries(metrics.toolLatencies).sort(
    ([, a], [, b]) => b.callCount - a.callCount,
  );
  return (
    <>
      <dl className="space-y-2">
        <MetricRow
          label="平均首文本延迟"
          value={formatMs(metrics.avgTimeToFirstToken)}
        />
        <MetricRow
          label="平均模型请求耗时"
          value={formatMs(metrics.avgLatency)}
        />
        <MetricRow
          label="可观测输出速度"
          value={formatRate(metrics.tokensPerSecond)}
        />
        <MetricRow
          label="缓存命中率"
          value={
            metrics.cacheHitRate === undefined
              ? "未知"
              : `${(metrics.cacheHitRate * 100).toFixed(1)}%`
          }
        />
        <MetricRow
          label="成功请求样本"
          value={formatCount(metrics.sampleCount)}
        />
        <MetricRow label="工具累计耗时" value={formatMs(metrics.toolTotalMs)} />
        <MetricRow
          label="工具等待时间"
          value={formatMs(metrics.toolWallTimeMs)}
        />
      </dl>
      {tools.length > 0 && (
        <div className="mt-3 border-t border-border pt-3">
          <p className="mb-2 font-medium">工具耗时</p>
          <div className="space-y-2">
            {tools.map(([name, item]) => (
              <div
                key={name}
                className="flex items-start justify-between gap-3"
              >
                <span className="min-w-0 break-all text-muted-foreground">
                  {name}
                  {item.parallel ? " · 并行" : ""}
                </span>
                <span className="shrink-0 text-right tabular-nums">
                  平均 {formatMs(item.avgMs)} · 最大 {formatMs(item.maxMs)}
                  <span className="block text-muted-foreground">
                    {item.callCount} 次
                  </span>
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
      <p className="mt-3 leading-5 text-muted-foreground">
        模型指标取最近 20 次成功请求，工具指标取最近 20
        次成功运行。输出速度按首个输出增量到请求结束的服务端观察时间计算，包含
        Reasoning；网络与网关缓冲会影响结果，单个输出块不计算速度。不含失败和取消的运行。
      </p>
    </>
  );
}

function MetricRow({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right tabular-nums">{value}</dd>
    </div>
  );
}

function formatCount(value: number | undefined) {
  return value === undefined ? "未报告" : value.toLocaleString("en-US");
}

function formatMs(value: number | undefined) {
  return value === undefined
    ? "暂无"
    : value >= 1000
      ? `${(value / 1000).toFixed(1)} s`
      : `${Math.round(value)} ms`;
}

function formatRate(value: number | undefined) {
  return value === undefined ? "暂无" : `${value.toFixed(1)} tokens/s`;
}
