"use client";

import type { ToolBlock } from "@zora/shared";
import { ChevronRight, LoaderCircle } from "lucide-react";
import { useId } from "react";
import { useNestedDisclosure } from "./turn-disclosure-store";

export function StepProgress({
  block,
  running,
}: { block: ToolBlock; running: boolean }) {
  const id = useId();
  const [expanded, setExpanded] = useNestedDisclosure(
    `step-${block.toolCallId}`,
  );
  const steps = Array.isArray(block.output?.steps)
    ? block.output.steps.filter(
        (step): step is { content: string; status: string } =>
          !!step &&
          typeof step === "object" &&
          typeof step.content === "string" &&
          typeof step.status === "string",
      )
    : [];
  const completed = steps.filter((step) => step.status === "completed").length;
  return (
    <div className="text-xs text-muted-foreground">
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={id}
        onClick={() => setExpanded(!expanded)}
        className="flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left hover:bg-foreground/[0.05]"
      >
        <span className="font-medium text-foreground/85">
          步骤进度 · {completed}/{steps.length}
        </span>
        <ChevronRight
          className={`size-3.5 transition-transform ${expanded ? "rotate-90" : ""}`}
        />
      </button>
      <div id={id}>
        {expanded && typeof block.input?.explanation === "string" && (
          <p className="ml-2 border-l border-border/45 pl-3">
            {block.input.explanation}
          </p>
        )}
        {expanded && (
          <ol className="ml-2 space-y-1 border-l border-border/45 py-1 pl-3">
            {steps.map((step, index) => (
              <li
                key={`${index}-${step.content}`}
                className="flex items-start gap-2"
              >
                <span
                  aria-label={
                    step.status === "completed"
                      ? "已完成"
                      : step.status === "in_progress"
                        ? running
                          ? "进行中"
                          : "未完成"
                        : "待执行"
                  }
                  className="w-4 shrink-0 text-center"
                >
                  {step.status === "completed" ? (
                    "✓"
                  ) : step.status === "in_progress" && running ? (
                    <LoaderCircle className="inline size-3.5 motion-safe:animate-spin" />
                  ) : (
                    "○"
                  )}
                </span>
                <span className="break-words">{step.content}</span>
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  );
}
