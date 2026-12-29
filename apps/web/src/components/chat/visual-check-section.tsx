"use client";
import { redactMediaDetailText, visualCheckSummarySchema } from "@zora/shared";

export function VisualCheckSection({ value }: { value: unknown }) {
  const result = visualCheckSummarySchema.safeParse(value);
  if (!result.success) return null;
  const check = result.data;
  const reason = check.skipReason?.startsWith("vision_unsupported")
    ? "当前模型不支持视觉核对"
    : check.skipReason === "job_pending"
      ? "后台异步出图，暂未自动核对"
      : check.skipReason === "timeout"
        ? "核对超时，请直接查看成图"
        : "暂未能自动核对，请人工确认";
  const title =
    check.status === "skipped"
      ? "待核对"
      : check.verdict === "pass"
        ? "已核对"
        : check.objectiveIssues.length
          ? `发现 ${check.objectiveIssues.length} 项待关注`
          : "待关注";
  const clean = (text: string) =>
    redactMediaDetailText(text).replace(
      /\/(?:Users|home|Volumes|private|tmp)\/[^\s]*/g,
      "[已隐藏]",
    );
  return (
    <details className="min-w-0 text-xs text-muted-foreground">
      <summary className="cursor-pointer rounded py-1 hover:bg-foreground/[0.05]">
        视觉核验 · {title}
      </summary>
      {check.status === "skipped" ? (
        <p>{reason}</p>
      ) : (
        <div className="space-y-1 break-words [overflow-wrap:anywhere]">
          {check.inspectedRefCount != null && (
            <p>已核对参考图 {check.inspectedRefCount} 张</p>
          )}
          {(
            [
              ["已达标", check.passedChecks],
              ["待关注", check.objectiveIssues],
              ["可选调整", check.suggestedTweaks],
            ] as const
          ).map(
            ([label, items]) =>
              items.length > 0 && (
                <div key={label}>
                  <span>{label}</span>
                  {items.map((item, index) => (
                    <p key={`${index}-${item}`}>{clean(item)}</p>
                  ))}
                </div>
              ),
          )}
        </div>
      )}
    </details>
  );
}
