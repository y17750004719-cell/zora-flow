// Adapted from stablyai/orca (native-chat module @ 6c9fe0e2), MIT License, Copyright (c) 2026 Lovecast Inc.
"use client";
import { Check, Copy, WrapText } from "lucide-react";
import React from "react";
import { highlightCode } from "./native-chat-code-highlight";
export function NativeChatCodeBlock({
  code,
  language,
}: { code: string; language?: string }) {
  const [wrap, setWrap] = React.useState(false);
  const [copied, setCopied] = React.useState(false);
  const copy = async () => {
    await navigator.clipboard?.writeText(code);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };
  return (
    <div className="my-3 overflow-hidden rounded-lg border border-[var(--chat-code-border)] bg-[var(--chat-code-surface)]">
      <div className="flex items-center justify-between border-b border-[var(--chat-code-border)] px-3 py-1.5 text-[11px] text-muted-foreground">
        <span className="font-mono lowercase tracking-wide">
          {language || "text"}
        </span>
        <div className="flex gap-2">
          <button
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors hover:bg-foreground/[0.08] hover:text-foreground"
            type="button"
            onClick={() => setWrap((v) => !v)}
          >
            <WrapText className="size-3" />
            {wrap ? "取消换行" : "换行"}
          </button>
          <button
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors hover:bg-foreground/[0.08] hover:text-foreground"
            type="button"
            onClick={copy}
          >
            {copied ? (
              <Check className="size-3" />
            ) : (
              <Copy className="size-3" />
            )}
            {copied ? "已复制" : "复制"}
          </button>
        </div>
      </div>
      <pre
        className={
          wrap
            ? "whitespace-pre-wrap break-words p-3 text-xs"
            : "overflow-x-auto whitespace-pre p-3 text-xs"
        }
      >
        <code>
          {highlightCode(code, language).map((token, index) => (
            <span
              key={`${index}-${token.text}`}
              style={
                token.kind
                  ? { color: `var(--chat-syn-${token.kind})` }
                  : undefined
              }
            >
              {token.text}
            </span>
          ))}
        </code>
      </pre>
    </div>
  );
}
