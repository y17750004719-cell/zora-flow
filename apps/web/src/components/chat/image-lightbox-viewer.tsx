"use client";

import { motion } from "framer-motion";
import type React from "react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { imageDownloadFilename } from "../../lib/image-download-filename";
import { safeHttpUrl } from "./utils";

function ToolButton({
  title,
  onClick,
  children,
}: { title: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      className="flex h-8 w-8 items-center justify-center rounded-full text-white/80 transition-colors hover:bg-white/15 hover:text-white"
    >
      <svg
        aria-hidden="true"
        className="h-[18px] w-[18px]"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {children}
      </svg>
    </button>
  );
}

export function pixelInspectionScale(
  naturalWidth: number,
  renderedWidth: number,
  dpr: number,
) {
  return naturalWidth > 0 && renderedWidth > 0
    ? naturalWidth / (renderedWidth * dpr)
    : 1;
}

export function ImageLightbox({
  src,
  alt,
  onClose,
  pixelInspection = false,
  headerMeta,
  extraActions,
  onImageError,
  onImageLoad,
  imageKey,
  errorState,
}: {
  src: string;
  alt: string;
  onClose: () => void;
  pixelInspection?: boolean;
  headerMeta?: {
    title?: string | undefined;
    notice?: string | undefined;
    sourceName?: string | undefined;
    sourceUrl?: string | undefined;
    dimensions?: { width: number; height: number } | undefined;
  };
  extraActions?: React.ReactNode;
  onImageError?: () => void;
  onImageLoad?: () => void;
  imageKey?: string | number;
  errorState?: { message: string; onRetry: () => void } | undefined;
}) {
  const modal =
    (pixelInspection || Boolean(headerMeta)) &&
    typeof HTMLDialogElement !== "undefined" &&
    typeof HTMLDialogElement.prototype.showModal === "function";
  const [scale, setScale] = useState(1);
  const [rotate, setRotate] = useState(0);
  const [flipX, setFlipX] = useState(1);
  const [flipY, setFlipY] = useState(1);
  const [translate, setTranslate] = useState({ x: 0, y: 0 });
  const drag = useRef({
    dragging: false,
    startX: 0,
    startY: 0,
    origX: 0,
    origY: 0,
  });
  const overlayRef = useRef<HTMLDialogElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const pixelScale = useCallback(() => {
    const image = imageRef.current;
    return image
      ? pixelInspectionScale(
          image.naturalWidth,
          Number.parseFloat(getComputedStyle(image).width),
          window.devicePixelRatio,
        )
      : 1;
  }, []);
  const zoomLimit = useCallback(
    () => (pixelInspection ? Math.max(8, pixelScale()) : 8),
    [pixelInspection, pixelScale],
  );
  const inspectPixels = () => {
    if (!imageRef.current?.naturalWidth) return;
    setScale(pixelScale());
    setTranslate({ x: 0, y: 0 });
  };
  useLayoutEffect(() => {
    const overlay = overlayRef.current;
    if (modal && overlay && !overlay.open) {
      overlay.showModal();
      closeRef.current?.focus();
      return () => overlay.close();
    }
  }, [modal]);
  const zoomIn = useCallback(
    () => setScale((value) => Math.min(value * 1.25, zoomLimit())),
    [zoomLimit],
  );
  const zoomOut = useCallback(
    () => setScale((value) => Math.max(value / 1.25, 0.25)),
    [],
  );
  const rotateCW = useCallback(() => setRotate((value) => value + 90), []);
  const reset = useCallback(() => {
    setScale(1);
    setRotate(0);
    setFlipX(1);
    setFlipY(1);
    setTranslate({ x: 0, y: 0 });
  }, []);

  const onKey = useCallback(
    (event: KeyboardEvent) => {
      const overlay = overlayRef.current;
      if (modal && !overlay?.open) return;
      const key = event.key.toLowerCase();
      const action =
        key === "escape"
          ? onClose
          : key === "+" || key === "="
            ? zoomIn
            : key === "-"
              ? zoomOut
              : key === "r"
                ? rotateCW
                : undefined;
      if (modal && action) {
        event.preventDefault();
        event.stopImmediatePropagation();
      } else if (
        modal &&
        !(event.target instanceof Node && overlay?.contains(event.target))
      ) {
        event.stopPropagation();
      }
      action?.();
    },
    [onClose, modal, rotateCW, zoomIn, zoomOut],
  );
  useEffect(() => {
    window.addEventListener("keydown", onKey, modal);
    return () => window.removeEventListener("keydown", onKey, modal);
  }, [onKey, modal]);

  useEffect(() => {
    const overlay = overlayRef.current;
    if (!overlay) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.deltaY < 0)
        setScale((value) => Math.min(value * 1.1, zoomLimit()));
      else setScale((value) => Math.max(value / 1.1, 0.25));
    };
    overlay.addEventListener("wheel", onWheel, { passive: false });
    return () => overlay.removeEventListener("wheel", onWheel);
  }, [zoomLimit]);

  const download = useCallback(async () => {
    try {
      const response = await fetch(src);
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = imageDownloadFilename(alt, blob.type);
      link.click();
      URL.revokeObjectURL(url);
    } catch {
      window.open(src, "_blank");
    }
  }, [alt, src]);
  const onPointerDown = useCallback(
    (event: React.PointerEvent) => {
      if (scale <= 1) return;
      event.preventDefault();
      (event.target as HTMLElement).setPointerCapture(event.pointerId);
      drag.current = {
        dragging: true,
        startX: event.clientX,
        startY: event.clientY,
        origX: translate.x,
        origY: translate.y,
      };
    },
    [scale, translate],
  );
  const onPointerMove = useCallback((event: React.PointerEvent) => {
    if (!drag.current.dragging) return;
    setTranslate({
      x: drag.current.origX + event.clientX - drag.current.startX,
      y: drag.current.origY + event.clientY - drag.current.startY,
    });
  }, []);

  const sourceHref = headerMeta?.sourceUrl && safeHttpUrl(headerMeta.sourceUrl);
  const sourceHost = sourceHref ? new URL(sourceHref).hostname : undefined;
  const hasExtras = Boolean(sourceHref || extraActions);

  return createPortal(
    <motion.dialog
      open={!modal}
      tabIndex={-1}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onKeyDown={modal ? (event) => event.stopPropagation() : undefined}
      ref={overlayRef}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.15 }}
      className="fixed inset-0 z-[2000] m-0 h-full w-full max-h-none max-w-none border-0 bg-black/70 p-0 text-inherit backdrop-blur-sm"
      aria-modal="true"
      aria-label="Image viewer"
    >
      <button
        type="button"
        tabIndex={-1}
        aria-label="Close image viewer"
        className="absolute inset-0 z-0 cursor-default bg-transparent"
        onClick={onClose}
      />
      <div className="pointer-events-none relative z-10 flex h-full w-full items-center justify-center overflow-hidden">
        {errorState ? (
          <div className="pointer-events-auto space-y-3 rounded-xl bg-card p-5 text-center text-foreground">
            <output className="block">{errorState.message}</output>
            <button
              type="button"
              onClick={errorState.onRetry}
              className="rounded-md bg-muted px-3 py-1.5"
            >
              重试
            </button>
          </div>
        ) : (
          <img
            referrerPolicy="no-referrer"
            key={imageKey}
            onLoad={onImageLoad}
            ref={imageRef}
            onError={onImageError}
            src={src}
            alt={alt}
            draggable
            className="chat-transparency-checkerboard pointer-events-auto max-h-[85vh] max-w-[90vw] object-contain select-none"
            style={{
              transform: `translate3d(${translate.x}px, ${translate.y}px, 0) scale3d(${scale * flipX}, ${scale * flipY}, 1) rotate(${rotate}deg)`,
              transition: drag.current.dragging
                ? "none"
                : "transform 0.2s ease",
              cursor: scale > 1 ? "grab" : "default",
            }}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={() => {
              drag.current.dragging = false;
            }}
          />
        )}
      </div>
      {headerMeta && (
        <div className="absolute top-4 left-4 z-20 max-w-[calc(100%-6rem)] rounded-xl border border-border/80 bg-card/95 px-3 py-2 text-foreground shadow-sm">
          <p className="truncate text-sm font-medium">
            {headerMeta.title || alt}
          </p>
          <p className="truncate text-xs text-muted-foreground">
            {[
              headerMeta.sourceName,
              sourceHost === headerMeta.sourceName ? undefined : sourceHost,
            ]
              .filter(Boolean)
              .join(" · ")}
            {headerMeta.dimensions
              ? ` · ${headerMeta.dimensions.width} × ${headerMeta.dimensions.height}`
              : ""}
          </p>
          {headerMeta.notice && (
            <span className="mt-1 inline-flex rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[11px] text-amber-700 dark:text-amber-300">
              {headerMeta.notice}
            </span>
          )}
        </div>
      )}
      <button
        ref={closeRef}
        type="button"
        title="关闭 (Esc)"
        onClick={onClose}
        className="absolute top-4 right-4 z-20 flex h-9 w-9 items-center justify-center rounded-full bg-black/40 text-white/80 backdrop-blur-md transition-colors hover:bg-black/60 hover:text-white"
      >
        <svg
          aria-hidden="true"
          className="h-5 w-5"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M18 6 6 18M6 6l12 12" />
        </svg>
      </button>
      <div className="absolute bottom-6 left-1/2 z-20 flex max-w-[calc(100%-1rem)] -translate-x-1/2 flex-col items-center gap-2 sm:flex-row">
        {!errorState && (
          <div className="flex max-w-full items-center gap-1 overflow-x-auto rounded-full bg-black/50 px-2 py-1.5 backdrop-blur-md">
            <ToolButton title="\u7f29\u5c0f (-)" onClick={zoomOut}>
              <path d="M5 12h14" />
            </ToolButton>
            <span className="min-w-[42px] text-center text-xs text-white/80 select-none">
              {Math.round(scale * 100)}%
            </span>
            <ToolButton title="\u653e\u5927 (+)" onClick={zoomIn}>
              <path d="M12 5v14M5 12h14" />
            </ToolButton>
            {pixelInspection && (
              <button
                type="button"
                aria-label="按原始像素大小查看 (1:1)"
                title="按原始像素大小查看"
                onClick={inspectPixels}
                className="h-8 shrink-0 rounded-full px-2 text-xs text-white/80 transition-colors hover:bg-white/15 hover:text-white"
              >
                1:1
              </button>
            )}
            <div className="mx-1 h-4 w-px bg-white/20" />
            <ToolButton
              title="\u5de6\u53f3\u7ffb\u8f6c"
              onClick={() => setFlipX((value) => value * -1)}
            >
              <path d="M8 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h3M16 3h3a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-3M12 20V4" />
            </ToolButton>
            <ToolButton
              title="\u4e0a\u4e0b\u7ffb\u8f6c"
              onClick={() => setFlipY((value) => value * -1)}
            >
              <path d="M3 8V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v3M3 16v3a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-3M4 12h16" />
            </ToolButton>
            <div className="mx-1 h-4 w-px bg-white/20" />
            <ToolButton
              title="\u9006\u65f6\u9488\u65cb\u8f6c"
              onClick={() => setRotate((value) => value - 90)}
            >
              <path d="M3.51 15a9 9 0 1 0 2.13-9.36L3 8M3 3v5h5" />
            </ToolButton>
            <ToolButton
              title="\u987a\u65f6\u9488\u65cb\u8f6c (R)"
              onClick={rotateCW}
            >
              <path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8M21 3v5h-5" />
            </ToolButton>
            <div className="mx-1 h-4 w-px bg-white/20" />
            <ToolButton title="\u91cd\u7f6e" onClick={reset}>
              <circle cx="12" cy="12" r="3" />
              <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
            </ToolButton>
            <ToolButton title="\u4e0b\u8f7d" onClick={() => void download()}>
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3" />
            </ToolButton>
          </div>
        )}
        {hasExtras && (
          <div className="flex shrink-0 items-center gap-2 rounded-full border border-border/80 bg-card px-3 py-1 text-foreground">
            {sourceHref && (
              <a
                href={sourceHref}
                target="_blank"
                rel="noopener noreferrer"
                className="whitespace-nowrap text-xs underline-offset-2 hover:underline"
              >
                查看原页
              </a>
            )}
            {extraActions}
          </div>
        )}
      </div>
    </motion.dialog>,
    document.body,
  );
}
