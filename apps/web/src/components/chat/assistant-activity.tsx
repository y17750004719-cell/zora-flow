"use client";

import type { ActivityMeta, ThinkingBlock, ToolBlock } from "@zora/shared";
import {
  AgentActivity,
  AgentActivityContent,
  AgentActivityHeader,
  AgentActivityTitle,
} from "../ui/motif/agent-activity";
import { ThinkingBlockView } from "./thinking-block-view";
import { ToolBlockView } from "./tool-block-view";
import { isToolFailure } from "./utils";

export type ActivityStep = ThinkingBlock | ToolBlock;
export const canceledNotice = "已停止生成。";

export function AssistantActivity({
  steps = [],
  running,
  activityMeta,
  startedAt,
  label,
  accessToken,
}: {
  steps?: ActivityStep[];
  running: boolean;
  activityMeta?: ActivityMeta | undefined;
  startedAt?: number | undefined;
  label?: string | undefined;
  accessToken?: string | undefined;
}) {
  const last = steps.at(-1);
  const failures = steps.filter(
    (step) =>
      step.type === "tool" &&
      step.status === "completed" &&
      step.output?.jobPending !== true &&
      isToolFailure(step),
  ).length;
  let firstStart = Number.POSITIVE_INFINITY;
  let lastEnd = Number.NEGATIVE_INFINITY;
  for (const step of steps) {
    if (step.startedAt !== undefined) {
      firstStart = Math.min(firstStart, step.startedAt);
      if (step.durationMs !== undefined) {
        lastEnd = Math.max(lastEnd, step.startedAt + step.durationMs);
      }
    }
    if ("completedAt" in step && step.completedAt !== undefined) {
      lastEnd = Math.max(lastEnd, step.completedAt);
    }
  }
  const start = Number.isFinite(firstStart)
    ? firstStart
    : (startedAt ?? activityMeta?.startedAt);
  const duration =
    Number.isFinite(lastEnd) && start !== undefined
      ? Math.max(0, lastEnd - start)
      : activityMeta?.durationMs;
  const status =
    activityMeta?.status === "failed" || activityMeta?.status === "canceled"
      ? activityMeta.status
      : running
        ? "running"
        : "done";
  return (
    <>
      <AgentActivity
        running={running}
        startedAt={start}
        duration={duration === undefined ? undefined : duration / 1000}
        status={status}
      >
        <AgentActivityHeader>
          <AgentActivityTitle
            label={label ?? (last?.type === "tool" ? "正在调用工具" : "思考中")}
          />
          {failures > 0 && (
            <span className="text-destructive">{failures} 次失败</span>
          )}
        </AgentActivityHeader>
        {steps.length > 0 && (
          <AgentActivityContent>
            {steps.map((step, index) =>
              step.type === "thinking" ? (
                <ThinkingBlockView
                  // biome-ignore lint/suspicious/noArrayIndexKey: thinking steps keep their stream order.
                  key={`thinking-${index}`}
                  thinking={step.thinking}
                  streaming={running && index === steps.length - 1}
                  collapsible={steps.length > 1}
                  defaultOpen={!running || index === steps.length - 1}
                  startedAt={step.startedAt}
                  duration={
                    step.durationMs === undefined
                      ? undefined
                      : step.durationMs / 1000
                  }
                />
              ) : (
                <ToolBlockView
                  key={step.toolCallId}
                  block={step}
                  showPreview={false}
                  {...(accessToken ? { accessToken } : {})}
                />
              ),
            )}
          </AgentActivityContent>
        )}
      </AgentActivity>
      {steps.flatMap((step) =>
        step.type === "tool" &&
        (step.toolName === "generate_image" ||
          step.toolName === "generate_video" ||
          step.toolName === "image_search" ||
          step.toolName === "link_preview")
          ? [
              <ToolBlockView
                key={step.toolCallId}
                block={step}
                showSummary={false}
                {...(accessToken ? { accessToken } : {})}
              />,
            ]
          : [],
      )}
    </>
  );
}
