"use client";

import { useEffect, useId, useRef, useState } from "react";
import {
  type CapturedVideoFrame,
  captureVideoElementFrame,
  computeTailFrameTime,
  disposeVideo,
  formatFrameTimecode,
  loadSameOriginVideoSource,
  openVideo,
} from "../utils/video-frame-extract";

const control =
  "rounded-md border border-border px-3 py-1.5 text-sm hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";

export function VideoFramePickerDialog({
  assetId,
  accessToken,
  videoLabel,
  onClose,
  onExtract,
}: {
  assetId: string;
  accessToken: string;
  videoLabel: string;
  onClose: () => void;
  onExtract: (frame: CapturedVideoFrame, signal: AbortSignal) => Promise<void>;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const lifetime = useRef<AbortController>(null);
  const extracting = useRef(false);
  const [saving, setSaving] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [error, setError] = useState("");
  const [metadata, setMetadata] = useState<{
    duration: number;
    width: number;
    height: number;
  }>();
  const titleId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const controller = new AbortController();
    lifetime.current = controller;
    let release: (() => void) | undefined;
    setError("");
    setMetadata(undefined);
    setTime(0);
    const load = async () => {
      try {
        const source = await loadSameOriginVideoSource(
          assetId,
          accessToken,
          controller.signal,
        );
        if (controller.signal.aborted) {
          source.release();
          return;
        }
        release = source.release;
        await openVideo(video, source.url, controller.signal);
        if (!controller.signal.aborted)
          setMetadata({
            duration: video.duration,
            width: video.videoWidth,
            height: video.videoHeight,
          });
      } catch (cause) {
        if (controller.signal.aborted) return;
        disposeVideo(video);
        release?.();
        release = undefined;
        setError(
          cause instanceof Error ? cause.message : "视频加载失败，请重试。",
        );
      }
    };
    void load();
    return () => {
      controller.abort();
      disposeVideo(video);
      release?.();
    };
  }, [accessToken, assetId]);

  const seek = (next: number) => {
    const video = videoRef.current;
    if (!video || !metadata || extracting.current) return;
    video.pause();
    video.currentTime = Math.max(
      0,
      Math.min(next, computeTailFrameTime(metadata.duration)),
    );
    setTime(video.currentTime);
  };
  const togglePlay = async () => {
    const video = videoRef.current;
    if (!video || !metadata || extracting.current) return;
    if (!video.paused) video.pause();
    else {
      try {
        await video.play();
      } catch (cause) {
        if (!lifetime.current?.signal.aborted)
          setError(cause instanceof Error ? cause.message : "无法播放视频。");
      }
    }
  };
  const extract = async () => {
    const video = videoRef.current;
    const signal = lifetime.current?.signal;
    if (!video || !metadata || !signal || extracting.current) return;
    extracting.current = true;
    setSaving(true);
    setError("");
    try {
      const frame = await captureVideoElementFrame(
        video,
        video.currentTime,
        signal,
      );
      await onExtract(frame, signal);
      if (!signal.aborted) onClose();
    } catch (cause) {
      if (!signal.aborted)
        setError(
          cause instanceof Error ? cause.message : "视频抽帧失败，请重试。",
        );
    } finally {
      extracting.current = false;
      if (!signal.aborted) setSaving(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      data-video-frame-dialog=""
      aria-labelledby={titleId}
      className="pointer-events-auto m-auto w-[min(680px,calc(100vw-32px))] max-h-[calc(100dvh-32px)] overflow-auto rounded-xl border border-border bg-card p-4 text-foreground shadow-card backdrop:bg-black/60"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onKeyDown={(event) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        event.stopPropagation();
        const step = event.shiftKey ? 0.5 : 1 / 30;
        seek(
          (videoRef.current?.currentTime ?? time) +
            (event.key === "ArrowRight" ? step : -step),
        );
      }}
    >
      <div className="flex items-center justify-between gap-3">
        <h2 id={titleId} className="truncate text-sm font-medium">
          时间轴精准抽帧 · {videoLabel}
        </h2>
        <button type="button" className={control} onClick={onClose}>
          关闭
        </button>
      </div>
      <video
        muted
        ref={videoRef}
        aria-label="待抽帧视频预览"
        className="my-3 block h-[min(46vh,360px)] w-full rounded-lg bg-black object-contain"
        onTimeUpdate={(event) => setTime(event.currentTarget.currentTime)}
        onSeeked={(event) => setTime(event.currentTarget.currentTime)}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => setPlaying(false)}
      />
      {error && (
        <p role="alert" className="mb-2 text-sm">
          {error}
        </p>
      )}
      {!metadata && !error && (
        <output className="mb-2 block text-sm text-muted-foreground">
          正在读取视频…
        </output>
      )}
      <input
        type="range"
        aria-label="视频时间轴"
        className="w-full accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        min={0}
        max={metadata ? computeTailFrameTime(metadata.duration) : 0}
        step={0.001}
        value={Math.min(
          time,
          metadata ? computeTailFrameTime(metadata.duration) : 0,
        )}
        disabled={!metadata || saving}
        onChange={(event) => seek(event.currentTarget.valueAsNumber)}
      />
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button
          type="button"
          className={control}
          disabled={!metadata || saving}
          onClick={() => void togglePlay()}
        >
          {playing ? "暂停" : "播放"}
        </button>
        <span className="text-xs tabular-nums text-muted-foreground">
          {formatFrameTimecode(time)} /{" "}
          {formatFrameTimecode(metadata?.duration ?? 0)}
          {metadata ? ` · ${metadata.width} × ${metadata.height}` : ""}
        </span>
        <button
          type="button"
          disabled={!metadata || saving}
          className={`${control} ml-auto bg-foreground/10`}
          onClick={() => void extract()}
        >
          {saving ? "正在提取…" : "提取到画布"}
        </button>
      </div>
    </dialog>
  );
}
