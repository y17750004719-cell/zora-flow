"use client";

import { useOpenPencil } from "@/lib/open-pencil/open-pencil-context";
import { cn } from "@/lib/utils";
import { ArrowLeft, PanelRightOpen, X } from "lucide-react";
import { useEffect, useRef } from "react";

import { OpenPencilStandaloneChatHost } from "./open-pencil-standalone-chat-host";

const button =
  "inline-flex items-center justify-center size-7 rounded-md text-foreground hover:bg-foreground/[0.08] focus-visible:outline focus-visible:outline-foreground/50";

export function OpenPencilHost() {
  const editor = useOpenPencil();
  const iframe = useRef<HTMLIFrameElement>(null);
  const returnButton = useRef<HTMLButtonElement>(null);
  const status = editor?.status;
  const origin = editor?.origin;
  const external = editor?.hasExternalChat;
  const consumePending = editor?.consumePendingTreeOpen;
  useEffect(() => {
    if (!external) consumePending?.();
  }, [external, consumePending]);
  const ready = editor?.frameReady;
  const failed = editor?.frameFailed;
  const mountDocumentFrame = editor?.mountDocumentFrame;
  const mountWorkspaceDraft = editor?.mountWorkspaceDraft;
  const session = editor?.session;
  const project = session?.kind === "project-document" ? session : undefined;
  const projectSeq = project?.seq;
  const draftSeq =
    session?.kind === "standalone" && session.workspaceDraft
      ? session.seq
      : undefined;
  const reloading = project?.reloading;
  const skipOpenFocus = useRef(false);
  useEffect(() => {
    if (projectSeq !== undefined && iframe.current)
      return mountDocumentFrame?.(iframe.current, projectSeq);
  }, [mountDocumentFrame, projectSeq]);
  useEffect(() => {
    if (draftSeq !== undefined && iframe.current)
      return mountWorkspaceDraft?.(iframe.current, draftSeq);
  }, [draftSeq, mountWorkspaceDraft]);
  useEffect(() => {
    if (status !== "loading" || !origin || !ready || !failed) return;
    const receive = (event: MessageEvent) => {
      if (
        projectSeq === undefined &&
        event.source === iframe.current?.contentWindow &&
        event.origin === origin &&
        event.data?.openpencil === 1 &&
        event.data?.event === "ready"
      )
        ready();
    };
    window.addEventListener("message", receive);
    const timeout = window.setTimeout(() => failed(), 15000);
    return () => {
      window.removeEventListener("message", receive);
      window.clearTimeout(timeout);
    };
  }, [status, origin, ready, failed, projectSeq]);
  useEffect(() => {
    if (reloading) skipOpenFocus.current = true;
    if (
      reloading ||
      editor?.chatDockHost?.contains(document.activeElement) ||
      document.activeElement?.closest("[data-native-chat-portal]")
    )
      return;
    if (status === "loading" || status === "error") {
      skipOpenFocus.current = false;
      returnButton.current?.focus({ preventScroll: true });
    } else if (status === "open") {
      if (!skipOpenFocus.current)
        iframe.current?.focus({ preventScroll: true });
      skipOpenFocus.current = false;
    }
  }, [status, reloading, editor?.chatDockHost]);

  if (!editor || status === "idle") return null;
  const hidden = status === "hidden-alive";
  return (
    <section
      aria-label="OpenPencil 编辑器"
      aria-hidden={hidden || undefined}
      inert={hidden}
      data-open-pencil-overlay={hidden ? undefined : "open"}
      className={cn(
        "absolute inset-y-0 left-0 z-[35] flex flex-col bg-background",
        !editor.chatResizing && "transition-[right] duration-200",
        hidden && "invisible pointer-events-none",
      )}
      style={{ right: editor.chatRightInset }}
    >
      {!external && (status === "loading" || status === "open" || hidden) && (
        <OpenPencilStandaloneChatHost editor={editor} />
      )}
      <div className="flex h-8 shrink-0 items-center gap-1 border-b border-foreground/[0.09] bg-background px-2">
        <button
          ref={returnButton}
          type="button"
          aria-label="返回画布"
          title="返回画布"
          className={button}
          disabled={editor.promoting}
          onClick={editor.hideOpenPencil}
        >
          <ArrowLeft size={15} aria-hidden="true" />
        </button>
        <span aria-hidden="true" className="h-3 w-px bg-foreground/15" />
        <button
          type="button"
          aria-label="关闭编辑器并释放内存"
          title="关闭编辑器并释放内存"
          className={button}
          disabled={project?.saving || editor.promoting}
          onClick={() => void editor.closeOpenPencil()}
        >
          <X size={14} aria-hidden="true" />
        </button>
        {project && (
          <div className="flex min-w-0 items-center gap-2 px-1 text-xs text-muted-foreground">
            <span className="truncate" title={project.document.title}>
              {project.document.title}
            </span>
            <span className="shrink-0">v{project.document.revision}</span>
            {project.dirty && (
              <span
                role="img"
                aria-label="未保存"
                className="size-1.5 shrink-0 rounded-full bg-foreground/50"
              />
            )}
            {project.saving && <output className="shrink-0">保存中…</output>}
            {(project.circuitOpenReason || project.saveError) && (
              <span
                role="alert"
                className="truncate"
                title={project.circuitOpenReason ?? project.saveError}
              >
                {project.circuitOpenReason ?? project.saveError}
              </span>
            )}
            {project.conflictRevision !== undefined &&
              !project.circuitOpenReason && (
                <button
                  type="button"
                  className={cn(button, "w-auto shrink-0 px-2")}
                  disabled={project.saving}
                  onClick={() => void editor.copyDocument()}
                >
                  另存为副本
                </button>
              )}
          </div>
        )}
        {editor.reopenChat && !editor.chatDockHost && (
          <button
            type="button"
            aria-label="展开聊天栏"
            title="展开聊天栏"
            className={cn(button, "ml-auto")}
            onClick={editor.reopenChat}
          >
            <PanelRightOpen size={15} aria-hidden="true" />
          </button>
        )}
      </div>
      <div className="relative min-h-0 flex-1">
        {editor.url && (
          <iframe
            key={session?.seq}
            ref={(frame) => {
              iframe.current = frame;
              editor.frame.current = frame;
            }}
            title="OpenPencil"
            src={editor.url}
            allow={
              origin
                ? `clipboard-read ${origin}; clipboard-write ${origin}; local-fonts ${origin}`
                : "clipboard-read; clipboard-write; local-fonts"
            }
            sandbox="allow-scripts allow-same-origin allow-downloads allow-modals"
            referrerPolicy="no-referrer"
            className={cn(
              "absolute inset-0 size-full border-0",
              editor.chatResizing && "pointer-events-none",
            )}
          />
        )}
        {status === "loading" && !reloading && (
          <output className="absolute inset-0 grid place-items-center bg-background text-sm text-foreground">
            正在加载 OpenPencil…
          </output>
        )}
        <div
          ref={editor.chatDockHostRef}
          className="pointer-events-none absolute inset-x-0 bottom-0 z-[36] flex flex-col items-center px-4 pb-3"
        />
        {status === "error" && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-sm">
            <p role="alert">{editor.error}</p>
            <button
              type="button"
              className="rounded-md px-2 py-1 hover:bg-foreground/[0.08]"
              onClick={editor.retry}
            >
              重试
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
