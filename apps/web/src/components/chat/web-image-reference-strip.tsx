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
  ExternalLink,
  Globe,
  LoaderCircle,
  Plus,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  useChatCanvasActions,
  webImageCanvasKey,
} from "./chat-canvas-actions-context";
import { safeHttpUrl } from "./utils";
import { WebImageReferenceLightbox } from "./web-image-reference-lightbox";

const cardClass =
  "w-[132px] shrink-0 snap-start overflow-hidden rounded-xl border border-border/80 bg-card sm:w-[144px]";
const scrollClass =
  "no-scrollbar flex min-w-0 snap-x snap-proximity overflow-x-auto py-1";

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
      ? "已加入，点击定位到画布"
      : state === "adding"
        ? "正在加入画布"
        : "加入画布";
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      disabled={state === "adding"}
      onClick={onClick}
      className={
        overlay
          ? `absolute top-2 right-2 grid size-8 place-items-center rounded-full border border-border/80 bg-card text-foreground shadow-sm transition-opacity focus-visible:opacity-100 ${state ? "" : "sm:opacity-0 sm:group-hover/card:opacity-100"}`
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
  const trackRef = useRef<HTMLDivElement>(null);
  const [scroll, setScroll] = useState({ left: false, right: false });
  const [failedTokens, setFailedTokens] = useState<ReadonlySet<string>>(
    new Set(),
  );
  const [tokens, setTokens] = useState<ReadonlyMap<string, string>>(new Map());
  const [openId, setOpenId] = useState<string>();
  const [addingIds, setAddingIds] = useState<ReadonlySet<string>>(new Set());
  const [localAddedKeys, setLocalAddedKeys] = useState<ReadonlySet<string>>(
    new Set(),
  );
  const inFlightRef = useRef(new Set<string>());
  const retries = useRef(new Set<string>());
  const refresh = useRef<ReturnType<typeof refreshWebImageTokens> | null>(null);
  const visible = (output?.images ?? []).filter(
    (item) => !failedTokens.has(tokens.get(item.proxyToken) ?? item.proxyToken),
  );
  const selected = output?.images.find((item) => item.id === openId);
  const onAdd = actions?.onAddWebImageToCanvas;

  const updateScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const left = el.scrollLeft > 1;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    setScroll((previous) =>
      previous.left === left && previous.right === right
        ? previous
        : { left, right },
    );
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: The scroll track mounts and unmounts with the cards.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    updateScroll();
    const track = trackRef.current;
    const observer =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(updateScroll);
    observer?.observe(el);
    if (track) observer?.observe(track);

    const handleWheel = (event: WheelEvent) => {
      if (
        event.ctrlKey ||
        event.shiftKey ||
        Math.abs(event.deltaY) <= Math.abs(event.deltaX)
      )
        return;
      const max = el.scrollWidth - el.clientWidth;
      if (
        max <= 1 ||
        (event.deltaY < 0 && el.scrollLeft <= 1) ||
        (event.deltaY > 0 && el.scrollLeft >= max - 1)
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      const multiplier =
        event.deltaMode === 1
          ? 16
          : event.deltaMode === 2
            ? el.clientHeight
            : 1;
      el.scrollLeft += event.deltaY * multiplier;
      updateScroll();
    };
    el.addEventListener("wheel", handleWheel, { passive: false });
    return () => {
      observer?.disconnect();
      el.removeEventListener("wheel", handleWheel);
    };
  }, [visible.length, running, updateScroll]);

  async function refreshExpiredToken(
    item: WebReferenceImage,
    token: string,
    variant: "thumb" | "full",
    signal?: AbortSignal,
  ) {
    const sessionId = actions?.sessionId;
    const messageId = actions?.toolMessageIds.get(toolCallId);
    if (!accessToken || !sessionId || !messageId || token !== item.proxyToken)
      return false;
    try {
      // An image error event omits the HTTP status. Probe the same proxy URL before re-signing.
      const response = await fetch(webImageProxyUrl(token, variant), {
        credentials: "omit",
        ...(signal ? { signal } : {}),
      });
      if (response.status !== 410) return false;
      refresh.current ??= refreshWebImageTokens(accessToken, {
        sessionId,
        messageId,
        toolCallId,
      });
      const refreshed = await refresh.current;
      const next = Object.hasOwn(refreshed.tokens, item.id)
        ? refreshed.tokens[item.id]
        : undefined;
      if (next && next !== token) {
        setTokens((previous) => new Map(previous).set(token, next));
        return true;
      }
    } catch (error) {
      console.debug(
        "Web reference image token refresh failed",
        error instanceof Error ? error.name : "unknown",
      );
    }
    return false;
  }

  function handleThumbError(item: WebReferenceImage, token: string) {
    if (retries.current.has(token)) return;
    retries.current.add(token);
    setFailedTokens((previous) => new Set(previous).add(token));
    void refreshExpiredToken(item, token, "thumb");
  }

  const addState = (item: WebReferenceImage) =>
    addingIds.has(item.id)
      ? "adding"
      : (actions?.addedWebImages ?? localAddedKeys).has(webImageCanvasKey(item))
        ? "added"
        : undefined;

  async function add(item: WebReferenceImage) {
    if (!onAdd || inFlightRef.current.has(item.id)) return;
    inFlightRef.current.add(item.id);
    setAddingIds((previous) => new Set(previous).add(item.id));
    try {
      await onAdd({
        ...item,
        proxyToken: tokens.get(item.proxyToken) ?? item.proxyToken,
      });
      if (!actions?.addedWebImages)
        setLocalAddedKeys((previous) =>
          new Set(previous).add(webImageCanvasKey(item)),
        );
    } catch {
      // The canvas reports the error and retains any unsaved node for retry.
    } finally {
      setAddingIds((previous) => {
        const next = new Set(previous);
        next.delete(item.id);
        return next;
      });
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
  return (
    <div className="group/strip relative min-w-0 max-w-full">
      <div ref={scrollRef} onScroll={updateScroll} className={scrollClass}>
        <div ref={trackRef} className="flex w-max gap-2">
          {visible.map((item) => {
            const token = tokens.get(item.proxyToken) ?? item.proxyToken;
            const { href, name } = imageSource(item);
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
                    onLoad={updateScroll}
                    onError={() => handleThumbError(item, token)}
                    className="h-[96px] w-full bg-muted/40 object-cover"
                  />
                  <span className={`block px-2 pt-1.5 ${name ? "" : "pb-1.5"}`}>
                    <span
                      title={title}
                      className="block truncate text-xs font-medium text-foreground"
                    >
                      {title}
                    </span>
                  </span>
                </button>
                {name && (
                  <div className="px-2 pb-1.5 pt-0.5 text-[11px] text-muted-foreground">
                    {href ? (
                      <a
                        href={href}
                        target="_blank"
                        rel="noopener noreferrer"
                        title={`查看来源页：${name}`}
                        className="inline-flex max-w-full items-center gap-0.5 rounded-sm underline-offset-2 hover:text-foreground hover:underline focus-visible:outline focus-visible:outline-ring"
                      >
                        <span className="truncate">{name}</span>
                        <ExternalLink
                          aria-hidden="true"
                          className="size-2.5 shrink-0"
                        />
                      </a>
                    ) : (
                      <span className="block truncate">{name}</span>
                    )}
                  </div>
                )}
                {onAdd && (
                  <AddButton
                    overlay
                    state={addState(item)}
                    onClick={() => void add(item)}
                  />
                )}
              </div>
            );
          })}
        </div>
      </div>
      {(["left", "right"] as const).map((direction) => {
        if (!scroll[direction]) return null;
        const Icon = direction === "left" ? ChevronLeft : ChevronRight;
        const left = direction === "left";
        return (
          <div key={direction}>
            <div
              aria-hidden="true"
              className={`pointer-events-none absolute inset-y-1 w-12 from-card/90 to-transparent ${left ? "left-0 bg-gradient-to-r" : "right-0 bg-gradient-to-l"}`}
            />
            <button
              type="button"
              aria-label={direction === "left" ? "向左翻页" : "向右翻页"}
              className={`absolute top-1/2 z-10 grid size-7 -translate-y-1/2 place-items-center rounded-full border border-border/80 bg-card/95 text-foreground shadow-sm opacity-90 transition-opacity hover:opacity-100 focus-visible:opacity-100 ${direction === "left" ? "left-1" : "right-1"}`}
              onClick={() => {
                const el = scrollRef.current;
                el?.scrollBy({
                  left:
                    Math.max(152, Math.round(el.clientWidth * 0.85)) *
                    (left ? -1 : 1),
                  behavior: "smooth",
                });
              }}
            >
              <Icon aria-hidden="true" className="size-4" />
            </button>
          </div>
        );
      })}
      {selected && (
        <WebImageReferenceLightbox
          key={selected.id}
          image={selected}
          source={imageSource(selected)}
          token={tokens.get(selected.proxyToken) ?? selected.proxyToken}
          canFallback={
            Boolean(selected.thumbnailUrl) &&
            !failedTokens.has(
              tokens.get(selected.proxyToken) ?? selected.proxyToken,
            )
          }
          onClose={() => setOpenId(undefined)}
          refresh={(signal) =>
            refreshExpiredToken(
              selected,
              tokens.get(selected.proxyToken) ?? selected.proxyToken,
              "full",
              signal,
            )
          }
          extraActions={
            onAdd && (
              <AddButton
                state={addState(selected)}
                onClick={() => void add(selected)}
              />
            )
          }
        />
      )}
    </div>
  );
}
