// Adapted from stablyai/orca (native-chat module @ 6c9fe0e2), MIT License, Copyright (c) 2026 Lovecast Inc.
"use client";
import { Quote } from "lucide-react";
import React from "react";
export function NativeChatSelectionQuote({
  rootRef,
  onQuote,
}: {
  rootRef?: React.RefObject<HTMLElement | null>;
  onQuote: (text: string, author: string) => void;
}) {
  const buttonRef = React.useRef<HTMLButtonElement>(null);
  const [selection, setSelection] = React.useState<{
    text: string;
    x: number;
    y: number;
    below: boolean;
  } | null>(null);
  React.useEffect(() => {
    const update = () => {
      const s = window.getSelection();
      const text = s?.toString().trim();
      if (
        !text ||
        !s?.rangeCount ||
        (rootRef?.current && !rootRef.current.contains(s.anchorNode))
      ) {
        setSelection(null);
        return;
      }
      const r = s.getRangeAt(0).getBoundingClientRect();
      const below = r.top < 48;
      setSelection({
        text,
        x: r.left + r.width / 2,
        y: below ? r.bottom + 8 : r.top - 8,
        below,
      });
    };
    document.addEventListener("selectionchange", update);
    document.addEventListener("mouseup", update);
    return () => {
      document.removeEventListener("selectionchange", update);
      document.removeEventListener("mouseup", update);
    };
  }, [rootRef]);
  React.useLayoutEffect(() => {
    const button = buttonRef.current;
    if (!button || !selection) return;
    const half = button.getBoundingClientRect().width / 2;
    const viewportWidth =
      document.documentElement.clientWidth || window.innerWidth;
    button.style.left = `${Math.max(half + 8, Math.min(viewportWidth - half - 8, selection.x))}px`;
  }, [selection]);
  if (!selection) return null;
  return (
    <button
      type="button"
      ref={buttonRef}
      className={`fixed z-[9990] inline-flex w-max max-w-[calc(100vw-16px)] -translate-x-1/2 items-center gap-1.5 rounded-lg border border-border/80 bg-popover px-2.5 py-1 whitespace-nowrap text-xs font-medium text-foreground shadow-md backdrop-blur-sm hover:bg-foreground/[0.08] ${selection.below ? "" : "-translate-y-full"}`}
      style={{ left: selection.x, top: selection.y }}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => {
        const anchor = window.getSelection()?.anchorNode;
        const message =
          anchor instanceof Element
            ? anchor.closest("[data-message-role]")
            : anchor?.parentElement?.closest("[data-message-role]");
        const role = message?.getAttribute("data-message-role");
        onQuote(selection.text, role === "user" ? "你" : "助手");
        window.getSelection()?.removeAllRanges();
        setSelection(null);
      }}
    >
      <Quote className="size-3.5" /> 引用到输入框
    </button>
  );
}
