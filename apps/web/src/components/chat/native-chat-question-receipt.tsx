// Adapted from stablyai/orca (native-chat prompts @ 01a1c30f), MIT License, Copyright (c) 2026 Lovecast Inc.
"use client";

import {
  type ToolBlock,
  askUserToolInputSchema,
  userQuestionAnswerItemSchema,
} from "@zora/shared";
import { Check, Copy, MessageSquareMore } from "lucide-react";
import { useState } from "react";

export function NativeChatQuestionReceipt({ block }: { block: ToolBlock }) {
  const [copied, setCopied] = useState(false);
  const input = askUserToolInputSchema.safeParse(block.input);
  const questions = input.success ? input.data.questions : [];
  const status = block.output?.status;
  const answers = Array.isArray(block.output?.answers)
    ? block.output.answers.flatMap((answer) => {
        const parsed = userQuestionAnswerItemSchema.safeParse(answer);
        return parsed.success ? [parsed.data] : [];
      })
    : [];
  const entries = questions.flatMap((question) => {
    const answer = answers.find((item) => item.questionId === question.id);
    if (!answer || answer.skipped) return [];
    const values = [
      ...answer.selectedLabels,
      ...(answer.otherText?.trim() ? [answer.otherText.trim()] : []),
    ];
    return values.length
      ? [
          {
            id: question.id,
            question: question.question.replace(/\s+/g, " ").trim(),
            answer: values.join("、"),
          },
        ]
      : [];
  });
  const text = entries
    .map((entry) =>
      questions.length === 1
        ? entry.answer
        : `${entry.question}：${entry.answer}`,
    )
    .join("\n");
  const label =
    block.status === "running"
      ? "等待你的选择…"
      : status === "canceled" ||
          (!status && block.outputSummary === "已停止生成。")
        ? "已取消"
        : status === "timeout"
          ? "等待超时"
          : status === "answered" && entries.length
            ? `已向你确认 · ${questions.length === 1 ? questions[0]?.question.replace(/\s+/g, " ").trim() : `${questions.length} 题`}`
            : status === "answered" &&
                answers.length > 0 &&
                answers.every((answer) => answer.skipped)
              ? "已跳过"
              : "已结束";
  return (
    <div className="space-y-2 [&_*]:outline-foreground/40">
      <div
        className={`flex items-center gap-2 py-1 text-xs text-foreground/60 ${block.status === "running" ? "motion-safe:animate-pulse" : ""}`}
      >
        <MessageSquareMore aria-hidden="true" className="size-3.5 shrink-0" />
        <span className="truncate">{label}</span>
      </div>
      {status === "answered" && entries.length > 0 && (
        <div className="group/question-reply flex w-full flex-row-reverse items-center gap-1 pl-10">
          <div
            data-message-role="user"
            className="inline-block max-w-full cursor-text select-text rounded-xl bg-muted px-3 py-2.5 whitespace-pre-wrap break-words text-sm font-medium leading-6 text-foreground [word-break:break-word]"
          >
            <div className="space-y-2.5">
              {entries.map((entry) => (
                <div key={entry.id} className="whitespace-pre-wrap">
                  {questions.length > 1 && (
                    <span className="text-foreground/60">
                      {entry.question}：
                    </span>
                  )}
                  {entry.answer}
                </div>
              ))}
            </div>
          </div>
          <button
            type="button"
            aria-label={copied ? "已复制" : "复制用户消息"}
            title={copied ? "已复制" : "复制"}
            className="rounded p-1 text-muted-foreground opacity-0 transition-opacity hover:bg-foreground/[0.08] group-hover/question-reply:opacity-100 focus:opacity-100"
            onClick={() => {
              void navigator.clipboard.writeText(text);
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1500);
            }}
          >
            {copied ? (
              <Check className="size-3.5" />
            ) : (
              <Copy className="size-3.5" />
            )}
          </button>
        </div>
      )}
    </div>
  );
}
