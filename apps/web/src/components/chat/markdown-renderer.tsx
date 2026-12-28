"use client";

import React from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

import { ChatImage } from "./image-lightbox";
import { NativeChatCodeBlock } from "./native-chat-code-block";
import { isImageUrl, safeHttpUrl } from "./utils";

const safeImageUrl = (src: string) =>
  (src.startsWith("/") && !src.startsWith("//")) || !!safeHttpUrl(src);

/**
 * Pre-built markdown component overrides.
 *
 * Defined as a module-level constant so every MarkdownRenderer instance
 * shares the same reference — avoids re-creating the components map on
 * every render, which would force ReactMarkdown to remount its tree.
 */
const chatCodeComponent = ({
  className,
  children,
}: {
  className?: string | undefined;
  children?: React.ReactNode | undefined;
}) => {
  return (
    <code className="rounded-[4px] bg-[var(--chat-inline-code-fill)] px-1 py-px text-[0.9em]">
      {children}
    </code>
  );
};
const chatPreComponent = ({ children }: { children?: React.ReactNode }) => {
  if (React.Children.count(children) !== 1 || !React.isValidElement(children))
    return <pre className="overflow-x-auto">{children}</pre>;
  const child = children as React.ReactElement<{
    className?: string;
    children?: React.ReactNode;
  }>;
  const language = child.props.className?.match(/language-(\w+)/)?.[1];
  return (
    <NativeChatCodeBlock
      {...(language ? { language } : {})}
      code={String(child.props.children ?? "").replace(/\n$/, "")}
    />
  );
};

const markdownComponents = {
  code: chatCodeComponent,
  pre: chatPreComponent,
  table({ children }) {
    return (
      <div className="max-w-full overflow-x-auto">
        <table>{children}</table>
      </div>
    );
  },
  a({ href, children }) {
    if (href && isImageUrl(href)) {
      if (!safeImageUrl(href)) return <span>{children}</span>;
      return (
        <ChatImage
          src={href}
          alt={typeof children === "string" ? children : "Image"}
          className="my-2 max-w-[280px] rounded-lg border border-border"
        />
      );
    }
    return (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className="text-foreground underline break-all"
      >
        {children}
      </a>
    );
  },
  img({ src, alt }) {
    if (typeof src !== "string" || !safeImageUrl(src))
      return <span>{alt}</span>;
    return (
      <ChatImage
        src={typeof src === "string" ? src : ""}
        alt={alt ?? "Image"}
        className="my-2 max-w-[280px] rounded-lg border border-border"
      />
    );
  },
} satisfies Components;

/** Stable remarkPlugins array to prevent ReactMarkdown remount */
const remarkPlugins = [remarkGfm];

const canvasComponents: Components = {
  table: markdownComponents.table,
  a({ href, children }) {
    if (!href) return <span>{children}</span>;
    return (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className="nodrag nopan underline underline-offset-2"
        onClick={(event) => event.stopPropagation()}
        onDoubleClick={(event) => event.stopPropagation()}
      >
        {children}
      </a>
    );
  },
  img({ alt }) {
    return alt ? <span>{alt}</span> : null;
  },
};

type MarkdownRendererProps = {
  /** Raw markdown text to render */
  text: string;
  /** Whether to show the streaming cursor after this block */
  showCursor?: boolean;
  variant?: "chat" | "canvas";
};

/**
 * Memoized markdown renderer for chat messages.
 *
 * Performance notes:
 * - remarkPlugins and components are module-level constants (no re-creation)
 * - React.memo prevents re-render when text hasn't changed
 * - During streaming, text changes every delta — the memo check is O(1) string comparison
 */
export const MarkdownRenderer = React.memo(function MarkdownRenderer({
  text,
  showCursor,
  variant = "chat",
}: MarkdownRendererProps) {
  // Guard against empty/whitespace-only text producing empty markdown output
  const safeText = text || "";

  return (
    <div className="markdown-content min-w-0 max-w-full text-sm leading-[1.6] text-foreground [overflow-wrap:anywhere]">
      <ReactMarkdown
        remarkPlugins={remarkPlugins}
        components={
          variant === "canvas" ? canvasComponents : markdownComponents
        }
        skipHtml={variant === "canvas"}
      >
        {safeText}
      </ReactMarkdown>
      {showCursor && (
        <span className="inline-block w-[2px] h-[14px] ml-0.5 -mb-[2px] bg-foreground animate-pulse rounded-full" />
      )}
    </div>
  );
});
