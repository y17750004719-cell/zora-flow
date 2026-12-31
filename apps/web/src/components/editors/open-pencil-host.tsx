"use client";

import { useOpenPencil } from "@/lib/open-pencil/open-pencil-context";
import { cn } from "@/lib/utils";
import { ArrowLeft, PanelRightOpen, X } from "lucide-react";
import { useEffect, useRef } from "react";

const button =
  "inline-flex items-center justify-center size-7 rounded-md text-foreground hover:bg-foreground/[0.08] focus-visible:outline focus-visible:outline-foreground/50";

export function OpenPencilHost() {
  const editor = useOpenPencil();
  const iframe = useRef<HTMLIFrameElement>(null);
  const returnButton = useRef<HTMLButtonElement>(null);
  const status = editor?.status;
  const origin = editor?.origin;
  const ready = editor?.frameReady;
  const failed = editor?.frameFailed;
  useEffect(() => {
    if (status !== "loading" || !origin || !ready || !failed) return;
    const receive = (event: MessageEvent) => {
      if (
        event.source === iframe.current?.contentWindow &&
        event.origin === origin &&
        event.data?.openpencil === 1 &&
        event.data?.event === "ready"
      )
        ready();
    };
    window.addEventListener("message", receive);
    const timeout = window.setTimeout(failed, 15000);
    return () => {
      window.removeEventListener("message", receive);
      window.clearTimeout(timeout);
    };
  }, [status, origin, ready, failed]);
  useEffect(() => {
    if (status === "loading" || status === "error") {
      returnButton.current?.focus({ preventScroll: true });
    } else if (status === "open") {
      iframe.current?.focus({ preventScroll: true });
    }
  }, [status]);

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
      <div className="flex h-8 shrink-0 items-center gap-1 border-b border-foreground/[0.09] bg-background px-2">
        <button
          ref={returnButton}
          type="button"
          aria-label="返回画布"
          title="返回画布"
          className={button}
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
          onClick={() => void editor.closeOpenPencil()}
        >
          <X size={14} aria-hidden="true" />
        </button>
        {editor.reopenChat && (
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
            ref={iframe}
            title="OpenPencil"
            src={editor.url}
            allow="clipboard-read; clipboard-write"
            sandbox="allow-scripts allow-same-origin allow-downloads allow-modals"
            referrerPolicy="no-referrer"
            className={cn(
              "absolute inset-0 size-full border-0",
              editor.chatResizing && "pointer-events-none",
            )}
          />
        )}
        {status === "loading" && (
          <output className="absolute inset-0 grid place-items-center bg-background text-sm text-foreground">
            正在加载 OpenPencil…
          </output>
        )}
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
