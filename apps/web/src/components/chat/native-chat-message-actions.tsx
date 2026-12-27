// Adapted from stablyai/orca (native-chat module @ 6c9fe0e2), MIT License, Copyright (c) 2026 Lovecast Inc.
"use client";
import { ArrowUpToLine, Check, Copy, Reply, RotateCcw } from "lucide-react";
import { useState } from "react";
import { RememberPreferencePopover } from "./remember-preference-popover";

export function NativeChatMessageActions({
  text,
  onQuote,
  onRetry,
  createdAt,
  isLatest = false,
  isStreaming = false,
}: {
  text: string;
  onQuote?: () => void;
  onRetry?: () => void;
  createdAt?: string;
  isLatest?: boolean;
  isStreaming?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await navigator.clipboard?.writeText(text);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };
  const scrollToTop = (event: React.MouseEvent<HTMLButtonElement>) => {
    const message = event.currentTarget.closest("[data-message-role]");
    if (message) {
      message.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    const viewport = document.querySelector<HTMLElement>(
      "[data-message-viewport]",
    );
    viewport?.scrollTo({ top: 0, behavior: "smooth" });
  };
  if (isStreaming) return null;
  const buttonClass =
    "rounded p-1 text-muted-foreground hover:bg-foreground/10";
  return (
    <div
      className={`flex items-center gap-1 text-xs text-[var(--chat-hint)] ${isLatest ? "" : "opacity-0 transition-opacity group-hover/message:opacity-100 focus-within:opacity-100"}`}
      aria-label="消息操作"
    >
      <RememberPreferencePopover text={text} />
      <button
        type="button"
        onClick={() => void copy()}
        className={buttonClass}
        aria-label={copied ? "已复制" : "复制"}
        title={copied ? "已复制" : "复制"}
      >
        {copied ? (
          <Check className="size-3.5" />
        ) : (
          <Copy className="size-3.5" />
        )}
      </button>
      {onQuote && (
        <button
          type="button"
          onClick={onQuote}
          className={buttonClass}
          aria-label="引用回复"
          title="引用回复"
        >
          <Reply className="size-3.5" />
        </button>
      )}
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className={buttonClass}
          aria-label="重试"
          title="重试"
        >
          <RotateCcw className="size-3.5" />
        </button>
      )}
      <button
        type="button"
        onClick={scrollToTop}
        className={buttonClass}
        aria-label="回到顶部"
        title="回到顶部"
      >
        <ArrowUpToLine className="size-3.5" />
      </button>
      {createdAt && (
        <time
          className="px-1 tabular-nums"
          title={new Date(createdAt).toLocaleString()}
        >
          {(() => {
            const date = new Date(createdAt);
            const now = new Date();
            const time = date.toLocaleTimeString(undefined, {
              hour: "2-digit",
              minute: "2-digit",
              hour12: false,
            });
            return date.toDateString() === now.toDateString()
              ? time
              : `${String(date.getMonth() + 1).padStart(2, "0")}/${String(date.getDate()).padStart(2, "0")} ${time}`;
          })()}
        </time>
      )}
    </div>
  );
}
