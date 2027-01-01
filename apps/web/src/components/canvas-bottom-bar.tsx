"use client";

import { LocateFixed } from "lucide-react";
import { useCallback, useRef, useState } from "react";
import type { Ref } from "react";
import { CanvasBackgroundPicker } from "./canvas-background-picker";
import { CanvasPopover } from "./canvas-popover";

const ZOOM_PRESETS = [0.25, 0.5, 0.75, 1, 1.5, 2] as const;
const ZOOM_MIN = 0.1;
const ZOOM_MAX = 30;
const ZOOM_STEP = 1.1;

/* ── Types ── */
/* ── Inline SVG icons ── */
type IcoProps = {
  className?: string | undefined;
  children: React.ReactNode;
  vb?: string | undefined;
  fill?: string | undefined;
};
const Ico = ({
  className,
  children,
  vb = "0 0 16 16",
  fill = "none",
}: IcoProps) => (
  <svg aria-hidden="true" viewBox={vb} fill={fill} className={className}>
    {children}
  </svg>
);
const MinusIcon = ({ className }: { className?: string }) => (
  <Ico className={className}>
    <path
      d="M3.5 8h9"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
    />
  </Ico>
);
const PlusIcon = ({ className }: { className?: string }) => (
  <Ico className={className}>
    <path
      d="M8 3.5v9M3.5 8h9"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
    />
  </Ico>
);
const LayersIcon = ({ className }: { className?: string }) => (
  <Ico className={className} vb="0 0 20 20" fill="currentColor">
    <path d="M17.189 12.48a.65.65 0 0 1 .622 1.141l-7.5 4.1a.65.65 0 0 1-.623 0l-7.5-4.1a.65.65 0 0 1 .624-1.14L10 16.41zm0-3.036a.65.65 0 0 1 .622 1.14l-7.5 4.1a.65.65 0 0 1-.623 0l-7.5-4.1a.65.65 0 0 1 .624-1.14L10 13.374zm-7.426-7.2a.65.65 0 0 1 .549.035l7.5 4.1a.651.651 0 0 1 0 1.14l-7.5 4.101a.65.65 0 0 1-.624 0l-7.5-4.1a.651.651 0 0 1 0-1.14l7.5-4.101zM3.854 6.948 10 10.31l6.145-3.36L10 3.59z" />
  </Ico>
);
const FileIcon = ({ className }: { className?: string }) => (
  <Ico className={className} vb="0 0 24 24">
    <path
      d="M9 17h6M9 13h6M13 3H8.2c-1.12 0-1.68 0-2.108.218a2 2 0 0 0-.874.874C5 4.52 5 5.08 5 6.2v11.6c0 1.12 0 1.68.218 2.108a2 2 0 0 0 .874.874C6.52 21 7.08 21 8.2 21h7.6c1.12 0 1.68 0 2.108-.218a2 2 0 0 0 .874-.874C19 19.48 19 18.92 19 17.8V9m-6-6 6 6m-6-6v4.4c0 .56 0 .84.109 1.054a1 1 0 0 0 .437.437C13.76 9 14.04 9 14.6 9H19"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </Ico>
);
/* ── Toolbar button ── */
const btnClass =
  "flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground transition-colors";

/* ================================================================
   Main component
   ================================================================ */
