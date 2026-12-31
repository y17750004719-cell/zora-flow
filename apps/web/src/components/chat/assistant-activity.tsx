"use client";

import type { ThinkingBlock, ToolBlock } from "@zora/shared";
import { ChevronRight, Terminal } from "lucide-react";
import { useId } from "react";
import {
  MediaGenerationTraceRow,
  canGroupMedia,
} from "./media-generation-trace-row";
import { NativeChatMemoryPill } from "./native-chat-memory-pill";
import { NativeChatQuestionReceipt } from "./native-chat-question-receipt";
import { NativeChatReasoningRow } from "./native-chat-reasoning-row";
import { NativeChatToolLine } from "./native-chat-tool-line";
import { getToolCategory, summarizeToolRun } from "./native-chat-tool-summary";
import { resolveSkillLoadInfo } from "./skill-tool-helper";
import { StepProgress } from "./step-progress";
import { ToolBlockView } from "./tool-block-view";
import {
  TraceVisibleProvider,
  useNestedDisclosure,
  useTraceVisible,
} from "./turn-disclosure-store";
import { isGenerationTool, isPendingMedia } from "./turn-timeline-model";

export type ActivityStep = ThinkingBlock | ToolBlock;
export const canceledNotice = "已停止生成。";
const standaloneTools = new Set([
  "ask_user",
  "remember_fact",
  "forget_fact",
  "update_soul",
  "step_progress",
  "collab_agent",
]);

function groupActivitySteps(steps: ActivityStep[]) {
  const groups: (ActivityStep | ToolBlock[])[] = [];
  for (const step of steps) {
    if (
      step.type === "thinking" ||
      standaloneTools.has(step.toolName) ||
      resolveSkillLoadInfo(step)
    ) {
      groups.push(step);
    } else {
      const last = groups.at(-1);
      const previous = Array.isArray(last) ? last.at(-1) : undefined;
      if (
        Array.isArray(last) &&
        previous &&
        getToolCategory(previous) === getToolCategory(step) &&
        (!isGenerationTool(step) ||
          (canGroupMedia(previous) && canGroupMedia(step)))
      ) {
        last.push(step);
      } else {
        groups.push([step]);
      }
    }
  }
  return groups;
}

export function AssistantActivity({
  steps = [],
  running,
  accessToken,
  renderInlineMedia = true,
  segmentId = "default",
  hideSource = false,
  thinkingKey,
  activeThinking,
  activeMediaInTrace,
}: {
  steps?: ActivityStep[];
  running: boolean;
  accessToken?: string | undefined;
  renderInlineMedia?: boolean;
  segmentId?: string;
  hideSource?: boolean;
  thinkingKey?: ((block: ThinkingBlock) => string) | undefined;
  activeThinking?: ThinkingBlock | null;
  activeMediaInTrace?: ReadonlySet<string> | undefined;
}) {
  const groups = groupActivitySteps(steps);
  function renderToolLine(block: ToolBlock, grouped = false) {
    return (
      <NativeChatToolLine
        key={block.toolCallId}
        block={block}
        grouped={grouped}
        hideSource={hideSource}
        showPreview={getToolCategory(block) !== "search_ref"}
        {...(accessToken ? { accessToken } : {})}
      />
    );
  }
  return (
    <>
      {groups.map((group, index) => {
        if (Array.isArray(group)) {
          const first = group[0];
          if (!first) return null;
          if (isGenerationTool(first)) {
            const pending = [...group]
              .reverse()
              .find(
                (block) =>
                  activeMediaInTrace?.has(block.toolCallId) ??
                  isPendingMedia(block),
              );
            return (
              <div key={first.toolCallId}>
                <MediaGenerationTraceRow
                  first={first}
                  blocks={group}
                  pending={pending}
                  accessToken={accessToken}
                />
                {renderInlineMedia &&
                  group
                    .filter((block) => !isPendingMedia(block))
                    .map((block) => (
                      <ToolBlockView
                        key={block.toolCallId}
                        block={block}
                        showSummary={false}
                        {...(accessToken ? { accessToken } : {})}
                      />
                    ))}
              </div>
            );
          }
          return (
            <div key={first.toolCallId}>
              {group.length === 1 ? (
                renderToolLine(first)
              ) : (
                <ToolGroup
                  group={group}
                  firstCallId={first.toolCallId}
                  renderToolLine={renderToolLine}
                />
              )}
              {renderInlineMedia &&
                group
                  .filter((step) => getToolCategory(step) === "search_ref")
                  .map((step) => (
                    <ToolBlockView
                      key={step.toolCallId}
                      block={step}
                      showSummary={false}
                      {...(accessToken ? { accessToken } : {})}
                    />
                  ))}
            </div>
          );
        }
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
            isActive={
              running &&
              (activeThinking === undefined
                ? steps.at(-1) === group
                : activeThinking === group) &&
              group.durationMs === undefined
            }
            {...(group.durationMs === undefined
              ? {}
              : { durationMs: group.durationMs })}
          />
        );
      })}
    </>
  );
}

function ToolGroup({
  group,
  firstCallId,
  renderToolLine,
}: {
  group: ToolBlock[];
  firstCallId: string;
  renderToolLine: (block: ToolBlock, grouped: boolean) => React.ReactNode;
}) {
  const [expanded, setExpanded] = useNestedDisclosure(`group-${firstCallId}`);
  const summary = summarizeToolRun(group);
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
        className="flex max-w-full items-center gap-2.5 rounded-[7px] py-0.5 pr-1.5 text-left text-[14.2px] leading-normal text-zinc-700 transition-colors hover:bg-foreground/[0.05] hover:text-foreground dark:text-neutral-300"
      >
        <Terminal
          aria-hidden="true"
          className="size-4 shrink-0"
          strokeWidth={1.8}
        />
        <span>{summary.label}</span>
        {summary.failures > 0 && (
          <span className="shrink-0 text-[12.5px] text-destructive">
            {summary.failures} 次失败
          </span>
        )}
        <ChevronRight
          aria-hidden="true"
          className={`size-[15px] shrink-0 opacity-60 transition-transform duration-150 motion-reduce:transition-none ${expanded ? "rotate-90" : ""}`}
        />
      </button>
      <div
        id={id}
        aria-hidden={!expanded}
        inert={!expanded}
        hidden={!expanded}
        className="ml-[7.5px] mt-2.5 space-y-1.5 border-l border-foreground/[0.11] py-0.5 pl-[18px]"
      >
        <TraceVisibleProvider value={traceVisible && expanded}>
          {group.map((block) => renderToolLine(block, true))}
        </TraceVisibleProvider>
      </div>
    </div>
  );
}
