"use client";

import { webImageProxyUrl } from "@/lib/local-media-url";
import { refreshWebImageTokens } from "@/lib/server-api";
import type {
  ImageSearchOutput,
  LinkPreviewOutput,
  WebReferenceImage,
} from "@zora/shared";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Globe,
  LoaderCircle,
  Plus,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useChatCanvasActions } from "./chat-canvas-actions-context";
import { ImageLightbox } from "./image-lightbox-viewer";
import { safeHttpUrl } from "./utils";

const cardClass =
  "w-[132px] shrink-0 snap-start overflow-hidden rounded-xl border border-border/80 bg-card sm:w-[144px]";
const scrollClass =
  "no-scrollbar flex min-w-0 snap-x snap-mandatory gap-2 overflow-x-auto py-1";

type WebOutput = ImageSearchOutput | LinkPreviewOutput;

function imageSource(image: WebReferenceImage) {
  const href = image.sourceUrl && safeHttpUrl(image.sourceUrl);
  return {
    href,
    name: image.sourceName || (href ? new URL(href).hostname : undefined),
  };
}

function ReferenceFallback({ output }: { output: WebOutput }) {
  const first = output.images[0];
  const preview = "url" in output;
  const url = preview ? (output.finalUrl ?? output.url) : first?.sourceUrl;
  const href = url && safeHttpUrl(url);
  const title = preview ? output.title : first?.title || output.summary;
  return (
    <div className="flex min-w-0 items-center gap-2 rounded-xl border border-border/80 bg-muted/40 px-3 py-2 text-xs">
      <Globe
        aria-hidden="true"
        className="size-4 shrink-0 text-muted-foreground"
      />
      <span className="min-w-0 flex-1 truncate" title={title}>
        {title || output.summary}
      </span>
      {href && (
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          title="查看原页"
          className="max-w-[45%] truncate text-muted-foreground underline-offset-2 hover:underline"
        >
          {new URL(href).hostname}
        </a>
      )}
    </div>
  );
}

function AddButton({
  state,
  onClick,
  overlay,
}: {
  state?: "adding" | "added" | undefined;
  onClick: () => void;
  overlay?: boolean;
}) {
  const Icon =
    state === "adding" ? LoaderCircle : state === "added" ? Check : Plus;
  const label =
    state === "added"
      ? "已加入"
      : state === "adding"
        ? "正在加入画布"
        : "加入画布";
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      disabled={Boolean(state)}
      onClick={onClick}
      className={
        overlay
          ? "absolute top-2 right-2 grid size-8 place-items-center rounded-full border border-border/80 bg-card text-foreground shadow-sm transition-opacity focus-visible:opacity-100 sm:opacity-0 sm:group-hover/card:opacity-100 sm:disabled:opacity-100"
          : "inline-flex min-h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-1 text-xs hover:bg-muted"
      }
    >
      <Icon
        aria-hidden="true"
        className={
          state === "adding" ? "size-4 motion-safe:animate-spin" : "size-4"
        }
      />
      {!overlay && label}
    </button>
  );
}

