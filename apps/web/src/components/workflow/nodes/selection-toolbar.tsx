import { useComposerBoundary } from "@/components/canvas/composer-boundary";
import { PhotoCraftIcon } from "@/components/icons/photocraft-icon";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { imageDownloadFilename } from "@/lib/image-download-filename";
import { assetDownloadUrl } from "@/lib/local-media-url";
import type { ImageUpscaleResolution } from "@zora/shared";
import {
  Check,
  Download,
  Film,
  MoreHorizontal,
  Settings2,
  SplitSquareHorizontal,
} from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import type { WorkflowOutput } from "../types";
import type { ImageAction } from "../utils/image-action";
import {
  type SelectionTool,
  type SelectionToolPreference,
  allSelectionTools,
  selectionTools,
} from "../utils/selection-tools";

const selectionToolbarHeight = 42;
const control =
  "inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent disabled:hover:text-muted-foreground";

type UpscaleApiMenu = {
  support: { supports2k: boolean; supports4k: boolean; supports8k: boolean };
  lastResolution?: ImageUpscaleResolution;
  onSelect(resolution: ImageUpscaleResolution, trigger: HTMLElement): void;
  onOpenSettings(trigger: HTMLElement): void;
};

export function SelectionToolbar({
  x,
  top,
  assetId,
  mimeType = "image/png",
  video,
  preference,
  outputs,
  currentOutputId,
  onSelectOutput,
  onCrop,
  onMarkers,
  onRelight,
  onMultiAngle,
  onEditLayers,
  onPhotoCraft,
  onDownload,
  onCompareOriginal,
  onAction,
  onSettings,
  blocked = false,
  busy = false,
  disabledActions,
  upscaleApiMenu,
  minimal = false,
  onMenuOpenChange,
  onExtractFirstFrame,
  onExtractLastFrame,
  onOpenFramePicker,
  extractingFrame,
}: {
  minimal?: boolean;
  onExtractFirstFrame?: (() => void) | undefined;
  onExtractLastFrame?: (() => void) | undefined;
  onOpenFramePicker?: (() => void) | undefined;
  extractingFrame?: boolean;
  onMenuOpenChange?: ((open: boolean) => void) | undefined;
  x: number;
  top: number;
  assetId: string;
  mimeType?: string | undefined;
  video: boolean;
  preference: SelectionToolPreference;
  outputs?: WorkflowOutput[] | undefined;
  currentOutputId?: string | undefined;
  onSelectOutput: (id: string) => void;
  onCrop?: () => void;
  onMarkers?: (() => void) | undefined;
  onRelight?: (() => void) | undefined;
  onMultiAngle?: (() => void) | undefined;
  onPhotoCraft?: (() => void) | undefined;
  onEditLayers?: (() => void) | undefined;
  onDownload?: (() => void) | undefined;
  onCompareOriginal?: (() => void) | undefined;
  onAction: (action: ImageAction, trigger: HTMLElement) => void;
  onSettings: (trigger: HTMLElement) => void;
  blocked?: boolean;
  busy?: boolean;
  disabledActions?: ReadonlySet<ImageAction>;
  upscaleApiMenu?: UpscaleApiMenu;
}) {
  const moreRef = useRef<HTMLButtonElement>(null);
  const configuredPinned =
    onEditLayers && !preference.pinned.includes("decompose")
      ? ["decompose" as const, ...preference.pinned]
      : preference.pinned;
  const pinned = minimal ? ["download" as const] : configuredPinned;
  const moreTools = minimal
    ? []
    : allSelectionTools.filter((id) => !pinned.includes(id));
  const download = assetDownloadUrl(assetId);
  const filename = imageDownloadFilename("image", mimeType);
  const collisionBoundary = useComposerBoundary();
  const toolbarRef = useRef<HTMLDivElement>(null);
  const [boundaryWidth, setBoundaryWidth] = useState(0);
  const [toolbarWidth, setToolbarWidth] = useState(0);
  useLayoutEffect(() => {
    const toolbar = toolbarRef.current;
    const boundary = collisionBoundary ?? toolbar?.parentElement;
    if (!boundary || !toolbar) return;
    const measure = () => {
      setBoundaryWidth(boundary.clientWidth);
      setToolbarWidth(toolbar.offsetWidth);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(boundary);
    observer.observe(toolbar);
    return () => observer.disconnect();
  }, [collisionBoundary]);
  const half = toolbarWidth / 2;
  const left = boundaryWidth
    ? Math.min(Math.max(x, half + 8), Math.max(half, boundaryWidth - half - 8))
    : x;
  const visualActions = {
    markers: onMarkers,
    relight: onRelight,
    multiangle: onMultiAngle,
  };
  const isToolDisabled = (id: SelectionTool) =>
    blocked ||
    (mimeType === "image/svg+xml" && id !== "download" && id !== "crop") ||
    (id === "markers" || id === "relight" || id === "multiangle"
      ? busy || !visualActions[id]
      : id === "crop"
        ? busy
        : id !== "download" && (busy || disabledActions?.has(id) === true));
  const stopDownload = (event: React.MouseEvent<HTMLAnchorElement>) => {
    if (blocked) event.preventDefault();
  };
  const run = (
    id: Exclude<SelectionTool, "download">,
    trigger: HTMLElement,
  ) => {
    if (id === "crop") onCrop?.();
    else if (id === "decompose" && onEditLayers) onEditLayers();
    else if (id === "markers" || id === "relight" || id === "multiangle")
      visualActions[id]?.();
    else onAction(id, trigger);
  };
  const renderResolutionItems = () =>
    (["2k", "4k", "8k"] as const).map((resolution) => {
      const supported =
        upscaleApiMenu?.support[`supports${resolution}`] ?? false;
      return (
        <DropdownMenuItem
          key={resolution}
          disabled={!supported || isToolDisabled("upscale")}
          title={
            !supported
              ? `当前模型不支持 ${resolution.toUpperCase()}`
              : undefined
          }
          aria-label={
            !supported
              ? `${resolution.toUpperCase()}，当前模型不支持`
              : resolution.toUpperCase()
          }
          onClick={(event) =>
            upscaleApiMenu?.onSelect(resolution, event.currentTarget)
          }
          className="justify-between"
        >
          <span className="flex items-center gap-2">
            {supported && upscaleApiMenu?.lastResolution === resolution ? (
              <Check className="size-3.5 text-primary" />
            ) : (
              <span className="size-3.5" />
            )}
            {resolution.toUpperCase()}
          </span>
          <span className="text-xs text-muted-foreground">
            {!supported
              ? "不支持"
              : upscaleApiMenu?.lastResolution === resolution
                ? "上次"
                : ""}
          </span>
        </DropdownMenuItem>
      );
    });
  return (
    <div
      ref={toolbarRef}
      role="toolbar"
      aria-label={video ? "视频工具" : "图片工具"}
      data-workflow-neutral-menu=""
      className="nodrag nopan nowheel pointer-events-auto absolute z-[101] flex w-max max-w-[calc(100vw-24px)] items-center gap-1 rounded-xl border border-border bg-card/95 px-1 shadow-card backdrop-blur-lg motion-safe:transition-opacity"
      style={{
        left,
        maxWidth: boundaryWidth ? Math.max(0, boundaryWidth - 16) : undefined,
        height: selectionToolbarHeight,
        top: top - selectionToolbarHeight - 8,
        transform: "translateX(-50%)",
      }}
      onPointerDown={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (
          video &&
          (event.metaKey || event.ctrlKey) &&
          ["d", "z"].includes(event.key.toLowerCase())
        )
          return;
        event.stopPropagation();
      }}
      onWheel={(event) => event.stopPropagation()}
    >
      {video ? (
        <>
          {outputs && outputs.length > 1 && (
            <div className="flex min-w-0 gap-1 overflow-x-auto">
              {outputs.map((output, index) => (
                <button
                  key={output.id}
                  type="button"
                  className={control}
                  disabled={blocked}
                  aria-label={`选择第 ${index + 1} 个生成结果`}
                  aria-pressed={output.id === currentOutputId}
                  onClick={() => onSelectOutput(output.id)}
                >
                  {index + 1}
                </button>
              ))}
            </div>
          )}
          {onOpenFramePicker && (
            <DropdownMenu>
              <DropdownMenuTrigger
                disabled={blocked || extractingFrame}
                className={`${control} w-auto gap-1 px-1.5 text-xs`}
              >
                <Film size={15} aria-hidden="true" />
                {extractingFrame ? "正在抽帧…" : "抽帧"}
              </DropdownMenuTrigger>
              <DropdownMenuContent
                data-workflow-neutral-menu=""
                collisionBoundary={collisionBoundary}
                positionerClassName="z-[110]"
                className="motion-reduce:animate-none"
                align="center"
                sideOffset={6}
              >
                <DropdownMenuItem onClick={onExtractFirstFrame}>
                  提取首帧
                </DropdownMenuItem>
                <DropdownMenuItem onClick={onExtractLastFrame}>
                  提取尾帧
                </DropdownMenuItem>
                <DropdownMenuItem onClick={onOpenFramePicker}>
                  时间轴精准抽帧…
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          <a
            className={control}
            aria-label="下载视频"
            title="下载视频"
            href={download}
            download="video.mp4"
            aria-disabled={blocked}
            tabIndex={blocked ? -1 : undefined}
            onClick={stopDownload}
          >
            <Download size={16} aria-hidden="true" />
          </a>
        </>
      ) : (
        <>
          {onPhotoCraft && (
            <button
              type="button"
              className={control}
              title="在 PhotoCraft 中精修"
              aria-label="在 PhotoCraft 中精修"
              disabled={blocked || busy}
              onClick={onPhotoCraft}
            >
              <PhotoCraftIcon size={16} />
            </button>
          )}
          {onCompareOriginal && (
            <button
              type="button"
              className={`${control} ${preference.showNames ? "w-auto gap-1.5 px-2 text-xs whitespace-nowrap" : ""}`}
              aria-label="对比原图"
              title="对比原图"
              disabled={blocked || busy}
              onClick={onCompareOriginal}
            >
              <SplitSquareHorizontal size={16} aria-hidden="true" />
              {preference.showNames && "对比原图"}
            </button>
          )}
          <div className="flex min-w-0 items-center gap-1 overflow-x-auto">
            {pinned.map((id) => {
              const { label, icon: Icon } = selectionTools[id];
              const editLayers = id === "decompose" && onEditLayers;
              const toolLabel = editLayers ? "编辑图层" : label;
              const className = `${control} ${preference.showNames ? "w-auto gap-1.5 px-2 text-xs whitespace-nowrap" : ""}`;
              const content = (
                <>
                  <Icon key={id} size={16} aria-hidden="true" />
                  {preference.showNames && toolLabel}
                </>
              );
              return id === "download" && onDownload ? (
                <button
                  key={id}
                  type="button"
                  className={className}
                  disabled={blocked}
                  aria-label={toolLabel}
                  title={toolLabel}
                  onClick={onDownload}
                >
                  {content}
                </button>
              ) : id === "download" ? (
                <a
                  key={id}
                  className={className}
                  aria-disabled={blocked}
                  tabIndex={blocked ? -1 : undefined}
                  onClick={stopDownload}
                  aria-label={toolLabel}
                  title={toolLabel}
                  href={download}
                  download={filename}
                >
                  {content}
                </a>
              ) : id === "upscale" && upscaleApiMenu ? (
                <DropdownMenu key={id} onOpenChange={onMenuOpenChange}>
                  <DropdownMenuTrigger
                    className={className}
                    disabled={isToolDisabled(id)}
                    aria-label={toolLabel}
                    title={toolLabel}
                  >
                    {content}
                  </DropdownMenuTrigger>
                  <DropdownMenuContent
                    data-workflow-neutral-menu=""
                    collisionBoundary={collisionBoundary}
                    positionerClassName="z-[110]"
                    className="min-w-40 motion-reduce:animate-none"
                    onPointerDown={(event) => event.stopPropagation()}
                  >
                    {renderResolutionItems()}
                    {!upscaleApiMenu.support.supports2k &&
                      !upscaleApiMenu.support.supports4k &&
                      !upscaleApiMenu.support.supports8k && (
                        <>
                          <div className="my-1 h-px bg-border" />
                          <DropdownMenuItem
                            onClick={(event) =>
                              upscaleApiMenu.onOpenSettings(event.currentTarget)
                            }
                          >
                            切换高清模型…
                          </DropdownMenuItem>
                        </>
                      )}
                  </DropdownMenuContent>
                </DropdownMenu>
              ) : (
                <button
                  key={id}
                  type="button"
                  className={className}
                  disabled={editLayers ? blocked : isToolDisabled(id)}
                  aria-label={toolLabel}
                  title={toolLabel}
                  onClick={(event) => run(id, event.currentTarget)}
                >
                  {content}
                </button>
              );
            })}
          </div>
          {moreTools.length > 0 && (
            <DropdownMenu onOpenChange={onMenuOpenChange}>
              <DropdownMenuTrigger
                ref={moreRef}
                className={control}
                disabled={blocked}
                aria-label="更多工具"
                title="更多工具"
              >
                <MoreHorizontal size={16} aria-hidden="true" />
              </DropdownMenuTrigger>
              <DropdownMenuContent
                data-workflow-neutral-menu=""
                collisionBoundary={collisionBoundary}
                positionerClassName="z-[110]"
                className="motion-reduce:animate-none"
                onPointerDown={(event) => event.stopPropagation()}
              >
                {moreTools.map((id) => {
                  const { label, icon: Icon } = selectionTools[id];
                  const content = (
                    <>
                      <Icon key={id} aria-hidden="true" />
                      {label}
                    </>
                  );
                  return id === "upscale" && upscaleApiMenu ? (
                    <DropdownMenuSub key={id}>
                      <DropdownMenuSubTrigger disabled={isToolDisabled(id)}>
                        {content}
                      </DropdownMenuSubTrigger>
                      <DropdownMenuSubContent
                        data-workflow-neutral-menu=""
                        collisionBoundary={collisionBoundary}
                        positionerClassName="z-[110]"
                        className="min-w-40 motion-reduce:animate-none"
                        onPointerDown={(event) => event.stopPropagation()}
                      >
                        {renderResolutionItems()}
                        {!upscaleApiMenu.support.supports2k &&
                          !upscaleApiMenu.support.supports4k &&
                          !upscaleApiMenu.support.supports8k && (
                            <>
                              <div className="my-1 h-px bg-border" />
                              <DropdownMenuItem
                                onClick={(event) =>
                                  upscaleApiMenu.onOpenSettings(
                                    event.currentTarget,
                                  )
                                }
                              >
                                切换高清模型…
                              </DropdownMenuItem>
                            </>
                          )}
                      </DropdownMenuSubContent>
                    </DropdownMenuSub>
                  ) : id === "download" && onDownload ? (
                    <DropdownMenuItem
                      key={id}
                      disabled={blocked}
                      onClick={onDownload}
                    >
                      {content}
                    </DropdownMenuItem>
                  ) : id === "download" ? (
                    <DropdownMenuItem
                      key={id}
                      disabled={isToolDisabled(id)}
                      render={
                        <a
                          href={download}
                          download={filename}
                          aria-label="下载图片"
                          aria-disabled={blocked}
                          tabIndex={blocked ? -1 : undefined}
                          onClick={stopDownload}
                        >
                          <span className="sr-only">下载图片</span>
                        </a>
                      }
                    >
                      {content}
                    </DropdownMenuItem>
                  ) : (
                    <DropdownMenuItem
                      key={id}
                      disabled={isToolDisabled(id)}
                      onClick={(event) =>
                        run(id, moreRef.current ?? event.currentTarget)
                      }
                    >
                      {content}
                    </DropdownMenuItem>
                  );
                })}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          <button
            type="button"
            className={control}
            disabled={blocked || busy}
            aria-label="图片工具设置"
            title="图片工具设置"
            onClick={(event) => onSettings(event.currentTarget)}
          >
            <Settings2 size={16} aria-hidden="true" />
          </button>
        </>
      )}
    </div>
  );
}
