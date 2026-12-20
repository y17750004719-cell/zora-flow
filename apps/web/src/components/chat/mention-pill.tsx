"use client";

import type { MessageMention } from "@zora/shared";
import React, { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { localMediaUrl } from "../../lib/local-media-url";
import { getAssetUrl } from "../../lib/server-api";

type MentionPillProps = { mention: MessageMention; accessToken?: string };

export const MentionPill = React.memo(function MentionPill({
  mention,
  accessToken,
}: MentionPillProps) {
  const [preview, setPreview] = useState<{
    x: number;
    y: number;
    above: boolean;
  } | null>(null);
  const fileUrl =
    mention.mentionType === "brand-kit-asset" && mention.fileUrl
      ? localMediaUrl(mention.fileUrl)
      : undefined;
  const [displayUrl, setDisplayUrl] = useState(fileUrl ?? "");
  const [loadError, setLoadError] = useState(false);
  const refreshAttempted = React.useRef(false);
  React.useEffect(() => {
    setDisplayUrl(fileUrl ?? "");
    setLoadError(false);
    refreshAttempted.current = false;
  }, [fileUrl]);
  useEffect(() => {
    if (!preview) return;
    const close = () => setPreview(null);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [preview]);
  const showPreview = useCallback(
    (
      event:
        | React.MouseEvent<HTMLButtonElement>
        | React.FocusEvent<HTMLButtonElement>,
    ) => {
      if (!displayUrl) return;
      const rect = event.currentTarget.getBoundingClientRect();
      const above = rect.top >= window.innerHeight - rect.bottom;
      setPreview({
        x: rect.left + rect.width / 2,
        y: above ? rect.top - 8 : rect.bottom + 8,
        above,
      });
    },
    [displayUrl],
  );

  const refreshUrl = useCallback(() => {
    if (
      refreshAttempted.current ||
      !accessToken ||
      mention.mentionType !== "brand-kit-asset"
    ) {
      setLoadError(true);
      return;
    }
    refreshAttempted.current = true;
    void getAssetUrl(accessToken, mention.id)
      .then((result) => {
        setDisplayUrl(result.url);
        setLoadError(false);
      })
      .catch(() => setLoadError(true));
  }, [accessToken, mention]);

  return (
    <>
      <button
        type="button"
        className={`mx-0.5 inline-flex h-[23px] cursor-help items-center gap-1 border-0 bg-transparent p-0 align-middle font-[inherit] text-inherit ${
          mention.mentionType === "skill"
            ? "rounded-md px-0.5 text-blue-600 dark:text-blue-300"
            : "rounded-md border border-border bg-card px-1.5 text-foreground"
        }`}
        onMouseEnter={showPreview}
        onMouseLeave={() => setPreview(null)}
        onFocus={showPreview}
        onBlur={() => setPreview(null)}
        onClick={showPreview}
        title={mention.label}
      >
        {mention.mentionType === "brand-kit-asset" &&
        displayUrl &&
        !loadError ? (
          <img
            src={displayUrl}
            alt=""
            className="h-5 w-5 shrink-0 rounded object-cover"
            onError={refreshUrl}
          />
        ) : mention.mentionType === "brand-kit-asset" && loadError ? (
          <span
            className="flex h-5 w-5 shrink-0 items-center justify-center rounded bg-muted text-muted-foreground"
            aria-label="Image unavailable"
          >
            <svg
              aria-hidden="true"
              className="h-3 w-3 opacity-50"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
            >
              <path d="m2.25 15.75 5.159-5.159a2.25 2.25 0 0 1 3.182 0l5.159 5.159m-1.5-1.5 1.409-1.409a2.25 2.25 0 0 1 3.182 0l2.909 2.909m-18 3.75h16.5a1.5 1.5 0 0 0 1.5-1.5V6a1.5 1.5 0 0 0-1.5-1.5H3.75A1.5 1.5 0 0 0 2.25 6v12a1.5 1.5 0 0 0 1.5 1.5Z" />
            </svg>
          </span>
        ) : mention.mentionType === "skill" ? (
          <SkillIcon />
        ) : null}
        <span className="max-w-[130px] truncate text-[11px] leading-none">
          {mention.label}
        </span>
      </button>
      {preview &&
        displayUrl &&
        !loadError &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            className="pointer-events-none fixed z-[1500] rounded-lg border border-border bg-card p-1.5 shadow-xl"
            style={{
              left: preview.x,
              top: preview.above ? preview.y : undefined,
              bottom: preview.above
                ? undefined
                : `${window.innerHeight - preview.y}px`,
              transform: preview.above
                ? "translate(-50%, -100%)"
                : "translate(-50%, 0)",
            }}
          >
            <img
              src={displayUrl}
              alt={mention.label}
              className="max-h-[260px] max-w-[300px] rounded-md object-contain"
            />
          </div>,
          document.body,
        )}
    </>
  );
});

function SkillIcon() {
  return (
    <svg
      aria-hidden="true"
      className="h-4 w-4 shrink-0"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinejoin="round"
    >
      <path d="m12 3 8 5v8l-8 5-8-5V8l8-5Z" />
      <path d="m4 8 8 5 8-5M12 13v8" />
    </svg>
  );
}
