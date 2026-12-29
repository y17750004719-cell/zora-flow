"use client";

import {
  type ThinkingBlock,
  type ToolBlock,
  redactMediaDetailText,
} from "@zora/shared";
import { ChevronRight, ListTree, LoaderCircle } from "lucide-react";
import { useId } from "react";
import { NativeChatMemoryPill } from "./native-chat-memory-pill";
import { NativeChatQuestionReceipt } from "./native-chat-question-receipt";
import { NativeChatReasoningRow } from "./native-chat-reasoning-row";
import { NativeChatToolLine } from "./native-chat-tool-line";
import { summarizeToolRun } from "./native-chat-tool-summary";
import { resolveSkillLoadInfo } from "./skill-tool-helper";
import { StepProgress } from "./step-progress";
import { ToolBlockView } from "./tool-block-view";
import {
  TraceVisibleProvider,
  useNestedDisclosure,
  useTraceVisible,
} from "./turn-disclosure-store";

export type ActivityStep = ThinkingBlock | ToolBlock;
export const canceledNotice = "已停止生成。";
const mediaTools = [
  "generate_image",
  "generate_video",
  "image_search",
  "link_preview",
];

export function AssistantActivity({
  steps = [],
  running,
  accessToken,
  renderInlineMedia = true,
  segmentId = "default",
  hideSource = false,
  thinkingKey,
}: {
  steps?: ActivityStep[];
  running: boolean;
  accessToken?: string | undefined;
  renderInlineMedia?: boolean;
  segmentId?: string;
  hideSource?: boolean;
  thinkingKey?: ((block: ThinkingBlock) => string) | undefined;
}) {
  const groups: (ThinkingBlock | ToolBlock | ToolBlock[])[] = [];
  for (const step of steps) {
    if (step.type === "thinking") groups.push(step);
    else if (
      resolveSkillLoadInfo(step) ||
      [
        "ask_user",
        "remember_fact",
        "forget_fact",
        "update_soul",
        "step_progress",
        "collab_agent",
      ].includes(step.toolName)
    )
      groups.push(step);
    else {
      const last = groups.at(-1);
      if (Array.isArray(last)) last.push(step);
      else groups.push([step]);
    }
  }
  return (
    <>
      {groups.map((group, index) => {
        if (!Array.isArray(group)) {
          if (group.type === "tool" && group.toolName === "step_progress")
            return (
              <StepProgress
                key={group.toolCallId}
                block={group}
                running={running}
              />
            );
          if (
            group.type === "tool" &&
            (group.toolName === "collab_agent" || resolveSkillLoadInfo(group))
          )
            return (
              <NativeChatToolLine
                key={group.toolCallId}
                block={group}
                hideSource={hideSource}
              />
            );
          if (group.type === "tool" && group.toolName !== "ask_user")
            return (
              <NativeChatMemoryPill
                key={group.toolCallId}
                block={group}
                accessToken={accessToken}
              />
            );
          if (group.type === "tool")
            return (
              <NativeChatQuestionReceipt key={group.toolCallId} block={group} />
            );
          return (
            <NativeChatReasoningRow
              // biome-ignore lint/suspicious/noArrayIndexKey: stream order is stable.
              key={`thinking-${index}`}
              disclosureKey={
                thinkingKey?.(group) ??
                (group.startedAt === undefined
                  ? `${segmentId}-thinking-${index}`
                  : `thinking-${group.startedAt}`)
              }
              text={group.thinking}
              {...(group.durationMs === undefined
                ? {}
                : { durationMs: group.durationMs })}
            />
          );
        }
        return (
          <ToolGroup
            key={group[0]?.toolCallId}
            group={group}
            accessToken={accessToken}
            renderInlineMedia={renderInlineMedia}
            hideSource={hideSource}
          />
        );
      })}
    </>
  );
}

function ToolGroup({
  group,
  accessToken,
  renderInlineMedia,
  hideSource,
}: {
  group: ToolBlock[];
  accessToken?: string | undefined;
  renderInlineMedia: boolean;
  hideSource: boolean;
}) {
  const [expanded, setExpanded] = useNestedDisclosure(
    `group-${group[0]?.toolCallId}`,
  );
  const summary = summarizeToolRun(group);
  const safeDetail = redactMediaDetailText(summary.detail).replace(
    /\/(?:Users|home|Volumes|private|tmp)\/[^\s]*/g,
    "[已隐藏]",
  );
  const id = useId();
  const traceVisible = useTraceVisible();
  return (
    <div>
      <button
        type="button"
        aria-label={`${summary.label}${summary.failures ? ` ${summary.failures} 次失败` : ""}`}
        aria-expanded={expanded}
        aria-controls={id}
        onClick={() => setExpanded(!expanded)}
        className="group/tool-run flex w-full min-w-0 items-center gap-2 rounded-md px-1.5 py-1 text-left text-xs transition-colors hover:bg-foreground/[0.05]"
      >
        {group.some(
          (step) =>
            step.status === "running" || step.output?.jobPending === true,
        ) ? (
          <LoaderCircle className="size-3.5 shrink-0 text-muted-foreground motion-safe:animate-spin" />
        ) : (
          <ListTree className="size-3.5 shrink-0 text-muted-foreground" />
        )}
        <span className="shrink-0 font-medium text-foreground/90">
          {summary.label}
        </span>
        <span className="min-w-0 flex-1 truncate text-muted-foreground">
          {safeDetail}
        </span>
        {summary.source && !hideSource && (
          <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
            {summary.source}
          </span>
        )}
        {summary.failures > 0 && (
          <span className="shrink-0 font-medium text-destructive">
            {summary.failures} 次失败
          </span>
        )}
        <ChevronRight
          className={`size-3.5 shrink-0 text-muted-foreground/70 transition-transform duration-150 motion-reduce:transition-none ${expanded ? "rotate-90" : ""}`}
        />
      </button>
      <div
        className={`grid transition-[grid-template-rows,opacity] duration-150 ease-out motion-reduce:transition-none ${expanded ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"}`}
      >
        <div className="overflow-hidden">
          <div
            id={id}
            aria-hidden={!expanded}
            inert={!expanded}
            className="ml-2 mt-1 space-y-0.5 border-l border-border/45 pl-3"
          >
            <TraceVisibleProvider value={traceVisible && expanded}>
              {group.map((step) => (
                <NativeChatToolLine
                  key={step.toolCallId}
                  block={step}
                  hideSource={hideSource}
                  showPreview={!mediaTools.includes(step.toolName)}
                  {...(accessToken ? { accessToken } : {})}
                />
              ))}
            </TraceVisibleProvider>
          </div>
        </div>
      </div>
      {renderInlineMedia &&
        group
          .filter((step) => mediaTools.includes(step.toolName))
          .map((step) => (
            <div key={`preview-${step.toolCallId}`} className="mt-2">
              <ToolBlockView
                block={step}
                showSummary={false}
                {...(accessToken ? { accessToken } : {})}
              />
            </div>
          ))}
    </div>
  );
}
