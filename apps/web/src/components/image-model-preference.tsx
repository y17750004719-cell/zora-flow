"use client";

import { SegmentedPlatePicker } from "@/components/ui/motif/resolution-picker";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useImageModelPreference } from "../hooks/use-image-model-preference";
import { useVideoModelPreference } from "../hooks/use-video-model-preference";
import { ImagePreferenceTab } from "./media/image-preference-tab";
import { VideoPreferenceTab } from "./media/video-preference-tab";

export function ImageModelPreferencePopover({
  open,
  onClose,
  anchorRef,
  nativeAvailable = false,
  nativeEngine = "codex",
}: {
  open: boolean;
  onClose: () => void;
  anchorRef: React.RefObject<HTMLElement | null>;
  nativeAvailable?: boolean;
  nativeEngine?: "codex" | "antigravity-acp";
}) {
  const [activeTab, setActiveTab] = useState<"image" | "video">("image");
  const image = useImageModelPreference(
    open && activeTab === "image",
    open && activeTab === "image",
    nativeAvailable,
  );
  const video = useVideoModelPreference(
    open && activeTab === "video",
    open && activeTab === "video",
  );
  const current = activeTab === "image" ? image : video;
  const automatic = current.preference.mode === "auto";
  const popoverRef = useRef<HTMLDialogElement>(null);
  const [pos, setPos] = useState<{
    top: number;
    left: number;
    above: boolean;
    maxHeight: number;
  } | null>(null);

  // Calculate position — auto-detect direction based on available space
  useLayoutEffect(() => {
    if (!open || !anchorRef.current) return;

    const updatePosition = () => {
      const rect = anchorRef.current?.getBoundingClientRect();
      if (!rect) return;
      const spaceBelow = window.innerHeight - rect.bottom;
      const openAbove = spaceBelow < 400 && rect.top > spaceBelow;
      setPos({
        top: openAbove ? rect.top - 8 : rect.bottom + 8,
        left: Math.min(
          Math.max(8, rect.right - 380),
          Math.max(8, window.innerWidth - 388),
        ),
        maxHeight: Math.max(80, (openAbove ? rect.top : spaceBelow) - 16),
        above: openAbove,
      });
    };
    updatePosition();
    window.addEventListener("resize", updatePosition);
    return () => window.removeEventListener("resize", updatePosition);
  }, [open, anchorRef]);

  // Close on outside click
  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (
        popoverRef.current &&
        !popoverRef.current.contains(e.target as Node) &&
        anchorRef.current &&
        !anchorRef.current.contains(e.target as Node)
      ) {
        onClose();
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open, onClose, anchorRef]);

  // Close on Escape
  useEffect(() => {
    if (!open) return;
    const handler = (e: KeyboardEvent) => {
      if (
        e.key === "Escape" &&
        !(
          e.target instanceof Element &&
          e.target.closest('[data-slot="model-select-popup"]')
        )
      ) {
        onClose();
        anchorRef.current?.focus();
      }
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [open, onClose, anchorRef]);

  useEffect(() => {
    if (open && pos) popoverRef.current?.focus();
  }, [open, pos]);
  if (!open || !pos) return null;

  return createPortal(
    <dialog
      data-native-chat-portal="true"
      ref={popoverRef}
      open
      aria-label="设置偏好"
      style={{
        top: pos.above ? undefined : pos.top,
        bottom: pos.above ? window.innerHeight - pos.top : undefined,
        left: pos.left,
        maxHeight: pos.maxHeight,
      }}
      className="fixed right-auto z-[9999] m-0 flex w-[380px] max-w-[calc(100vw-16px)] flex-col overflow-hidden rounded-xl border-[0.5px] border-border bg-card shadow-card outline-none"
    >
      <div className="space-y-3 border-b border-border p-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold">设置偏好</h2>
          {
            <button
              type="button"
              role="switch"
              aria-checked={automatic}
              onClick={() => {
                if (
                  automatic &&
                  activeTab === "image" &&
                  nativeAvailable &&
                  !image.models.length &&
                  !image.preference.models.length
                )
                  image.setMode("agent-native");
                else current.setMode(automatic ? "manual" : "auto");
              }}
              disabled={
                automatic &&
                current.models.length === 0 &&
                current.preference.models.length === 0 &&
                !(activeTab === "image" && nativeAvailable)
              }
              className="flex items-center gap-2 rounded-md px-1 py-1 text-xs focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50"
            >
              自动
              <span
                aria-hidden="true"
                className={`inline-flex h-5 w-9 items-center rounded-full p-1 transition-colors ${automatic ? "bg-foreground" : "bg-muted"}`}
              >
                <span
                  className={`size-3 rounded-full shadow-sm transition-transform motion-reduce:transition-none ${automatic ? "translate-x-4 bg-background" : "bg-foreground"}`}
                />
              </span>
            </button>
          }
        </div>
        <SegmentedPlatePicker
          aria-label="媒体类型"
          value={activeTab}
          options={[
            { value: "image", label: "生图偏好" },
            { value: "video", label: "视频偏好" },
          ]}
          onChange={setActiveTab}
          size="sm"
        />
      </div>
      <div className="min-h-0 overflow-y-auto p-3">
        {automatic && (
          <p className="mb-3 text-xs text-muted-foreground">
            由 Agent 按本轮任务和素材选择模型及参数，已保存的手动偏好不会更改。
          </p>
        )}
        {image.preference.mode === "manual" && activeTab === "image" && (
          <p className="mb-3 text-xs text-muted-foreground">
            已锁定此模型，未说明时沿用下方默认参数；对话中提出透明背景、比例、清晰度等要求时，Agent
            可按需单次调整。
          </p>
        )}
        {activeTab === "image" ? (
          <ImagePreferenceTab
            state={image}
            nativeAvailable={nativeAvailable}
            nativeEngine={nativeEngine}
            portalContainer={popoverRef}
          />
        ) : (
          <VideoPreferenceTab
            state={video}
            disabled={automatic}
            portalContainer={popoverRef}
          />
        )}
      </div>
    </dialog>,
    document.body,
  );
}