export function CanvasBottomBarControls({
  zoom,
  controlsRef,
  backgroundColor,
  onZoomChange,
  onFitAll,
  onBackgroundColorChange,
  minZoom = ZOOM_MIN,
  maxZoom = ZOOM_MAX,
  layersOpen = false,
  onToggleLayers,
  filesOpen = false,
  onToggleFiles,
  leftPanelOpen = false,
  followAgent,
  onToggleFollowAgent,
}: {
  zoom: number;
  controlsRef?: Ref<HTMLDivElement>;
  backgroundColor: string;
  onZoomChange: (zoom: number) => void;
  onFitAll: () => void;
  onBackgroundColorChange: (color: string) => void;
  minZoom?: number;
  maxZoom?: number;
  layersOpen?: boolean;
  onToggleLayers?: () => void;
  filesOpen?: boolean;
  onToggleFiles?: () => void;
  leftPanelOpen?: boolean;
  followAgent?: boolean;
  onToggleFollowAgent?: () => void;
}) {
  const [zoomMenuOpen, setZoomMenuOpen] = useState(false);
  const zoomBtnRef = useRef<HTMLButtonElement>(null);
  const [bgPickerOpen, setBgPickerOpen] = useState(false);
  const handleZoomTo = (value: number) => {
    onZoomChange(Math.min(maxZoom, Math.max(minZoom, value)));
    setZoomMenuOpen(false);
  };
  const handleFitAll = () => {
    onFitAll();
    setZoomMenuOpen(false);
  };

  /* ── Toggle helpers (close sibling popovers) ── */
  const closeAllPopovers = useCallback(() => {
    setZoomMenuOpen(false);
    setBgPickerOpen(false);
  }, []);
  const toggleZoomMenu = useCallback(() => {
    const next = !zoomMenuOpen;
    closeAllPopovers();
    if (next) setZoomMenuOpen(true);
  }, [zoomMenuOpen, closeAllPopovers]);
  const handleBgPickerOpenChange = useCallback((open: boolean) => {
    if (open) setZoomMenuOpen(false);
    setBgPickerOpen(open);
  }, []);
  const handleToggleLayers = useCallback(() => {
    closeAllPopovers();
    onToggleLayers?.();
  }, [closeAllPopovers, onToggleLayers]);
  const handleToggleFiles = useCallback(() => {
    closeAllPopovers();
    onToggleFiles?.();
  }, [closeAllPopovers, onToggleFiles]);

  return (
    <div
      ref={controlsRef}
      className="canvas-bottom-bar absolute bottom-4 z-20 transition-[left] duration-200"
      style={{ left: leftPanelOpen ? 296 : 16 }}
      onKeyDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
    >
      <div className="flex items-center gap-0.5 rounded-full bg-card/90 backdrop-blur-lg border border-border px-1 py-1 shadow-card">
        <CanvasBackgroundPicker
          color={backgroundColor}
          open={bgPickerOpen}
          onOpenChange={handleBgPickerOpenChange}
          onApply={onBackgroundColorChange}
        />

        {/* ── Layers button ── */}
        <button
          type="button"
          className={`${btnClass} ${layersOpen ? "bg-muted text-foreground" : ""}`}
          onClick={handleToggleLayers}
          aria-label="Layers"
          disabled={!onToggleLayers}
          title={onToggleLayers ? "图层" : "图层（暂未开放）"}
        >
          <LayersIcon className="h-4 w-4" />
        </button>

        {/* ── Files button ── */}
        <button
          type="button"
          className={`${btnClass} ${filesOpen ? "bg-muted text-foreground" : ""}`}
          onClick={handleToggleFiles}
          aria-label="Generated files"
          disabled={!onToggleFiles}
          title={onToggleFiles ? "已生成文件" : "已生成文件（暂未开放）"}
        >
          <FileIcon className="h-3.5 w-3.5" />
        </button>

        {/* ── Divider ── */}
        <span className="mx-1 h-3 w-px bg-border" />

        {/* ── Zoom controls ── */}
        <button
          type="button"
          className={btnClass}
          onClick={() => handleZoomTo(zoom / ZOOM_STEP)}
          aria-label="Zoom out"
        >
          <MinusIcon className="h-3.5 w-3.5" />
        </button>
        <button
          ref={zoomBtnRef}
          type="button"
          className="min-w-[40px] text-center text-xs text-muted-foreground select-none cursor-pointer hover:text-foreground transition-colors"
          onClick={toggleZoomMenu}
          aria-label="Zoom level"
          aria-expanded={zoomMenuOpen}
        >
          {Math.round(zoom * 100)}%
        </button>
        <button
          type="button"
          className={btnClass}
          onClick={() => handleZoomTo(zoom * ZOOM_STEP)}
          aria-label="Zoom in"
        >
          <PlusIcon className="h-3.5 w-3.5" />
        </button>
        {onToggleFollowAgent && followAgent !== undefined && (
          <>
            <span className="mx-1 h-3 w-px bg-border" />
            <button
              type="button"
              data-workflow-neutral-menu=""
              aria-pressed={followAgent}
              title="跟随助手：开启/暂停自动聚焦助手新增节点"
              onClick={onToggleFollowAgent}
              className={`flex h-7 items-center gap-1 rounded-full px-2 text-xs hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${followAgent ? "bg-foreground/10 text-foreground" : "text-muted-foreground"}`}
            >
              <LocateFixed size={14} aria-hidden="true" />
              跟随助手
            </button>
          </>
        )}
      </div>

      {/* ── Zoom preset popover ── */}
      <CanvasPopover
        open={zoomMenuOpen}
        triggerRef={zoomBtnRef}
        onClose={() => setZoomMenuOpen(false)}
      >
        <div className="flex flex-col gap-0.5 min-w-[100px]">
          {ZOOM_PRESETS.map((v) => (
            <button
              key={v}
              type="button"
              className="px-3 py-1.5 text-xs text-left rounded-md hover:bg-muted transition-colors text-foreground"
              onClick={() => handleZoomTo(v)}
            >
              {Math.round(v * 100)}%
            </button>
          ))}
          <div className="h-px bg-border my-0.5" />
          <button
            type="button"
            className="px-3 py-1.5 text-xs text-left rounded-md hover:bg-muted transition-colors text-foreground"
            onClick={handleFitAll}
          >
            Fit All
          </button>
        </div>
      </CanvasPopover>

      {/* Files panel is now a separate left sidebar component */}
    </div>
  );
}
