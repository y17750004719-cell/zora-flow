"use client";

import type { useOpenPencil } from "@/lib/open-pencil/open-pencil-context";
import { cn } from "@/lib/utils";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { eventIsolationProps } from "../chat-sidebar-layout";

type Editor = Pick<
  NonNullable<ReturnType<typeof useOpenPencil>>,
  | "frame"
  | "session"
  | "status"
  | "promoting"
  | "promoteStandaloneToProject"
  | "resolveRemoteConflict"
> &
  Partial<
    Pick<NonNullable<ReturnType<typeof useOpenPencil>>, "resolveRemoteDraft">
  >;

export function OpenPencilBottomChatDock({
  editor,
  busy,
  history,
  children,
}: {
  editor?: Editor | undefined;
  busy: boolean;
  history: ReactNode;
  children: ReactNode;
}) {
  const docked = Boolean(editor);
  const root = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(busy);
  const close = () => setExpanded(false);
  useEffect(() => {
    if (!docked) setExpanded(false);
    else if (busy) setExpanded(true);
  }, [busy, docked]);
  const frame = editor?.frame;
  useEffect(() => {
    if (!docked) return;
    let timer: number | undefined;
    const outside = (event: PointerEvent) => {
      if (!(event.target instanceof Element)) return;
      if (
        !root.current?.contains(event.target) &&
        !event.target.closest("[data-native-chat-portal]")
      )
        setExpanded(false);
    };
    const blur = () => {
      timer = window.setTimeout(() => {
        if (!busy && frame?.current && document.activeElement === frame.current)
          setExpanded(false);
      }, 0);
    };
    const onEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) setExpanded(false);
    };
    document.addEventListener("pointerdown", outside);
    window.addEventListener("blur", blur);
    window.addEventListener("keydown", onEscape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      window.removeEventListener("blur", blur);
      window.removeEventListener("keydown", onEscape);
      window.clearTimeout(timer);
    };
  }, [busy, docked, frame]);

  const project =
    editor?.session?.kind === "project-document" ? editor.session : undefined;
  const draft =
    editor?.session?.kind === "standalone" ? editor.session : undefined;
  const pending = project?.remoteUpdatePending;
  const title = project?.document.title;
  const isolation = eventIsolationProps();
  return (
    <div
      ref={root}
      data-native-chat-root="true"
      data-open-pencil-chat={docked ? "true" : undefined}
      className={cn(
        "native-chat-scope relative flex min-h-0 w-full flex-col",
        docked
          ? "pointer-events-auto max-w-[680px] gap-1.5"
          : "h-full flex-1 overflow-hidden",
      )}
      {...(docked ? isolation : {})}
      onKeyDown={
        docked
          ? (event) => {
              if (event.key === "Escape" && !event.defaultPrevented) close();
              isolation.onKeyDown(event);
            }
          : undefined
      }
    >
      <div
        className={cn(
          docked
            ? "grid transition-[grid-template-rows,opacity] duration-200 motion-reduce:transition-none"
            : "contents",
          docked &&
            (expanded
              ? "grid-rows-[1fr] opacity-100"
              : "grid-rows-[0fr] opacity-0"),
        )}
        inert={docked && !expanded}
      >
        <div
          aria-label={docked ? "聊天记录" : undefined}
          className={cn(
            "flex min-h-0 flex-col",
            docked &&
              "max-h-[228px] overflow-hidden rounded-xl bg-[var(--chat-canvas)] shadow-lg ring-1 ring-inset ring-foreground/[0.11]",
            !docked && "flex-1",
          )}
        >
          {history}
        </div>
      </div>
      {editor && (
        <div className="flex max-w-full flex-wrap items-center gap-1 self-center rounded-xl bg-[var(--chat-canvas)] px-2 text-xs shadow-md ring-1 ring-foreground/[0.11]">
          <span className="flex h-7 min-w-0 items-center gap-1.5">
            <span className="min-w-0 truncate" title={title}>
              {project
                ? `当前设计稿：${title}${title?.toLowerCase().endsWith(".fig") ? "" : ".fig"}`
                : editor.session?.kind === "standalone"
                  ? "独立快速模式"
                  : "正在加载设计稿…"}
            </span>
            {project && (
              <span className="shrink-0 text-muted-foreground">
                v{project.document.revision}
              </span>
            )}
            {(project?.dirty || draft?.dirty) && (
              <span className="shrink-0 text-muted-foreground">未保存</span>
            )}
            {project?.saving && <output className="shrink-0">保存中…</output>}
            {project?.reloading && (
              <output className="shrink-0">更新中…</output>
            )}
          </span>
          {editor.session?.kind === "standalone" && (
            <button
              type="button"
              className={control}
              disabled={editor.promoting || editor.status !== "open"}
              onClick={() => void editor.promoteStandaloneToProject()}
            >
              {editor.promoting ? "保存中…" : "一键新建项目设计稿"}
            </button>
          )}
          {pending &&
            (project?.remoteConflictDismissed ? (
              <button
                type="button"
                className={control}
                onClick={() => void editor.resolveRemoteConflict("show")}
              >
                处理版本冲突
              </button>
            ) : (
              <fieldset
                aria-label="设计稿版本冲突"
                className="flex flex-wrap gap-1"
              >
                <span className="self-center">助手版 v{pending.revision}</span>
                <button
                  type="button"
                  className={control}
                  disabled={project?.saving}
                  onClick={() => void editor.resolveRemoteConflict("load")}
                >
                  加载助手版
                </button>
                <button
                  type="button"
                  className={control}
                  disabled={project?.saving}
                  onClick={() => void editor.resolveRemoteConflict("copy")}
                >
                  本地另存副本并加载
                </button>
                <button
                  type="button"
                  className={control}
                  disabled={project?.saving}
                  onClick={() => void editor.resolveRemoteConflict("keep")}
                >
                  保留本地
                </button>
              </fieldset>
            ))}
          <button
            type="button"
            className={control}
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? "收起" : "记录"}
          </button>
        </div>
      )}
      {draft?.remoteDocumentPending && !draft.remoteDocumentDismissed && (
        <div className="flex max-w-full flex-wrap items-center gap-1 self-center rounded-xl bg-[var(--chat-canvas)] px-2 py-1 text-xs text-foreground ring-1 ring-foreground/[0.11]">
          <output>助手新建了「{draft.remoteDocumentPending.title}」</output>
          <button
            type="button"
            className={control}
            disabled={editor?.promoting}
            onClick={() => void editor?.resolveRemoteDraft?.("switch")}
          >
            切换查看
          </button>
          <button
            type="button"
            className={control}
            onClick={() => void editor?.resolveRemoteDraft?.("dismiss")}
          >
            暂不切换
          </button>
        </div>
      )}
      {/* Focus can arrive by keyboard or on a composer control. */}
      <div
        className="relative"
        onPointerDown={docked ? () => setExpanded(true) : undefined}
        onFocus={docked ? () => setExpanded(true) : undefined}
      >
        {children}
      </div>
    </div>
  );
}

const control =
  "shrink-0 rounded px-1.5 py-0.5 text-muted-foreground hover:bg-foreground/[0.08] hover:text-foreground disabled:opacity-50";
