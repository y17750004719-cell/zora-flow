"use client";

import { Download, Image as ImageIcon, Video } from "lucide-react";
import { memo, useCallback, useEffect, useRef, useState } from "react";

import {
  type ImageArtifact,
  type VideoArtifact,
  redactMediaDetailText,
} from "@zora/shared";
import { imageDownloadFilename } from "../../lib/image-download-filename";
import { localMediaUrl } from "../../lib/local-media-url";
import { getAssetUrl } from "../../lib/server-api";
import { useToast } from "../toast";
import { GenerationOverlay } from "../ui/motif/generation-overlay";
import { useChatCanvasActions } from "./chat-canvas-actions-context";
import { formatModelDisplayName } from "./utils";

export const MediaShimmer = memo(function MediaShimmer({
  isVideoTool,
  toolCallId,
  aspectRatio,
  modelName,
  statusText,
}: {
  isVideoTool: boolean;
  toolCallId: string;
  aspectRatio: string;
  modelName?: string;
  statusText?: string;
}) {
  const ratio = aspectRatio.replace(":", " / ");
  const label = isVideoTool ? "视频生成中" : "图片生成中";
  return (
    <div
      className="w-full overflow-hidden rounded-xl border border-border"
      style={isVideoTool ? undefined : { maxWidth: `calc(280px * ${ratio})` }}
    >
      <GenerationOverlay
        pending
        seed={toolCallId}
        className="max-h-[280px] w-full"
        style={{ aspectRatio: ratio }}
        loadingLabel={label}
        loadingText={statusText ?? `${label}...`}
      />
      {modelName && (
        <div className="truncate px-3 py-2 text-[11px] text-muted-foreground">
          {formatModelDisplayName(modelName)}
        </div>
      )}
    </div>
  );
});

export const MediaErrorCard = memo(function MediaErrorCard({
  isVideoTool,
  error,
}: { isVideoTool: boolean; error: string }) {
  return (
    <div className="rounded-xl border border-border bg-muted/30 p-3">
      <div className="flex items-start gap-2.5">
        <div className="mt-0.5 shrink-0 rounded-lg bg-foreground/10 p-1.5 text-muted-foreground">
          {isVideoTool ? (
            <Video className="h-4 w-4" />
          ) : (
            <ImageIcon className="h-4 w-4" />
          )}
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold text-foreground">
            {isVideoTool ? "视频生成失败" : "图片生成失败"}
          </div>
          <div className="mt-0.5 line-clamp-2 text-[12px] text-muted-foreground">
            {error}
          </div>
        </div>
      </div>
    </div>
  );
});

function CanvasLocation({
  artifact,
}: { artifact: ImageArtifact | VideoArtifact }) {
  const actions = useChatCanvasActions();
  const [missing, setMissing] = useState(false);
  const toast = useToast(true);
  return (
    <>
      {artifact.canvasInsertError && (
        <p className="text-xs text-muted-foreground">
          已生成，但未上画布：
          {redactMediaDetailText(artifact.canvasInsertError).replace(
            /\/(?:Users|home|Volumes|private|tmp)\/[^\s]*/g,
            "[已隐藏]",
          )}
        </p>
      )}
      {artifact.canvasNodeId && actions?.onFocusCanvasNode && (
        <button
          type="button"
          className="rounded px-1 py-0.5 text-xs text-muted-foreground hover:bg-foreground/[0.05]"
          onClick={() => {
            const notFound =
              actions.onFocusCanvasNode?.(artifact.canvasNodeId as string) ===
              false;
            setMissing(notFound && !toast);
            if (notFound) toast?.toast("当前画布未找到该作品节点", "info");
          }}
        >
          定位到画布
        </button>
      )}
      {missing && (
        <output className="block text-xs text-muted-foreground">
          当前画布未找到该作品节点
        </output>
      )}
    </>
  );
}

