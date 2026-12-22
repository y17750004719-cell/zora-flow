"use client";

import { webImageProxyUrl } from "@/lib/local-media-url";
import type { WebReferenceImage } from "@zora/shared";
import { useEffect, useRef, useState } from "react";
import { ImageLightbox } from "./image-lightbox-viewer";

export function WebImageReferenceLightbox({
  image,
  token,
  canFallback,
  onClose,
  refresh,
  source,
  extraActions,
}: {
  image: WebReferenceImage;
  token: string;
  canFallback: boolean;
  onClose: () => void;
  refresh: (signal: AbortSignal) => Promise<boolean>;
  source: { href: string | undefined; name: string | undefined };
  extraActions: React.ReactNode;
}) {
  const [mode, setMode] = useState<"full" | "thumb" | "error">("full");
  const [fallbackNotice, setFallbackNotice] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const probe = useRef<AbortController | null>(null);
  const fullUrl = webImageProxyUrl(token, "full");

  useEffect(() => () => probe.current?.abort(), []);

  function startProbe() {
    probe.current?.abort();
    const controller = new AbortController();
    probe.current = controller;
    return controller.signal;
  }

  async function checkFallback() {
    if (mode !== "full") return;
    const signal = startProbe();
    try {
      const response = await fetch(fullUrl, {
        method: "HEAD",
        credentials: "omit",
        signal,
      });
      if (!signal.aborted)
        setFallbackNotice(
          response.headers.get("X-Zora-Image-Fallback") === "thumbnail",
        );
    } catch {
      // The image has already loaded. The metadata probe can fail independently.
    }
  }

  async function handleError() {
    const signal = startProbe();
    if (mode === "full" && (await refresh(signal))) return;
    if (signal.aborted) return;
    setMode(mode === "full" && canFallback ? "thumb" : "error");
  }

  return (
    <ImageLightbox
      src={mode === "thumb" ? webImageProxyUrl(token, "thumb") : fullUrl}
      alt={image.title || "参考图"}
      onClose={onClose}
      onImageLoad={() => void checkFallback()}
      onImageError={() => void handleError()}
      imageKey={`${token}:${mode}:${attempt}`}
      errorState={
        mode === "error"
          ? {
              message: "无法加载参考图。",
              onRetry: () => {
                probe.current?.abort();
                setFallbackNotice(false);
                setMode("full");
                setAttempt((previous) => previous + 1);
              },
            }
          : undefined
      }
      headerMeta={{
        title: image.title,
        sourceName: source.name,
        sourceUrl: source.href || undefined,
        notice:
          mode === "thumb" || fallbackNotice
            ? "原图受限 · 显示预览图"
            : undefined,
        dimensions:
          image.width && image.height
            ? { width: image.width, height: image.height }
            : undefined,
      }}
      extraActions={extraActions}
    />
  );
}
