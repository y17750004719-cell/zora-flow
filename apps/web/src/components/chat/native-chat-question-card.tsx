// Adapted from stablyai/orca (native-chat prompts @ 01a1c30f), MIT License, Copyright (c) 2026 Lovecast Inc.
"use client";

import type { UserQuestionAnswerItem, UserQuestionRequest } from "@zora/shared";
import { Check, ChevronDown, Pencil, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

type Draft = { selected: number[]; text: string; typed: boolean };

export function NativeChatQuestionCard({
  request,
  connected,
  onAnswer,
  onCollapsedChange,
}: {
  request: UserQuestionRequest;
  connected: boolean;
  onCollapsedChange?: (collapsed: boolean) => void;
  onAnswer: (
    action: "submit" | "cancel",
    answers?: UserQuestionAnswerItem[],
  ) => Promise<void>;
}) {
  const [index, setIndex] = useState(0);
  const [drafts, setDrafts] = useState<Draft[]>(() =>
    request.questions.map(() => ({ selected: [], text: "", typed: false })),
  );
  const [collapsed, setCollapsed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latch = useRef(false);
  const root = useRef<HTMLElement>(null);
  const paneShortcut = useRef<(event: KeyboardEvent) => void>(() => {});
  useEffect(() => {
    const listener = (event: KeyboardEvent) => paneShortcut.current(event);
    document.addEventListener("keydown", listener);
    return () => document.removeEventListener("keydown", listener);
  }, []);
  const current = request.questions[index];
  const draft = drafts[index];
  // biome-ignore lint/correctness/useExhaustiveDependencies: restore focus when the question step changes.
  useEffect(() => {
    if (!collapsed) {
      const field =
        root.current?.querySelector<HTMLTextAreaElement>("textarea");
      if (request.questions[index]?.options.length === 0 && field)
        field.focus();
      else root.current?.focus();
    }
  }, [collapsed, index]);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  if (!current || !draft) return null;
  const cancelTimer = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  const answered = (item: Draft) =>
    item.selected.length > 0 || (item.typed && item.text.trim().length > 0);
  const finish = async (action: "submit" | "cancel", values = drafts) => {
    if (latch.current) return;
    cancelTimer();
    latch.current = true;
    setBusy(true);
    setError("");
    try {
      const answers = request.questions.map((question, i) => ({
        questionId: question.id,
        selectedLabels: (values[i]?.selected ?? [])
          .map((choice) => question.options[choice]?.label)
          .filter((label): label is string => Boolean(label)),
        ...(values[i]?.typed && values[i]?.text.trim()
          ? { otherText: values[i].text.trim() }
          : {}),
        ...(!values[i] || !answered(values[i]) ? { skipped: true } : {}),
      }));
      await onAnswer(action, action === "submit" ? answers : undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : "提交失败，请重试");
    } finally {
      latch.current = false;
      setBusy(false);
    }
  };
  const advance = (values = drafts, fromKeyboard = false) => {
    cancelTimer();
    if (current.required && !answered(values[index] ?? draft)) return;
    if (index < request.questions.length - 1) {
      setIndex(index + 1);
      return;
    }
    const missing = request.questions.findIndex(
      (item, i) =>
        item.required &&
        !answered(values[i] ?? { selected: [], text: "", typed: false }),
    );
    if (missing >= 0) {
      setIndex(missing);
      return;
    }
    if (!values.some(answered)) {
      if (!fromKeyboard) void finish("submit", values);
      return;
    }
    void finish("submit", values);
  };
  const select = (choice: number) => {
    if (busy) return;
    cancelTimer();
    const selected = draft.selected.includes(choice)
      ? draft.selected.filter((item) => item !== choice)
      : current.multiSelect
        ? [...draft.selected, choice].sort((a, b) => a - b)
        : [choice];
    const next = drafts.map((item, i) =>
      i === index
        ? { ...item, selected, typed: current.multiSelect ? item.typed : false }
        : item,
    );
    setDrafts(next);
    if (!current.multiSelect && selected.length)
      timer.current = setTimeout(() => advance(next), 200);
  };
  paneShortcut.current = (event) => {
    const card = root.current;
    const target = event.target;
    if (
      collapsed ||
      busy ||
      !card ||
      !(target instanceof Element) ||
      card.contains(target) ||
      !card.closest("[data-native-chat-root]")?.contains(target) ||
      target.closest(
        'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [data-queued-message-editor]',
      ) ||
      event.defaultPrevented ||
      event.isComposing ||
      event.repeat ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      !/^[1-9]$/.test(event.key)
    )
      return;
    const choice = Number(event.key) - 1;
    if (choice < current.options.length) {
      event.preventDefault();
      select(choice);
    }
  };
  const onKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if (
      event.nativeEvent.isComposing ||
      busy ||
      event.repeat ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey
    )
      return;
    if (event.key === "Escape") {
      event.preventDefault();
      cancelTimer();
      setCollapsed(true);
      onCollapsedChange?.(true);
      return;
    }
    const target = event.target as HTMLElement;
    const editing =
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      target.isContentEditable;
    if (editing && event.key !== "ArrowUp" && event.key !== "ArrowDown") {
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        advance(drafts, true);
      }
      return;
    }
    if (/^[1-9]$/.test(event.key)) {
      const choice = Number(event.key) - 1;
      if (choice < current.options.length) {
        event.preventDefault();
        select(choice);
      }
    } else if (event.key === "ArrowLeft" && index > 0) {
      event.preventDefault();
      cancelTimer();
      setIndex(index - 1);
    } else if (
      event.key === "ArrowRight" &&
      index < request.questions.length - 1
    ) {
      event.preventDefault();
      cancelTimer();
      setIndex(index + 1);
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (
        target instanceof HTMLTextAreaElement &&
        (target.selectionStart !== target.selectionEnd ||
          target.selectionStart !==
            (event.key === "ArrowUp" ? 0 : target.value.length))
      )
        return;
      const controls = Array.from(
        root.current?.querySelectorAll<HTMLElement>(
          "[data-question-control]",
        ) ?? [],
      );
      const pos = controls.indexOf(target);
      if (controls.length) {
        event.preventDefault();
        controls[
          (pos + (event.key === "ArrowDown" ? 1 : controls.length - 1)) %
            controls.length
        ]?.focus();
      }
    } else if (
      event.key === "Enter" &&
      (target === root.current || target.hasAttribute("data-question-control"))
    ) {
      event.preventDefault();
      advance(drafts, true);
    }
  };
  if (collapsed)
    return (
      <div className="mx-3 mb-2 flex items-center rounded-lg border border-foreground/15 bg-foreground/[0.03] px-3 py-2 text-sm [&_*]:outline-foreground/40">
        <button
          type="button"
          className="flex-1 text-left"
          onClick={() => {
            setCollapsed(false);
            onCollapsedChange?.(false);
          }}
        >
          等待你的选择… 展开
        </button>
        <button
          type="button"
          aria-label="取消提问"
          disabled={busy}
          onClick={() => void finish("cancel")}
          className="rounded p-1 hover:bg-foreground/[0.06] focus-visible:outline focus-visible:outline-foreground/40"
        >
          <X aria-hidden="true" className="size-4" />
        </button>
      </div>
    );
  return (
    <section
      ref={root}
      aria-label={
        request.questions.length > 1
          ? `${current.question}，${index + 1} / ${request.questions.length}`
          : current.question
      }
      aria-busy={busy}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      className="mx-3 mb-2 rounded-xl border border-foreground/15 bg-background p-3 text-sm text-foreground outline-none outline-foreground/40 [&_*]:outline-foreground/40"
    >
      <div className="mb-2 flex items-center gap-2">
        <strong className="min-w-0 flex-1">
          {current.header ||
            (request.questions.length === 1 ? current.question : "请选择")}
          {request.questions.length > 1
            ? ` ${index + 1} / ${request.questions.length}`
            : ""}
        </strong>
        <button
          type="button"
          aria-label="折叠"
          className="rounded p-1 hover:bg-foreground/[0.06] focus-visible:outline focus-visible:outline-foreground/40"
          onClick={() => {
            cancelTimer();
            setCollapsed(true);
            onCollapsedChange?.(true);
          }}
        >
          <ChevronDown aria-hidden="true" className="size-4" />
        </button>
        <button
          type="button"
          aria-label="取消提问"
          disabled={busy}
          onClick={() => void finish("cancel")}
          className="rounded p-1 hover:bg-foreground/[0.06] focus-visible:outline focus-visible:outline-foreground/40"
        >
          <X aria-hidden="true" className="size-4" />
        </button>
      </div>
      <div className="max-h-[40vh] overflow-y-auto">
        {(request.questions.length > 1 || current.header) && (
          <p className="mb-2 whitespace-pre-wrap">{current.question}</p>
        )}
        <div className="space-y-1">
          {current.options.map((option, i) => {
            const shown = option.label.replace(
              /\s*(?:\((?:recommended|推荐)\)|（推荐）)\s*$/i,
              "",
            );
            const recommended = option.recommended || shown !== option.label;
            const selected = draft.selected.includes(i);
            return (
              <button
                key={option.id ?? option.label}
                type="button"
                data-question-control
                aria-pressed={selected}
                disabled={busy}
                onClick={() => select(i)}
                onKeyDown={(event) => {
                  if (
                    event.key !== "Enter" ||
                    event.nativeEvent.isComposing ||
                    event.repeat ||
                    event.ctrlKey ||
                    event.metaKey ||
                    event.altKey ||
                    event.shiftKey
                  )
                    return;
                  event.preventDefault();
                  event.stopPropagation();
                  if (selected) advance(drafts, true);
                  else select(i);
                }}
                className={`flex w-full items-start gap-2 rounded-md border border-transparent px-2 py-2 text-left hover:bg-foreground/[0.05] focus-visible:outline focus-visible:outline-1 focus-visible:outline-foreground/40 ${selected ? "bg-foreground/[0.08]" : ""}`}
              >
                <span
                  aria-hidden="true"
                  className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center border border-foreground/50 ${current.multiSelect ? "rounded" : "rounded-full"} ${selected ? "border-foreground bg-foreground text-background" : ""}`}
                >
                  {selected &&
                    (current.multiSelect ? (
                      <Check className="size-3" strokeWidth={3} />
                    ) : (
                      <span className="size-1.5 rounded-full bg-background" />
                    ))}
                </span>
                <span className="min-w-0 flex-1">
                  <span>{shown || option.label}</span>
                  {recommended && (
                    <span className="ml-2 rounded bg-foreground/10 px-1.5 py-0.5 text-xs">
                      推荐
                    </span>
                  )}
                  {option.description && (
                    <span className="block text-xs text-foreground/60">
                      {option.description}
                    </span>
                  )}
                </span>
                <span aria-hidden="true" className="text-xs text-foreground/50">
                  {i + 1}
                </span>
              </button>
            );
          })}
        </div>
      </div>
      {!connected && (
        <p className="mt-2 text-xs text-foreground/60">
          连接恢复中，提交将自动重试
        </p>
      )}
      {error && (
        <p role="alert" className="mt-2 text-xs text-foreground">
          {error}
        </p>
      )}
      <div className="mt-2 flex flex-wrap items-end justify-end gap-2">
        {current.allowOther && (
          <label
            className={`flex min-w-0 flex-1 items-center gap-2 rounded-md border border-foreground/15 bg-foreground/[0.03] px-2 focus-within:border-foreground/40 ${request.questions.length > 1 || current.options.length === 0 ? "basis-full" : ""}`}
          >
            <Pencil
              aria-hidden="true"
              className="size-4 shrink-0 text-foreground/60"
            />
            <textarea
              data-question-control
              aria-label="其他答案"
              rows={1}
              maxLength={2000}
              value={draft.text}
              placeholder={current.placeholder || "输入其他答案"}
              disabled={busy}
              onChange={(event) => {
                cancelTimer();
                const text = event.target.value;
                setDrafts(
                  drafts.map((item, i) =>
                    i === index
                      ? {
                          ...item,
                          text,
                          typed: Boolean(text.trim()),
                          selected:
                            text.trim() && !current.multiSelect
                              ? []
                              : item.selected,
                        }
                      : item,
                  ),
                );
              }}
              className="min-w-0 w-full resize-y bg-transparent py-2 outline-none"
            />
          </label>
        )}
        {index > 0 && (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              cancelTimer();
              setIndex(index - 1);
            }}
            className="rounded-md px-3 py-1.5 hover:bg-foreground/5 focus-visible:outline focus-visible:outline-1 focus-visible:outline-foreground/40"
          >
            上一步
          </button>
        )}
        <button
          type="button"
          disabled={busy || (current.required && !answered(draft))}
          onClick={() => advance()}
          className={`rounded-md border px-3 py-1.5 focus-visible:outline focus-visible:outline-1 focus-visible:outline-foreground/40 disabled:opacity-40 ${answered(draft) ? "border-foreground bg-foreground text-background" : "border-foreground/20 bg-transparent text-foreground"}`}
        >
          {index < request.questions.length - 1
            ? answered(draft)
              ? "下一步"
              : "跳过"
            : drafts.some(answered)
              ? answered(draft)
                ? "提交"
                : "跳过并提交"
              : "跳过"}
        </button>
      </div>
    </section>
  );
}