export const ImageArtifactCard = memo(function ImageArtifactCard({
  artifact,
  cardTitle,
  modelName,
  aspectRatio,
  hasDetails,
  expanded,
  detailsId,
  onOpenPanel,
  accessToken,
}: {
  artifact: ImageArtifact;
  cardTitle: string;
  modelName?: string;
  aspectRatio: string;
  hasDetails: boolean;
  expanded: boolean;
  detailsId: string;
  onOpenPanel: () => void;
  accessToken?: string;
}) {
  const artifactUrl = localMediaUrl(artifact.url, artifact.assetId);
  const displayTitle = redactMediaDetailText(artifact.title ?? cardTitle);
  const normalized = (value: string) =>
    value.normalize("NFKC").replace(/\s+/g, " ").trim().toLocaleLowerCase();
  const showModelName =
    modelName &&
    normalized(displayTitle) !== normalized(formatModelDisplayName(modelName));
  const [src, setSrc] = useState(artifactUrl);
  const [refreshAttempted, setRefreshAttempted] = useState(false);
  const imageRef = useRef<HTMLImageElement>(null);
  const [actualRatio, setActualRatio] = useState(aspectRatio);

  useEffect(() => {
    setSrc(artifactUrl);
    setRefreshAttempted(false);
    setActualRatio(ratioFor(artifact.width, artifact.height) ?? aspectRatio);
  }, [artifactUrl, artifact.width, artifact.height, aspectRatio]);

  const refresh = useCallback(async () => {
    if (!artifact.assetId || !accessToken) return;
    try {
      const result = await getAssetUrl(accessToken, artifact.assetId);
      setSrc(result.url);
    } catch {
      // The existing URL remains visible when refresh fails.
    }
  }, [accessToken, artifact.assetId]);

  const onImageLoad = useCallback(
    (image: HTMLImageElement) => {
      setActualRatio(
        ratioFor(image.naturalWidth, image.naturalHeight) ?? aspectRatio,
      );
    },
    [aspectRatio],
  );
  useEffect(() => {
    if (imageRef.current?.complete) onImageLoad(imageRef.current);
  }, [onImageLoad]);

  const [width = 1, height = 1] = actualRatio.split(":").map(Number);
  const maxWidth =
    width > 0 && height > 0
      ? Math.max(1, Math.round((280 * width) / height))
      : 280;
  return (
    <div className="group">
      <div
        className="relative max-w-full overflow-hidden rounded-xl border border-border"
        style={{ width: `min(100%, ${maxWidth}px)` }}
      >
        <button
          type="button"
          aria-label={`View ${redactMediaDetailText(artifact.title ?? "generated image")}`}
          aria-expanded={hasDetails ? expanded : undefined}
          aria-controls={hasDetails ? detailsId : undefined}
          onClick={onOpenPanel}
          className="block max-h-[280px] w-full overflow-hidden chat-transparency-checkerboard p-0 text-left"
          style={{ aspectRatio: actualRatio.replace(":", " / ") }}
        >
          <img
            ref={imageRef}
            src={src}
            alt={redactMediaDetailText(artifact.title ?? "Generated image")}
            className="h-full w-full object-contain"
            loading="lazy"
            onLoad={(event) => onImageLoad(event.currentTarget)}
            onError={() => {
              if (!refreshAttempted && artifact.assetId && accessToken) {
                setRefreshAttempted(true);
                void refresh();
              }
            }}
          />
        </button>
        <button
          type="button"
          onClick={() => {
            void fetch(src)
              .then((response) => response.blob())
              .then((blob) => {
                const url = URL.createObjectURL(blob);
                const anchor = document.createElement("a");
                anchor.href = url;
                anchor.download = imageDownloadFilename(
                  artifact.title ?? "generated-image",
                  blob.type || artifact.mimeType,
                );
                anchor.click();
                URL.revokeObjectURL(url);
              })
              .catch(() => window.open(src, "_blank"));
          }}
          className="absolute bottom-2 right-2 flex h-7 w-7 items-center justify-center rounded-lg bg-white/20 text-white opacity-0 backdrop-blur-sm transition-opacity group-hover:opacity-100"
          title="下载图片"
          aria-label="Download image"
        >
          <Download className="h-3.5 w-3.5" />
        </button>
      </div>
      <CanvasLocation artifact={artifact} />
      <div className="mt-2">
        <div className="line-clamp-1 text-sm font-semibold text-foreground">
          {displayTitle}
        </div>
        {(showModelName || hasDetails) && (
          <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-muted-foreground">
            {showModelName && (
              <span className="truncate">
                {formatModelDisplayName(modelName)}
              </span>
            )}
            {hasDetails && (
              <>
                {showModelName && <span>·</span>}
                <button
                  type="button"
                  onClick={onOpenPanel}
                  aria-expanded={expanded}
                  aria-controls={detailsId}
                  className="hover:text-foreground"
                >
                  {expanded ? "收起详情" : "查看详情"}
                </button>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
});

function ratioFor(width: number, height: number): string | undefined {
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  )
    return undefined;
  const ratio = width / height;
  for (const value of [1, 16 / 9, 9 / 16, 4 / 3, 3 / 4, 3 / 2, 2 / 3]) {
    if (Math.abs(ratio - value) < 0.01)
      return value === 1
        ? "1:1"
        : value === 16 / 9
          ? "16:9"
          : value === 9 / 16
            ? "9:16"
            : value === 4 / 3
              ? "4:3"
              : value === 3 / 4
                ? "3:4"
                : value === 3 / 2
                  ? "3:2"
                  : "2:3";
  }
  const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
  const divisor = gcd(width, height);
  return `${width / divisor}:${height / divisor}`;
}

export function VideoArtifactCard({
  artifact,
  accessToken,
}: { artifact: VideoArtifact; accessToken?: string | undefined }) {
  const url = localMediaUrl(artifact.url, artifact.assetId);
  const [src, setSrc] = useState(url);
  const [retried, setRetried] = useState(false);
  const [downloadError, setDownloadError] = useState("");
  async function download() {
    try {
      let response = await fetch(src);
      if (
        (response.status === 401 || response.status === 403) &&
        artifact.assetId &&
        accessToken
      ) {
        const refreshed = await getAssetUrl(accessToken, artifact.assetId);
        setSrc(refreshed.url);
        response = await fetch(refreshed.url);
      }
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const blob = await response.blob();
      const blobUrl = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = blobUrl;
      const mime = (blob.type || artifact.mimeType)
        .split(";", 1)[0]
        ?.toLowerCase();
      const extension =
        mime === "video/webm"
          ? "webm"
          : mime === "video/quicktime"
            ? "mov"
            : "mp4";
      const stem =
        (artifact.title ?? "video")
          .replace(/[\\/:*?"<>|]/g, "_")
          .replace(/\.(?:mp4|webm|mov)$/i, "") || "video";
      anchor.download = `${stem}.${extension}`;
      anchor.click();
      URL.revokeObjectURL(blobUrl);
      setDownloadError("");
    } catch {
      setDownloadError("下载失败，请重试。");
    }
  }
  useEffect(() => {
    setSrc(url);
    setRetried(false);
  }, [url]);
  return (
    <div className="max-w-md overflow-hidden rounded-xl border border-border bg-muted/30">
      {/* Generated video may not have a caption track. */}
      {/* biome-ignore lint/a11y/useMediaCaption: Captions are not supplied by generation providers. */}
      <video
        controls
        playsInline
        preload="metadata"
        src={src}
        className="w-full"
        onError={() => {
          if (!retried && artifact.assetId && accessToken) {
            setRetried(true);
            void getAssetUrl(accessToken, artifact.assetId)
              .then((result) => setSrc(result.url))
              .catch((error: unknown) =>
                console.warn("Video URL refresh failed", error),
              );
          }
        }}
      />
      <div className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
        <span className="truncate">
          {redactMediaDetailText(artifact.title ?? "生成完成")}
        </span>
        <button
          type="button"
          onClick={() => void download()}
          aria-label="下载视频"
          className="text-muted-foreground hover:text-foreground"
        >
          <Download className="size-4" />
        </button>
      </div>
      <CanvasLocation artifact={artifact} />
      {downloadError && (
        <p className="px-3 pb-2 text-xs text-muted-foreground">
          {downloadError}
        </p>
      )}
    </div>
  );
}