export function WebImageReferenceStrip({
  output,
  toolCallId,
  accessToken,
  running,
}: {
  output?: WebOutput;
  toolCallId: string;
  accessToken?: string;
  running?: boolean;
}) {
  const actions = useChatCanvasActions();
  const scrollRef = useRef<HTMLDivElement>(null);
  const [scroll, setScroll] = useState({ left: false, right: false });
  const [failedTokens, setFailedTokens] = useState<ReadonlySet<string>>(
    new Set(),
  );
  const [tokens, setTokens] = useState<ReadonlyMap<string, string>>(new Map());
  const [openId, setOpenId] = useState<string>();
  const [addingIds, setAddingIds] = useState<
    ReadonlyMap<string, "adding" | "added">
  >(new Map());
  const inFlightRef = useRef(new Set<string>());
  const retries = useRef(new Set<string>());
  const refresh = useRef<ReturnType<typeof refreshWebImageTokens> | null>(null);
  const visible = (output?.images ?? []).filter(
    (item) => !failedTokens.has(tokens.get(item.proxyToken) ?? item.proxyToken),
  );
  const selected = visible.find((item) => item.id === openId);
  const onAdd = actions?.onAddWebImageToCanvas;

  const updateScroll = useCallback(() => {
    const el = scrollRef.current;
    if (el)
      setScroll({
        left: el.scrollLeft > 1,
        right: el.scrollLeft + el.clientWidth < el.scrollWidth - 1,
      });
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Recompute when the number of cards changes their scroll width.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    updateScroll();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(updateScroll);
    observer.observe(el);
    return () => observer.disconnect();
  }, [visible.length, updateScroll]);

  async function handleError(
    item: WebReferenceImage,
    token: string,
    variant: "thumb" | "full",
  ) {
    if (retries.current.has(token)) return;
    retries.current.add(token);
    setFailedTokens((previous) => new Set(previous).add(token));
    const sessionId = actions?.sessionId;
    const messageId = actions?.toolMessageIds.get(toolCallId);
    if (!accessToken || !sessionId || !messageId || token !== item.proxyToken)
      return;
    try {
      // An image error event omits the HTTP status. Probe the same proxy URL before re-signing.
      const response = await fetch(webImageProxyUrl(token, variant), {
        credentials: "omit",
      });
      if (response.status !== 410) return;
      refresh.current ??= refreshWebImageTokens(accessToken, {
        sessionId,
        messageId,
        toolCallId,
      });
      const refreshed = await refresh.current;
      const next = Object.hasOwn(refreshed.tokens, item.id)
        ? refreshed.tokens[item.id]
        : undefined;
      if (next && next !== token)
        setTokens((previous) => new Map(previous).set(token, next));
    } catch (error) {
      console.debug(
        "Web reference image token refresh failed",
        error instanceof Error ? error.name : "unknown",
      );
    }
  }

  async function add(item: WebReferenceImage) {
    if (!onAdd || addingIds.get(item.id) || inFlightRef.current.has(item.id))
      return;
    inFlightRef.current.add(item.id);
    setAddingIds((previous) => new Map(previous).set(item.id, "adding"));
    try {
      await onAdd({
        ...item,
        proxyToken: tokens.get(item.proxyToken) ?? item.proxyToken,
      });
      setAddingIds((previous) => new Map(previous).set(item.id, "added"));
    } catch {
      setAddingIds((previous) => {
        const next = new Map(previous);
        next.delete(item.id);
        return next;
      });
    } finally {
      inFlightRef.current.delete(item.id);
    }
  }

  if (running)
    return (
      <div
        aria-live="polite"
        aria-label="正在加载参考图"
        className="flex gap-2 overflow-hidden py-1"
      >
        {["first", "second", "third"].map((key) => (
          <div key={key} className={cardClass}>
            <div className="h-24 bg-muted motion-safe:animate-pulse" />
          </div>
        ))}
      </div>
    );
  if (!output) return null;
  if (!visible.length) return <ReferenceFallback output={output} />;
  const selectedSource = selected ? imageSource(selected) : undefined;
  return (
    <div className="group/strip relative min-w-0 max-w-full">
      <div ref={scrollRef} onScroll={updateScroll} className={scrollClass}>
        {visible.map((item) => {
          const token = tokens.get(item.proxyToken) ?? item.proxyToken;
          const { name } = imageSource(item);
          const title = item.title || "参考图";
          return (
            <div key={item.id} className={`group/card relative ${cardClass}`}>
              <button
                type="button"
                onClick={() => setOpenId(item.id)}
                className="block w-full text-left focus-visible:outline focus-visible:outline-ring focus-visible:-outline-offset-2"
              >
                <img
                  src={webImageProxyUrl(token)}
                  alt={title}
                  loading="lazy"
                  onError={() => void handleError(item, token, "thumb")}
                  className="h-[96px] w-full bg-muted/40 object-cover"
                />
                <span className="block px-2 py-1.5">
                  <span
                    title={title}
                    className="block truncate text-xs font-medium text-foreground"
                  >
                    {title}
                  </span>
                  {name && (
                    <span className="block truncate text-[11px] text-muted-foreground">
                      {name}
                    </span>
                  )}
                </span>
              </button>
              {onAdd && (
                <AddButton
                  overlay
                  state={addingIds.get(item.id)}
                  onClick={() => void add(item)}
                />
              )}
            </div>
          );
        })}
      </div>
      {(["left", "right"] as const).map((direction) => {
        if (!scroll[direction]) return null;
        const Icon = direction === "left" ? ChevronLeft : ChevronRight;
        return (
          <button
            key={direction}
            type="button"
            aria-label={direction === "left" ? "向左翻页" : "向右翻页"}
            className={`absolute top-1/2 z-10 grid size-7 -translate-y-1/2 place-items-center rounded-full border border-border/80 bg-card/95 text-foreground shadow-sm focus-visible:opacity-100 sm:opacity-0 sm:group-hover/strip:opacity-100 ${direction === "left" ? "left-1" : "right-1"}`}
            onClick={() => {
              const el = scrollRef.current;
              el?.scrollBy({
                left: el.clientWidth * (direction === "left" ? -1 : 1),
                behavior: "smooth",
              });
            }}
          >
            <Icon aria-hidden="true" className="size-4" />
          </button>
        );
      })}
      {selected && (
        <ImageLightbox
          src={webImageProxyUrl(
            tokens.get(selected.proxyToken) ?? selected.proxyToken,
            "full",
          )}
          alt={selected.title || "参考图"}
          onClose={() => setOpenId(undefined)}
          onImageError={() =>
            void handleError(
              selected,
              tokens.get(selected.proxyToken) ?? selected.proxyToken,
              "full",
            )
          }
          headerMeta={{
            title: selected.title,
            sourceName: selectedSource?.name,
            sourceUrl: selectedSource?.href || undefined,
            dimensions:
              selected.width && selected.height
                ? { width: selected.width, height: selected.height }
                : undefined,
          }}
          extraActions={
            onAdd && (
              <AddButton
                state={addingIds.get(selected.id)}
                onClick={() => void add(selected)}
              />
            )
          }
        />
      )}
    </div>
  );
}
