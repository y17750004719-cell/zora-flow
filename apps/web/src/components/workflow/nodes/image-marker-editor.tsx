// Adapted from zhengxinlan1995-code/Atelier-Canvas@7119127ddabfbdb87dcce78c0bacb833fa6b9521 (MIT License, Copyright (c) 2026 桥豆麻衣酱工作室).
import { mediaModelGroups } from "@/components/media/media-model-groups";
import { ModelSelect } from "@/components/ui/motif/model-select";
import { sanitizeErrorMessage } from "@/lib/error-message";
import { type PointerEvent, useEffect, useRef, useState } from "react";
import { useImageMarkers } from "../hooks/use-image-markers";
import {
  NO_VISUAL_IMAGE_MODELS,
  VISUAL_REFERENCE_LIMIT,
  type VisualToolProps,
  useVisualImageModel,
  useVisualImageSubmission,
} from "../hooks/use-visual-image-edit";
import type { WorkflowNodeData } from "../types";
import {
  type ExpandFrame,
  computeContainedImageRect,
} from "../utils/expand-geometry";
import {
  buildMarkerEditPrompt,
  normalizeMarkerCoord,
  renderAnnotatedMarkerImage,
} from "../utils/image-markers";
import { loadSameOriginImageElement } from "../utils/same-origin-image";
import { useWorkflowCanvas } from "../workflow-context";

export function VisualImageModelPicker({
  selection,
  busy,
  onError,
}: {
  selection: ReturnType<typeof useVisualImageModel>;
  busy: boolean;
  onError: (message: string) => void;
}) {
  const [portal, setPortal] = useState<HTMLDivElement | null>(null);
  return (
    <div className="relative grid gap-1" ref={setPortal}>
      {selection.model ? (
        <ModelSelect
          ariaLabel="生图模型"
          groups={mediaModelGroups(selection.models)}
          value={selection.model.id}
          onValueChange={selection.selectModel}
          disabled={busy}
          portalContainer={portal}
          side="top"
          triggerClassName="workflow-visual-control w-full justify-between"
        />
      ) : (
        <div className="text-xs text-muted-foreground">
          <output>{NO_VISUAL_IMAGE_MODELS}</output>
          {selection.openProviderSettings && (
            <button
              type="button"
              className="ml-1 underline"
              onClick={() =>
                void selection
                  .openProviderSettings?.()
                  .catch((error) =>
                    onError(sanitizeErrorMessage(error, "无法打开模型设置。")),
                  )
              }
            >
              前往设置
            </button>
          )}
        </div>
      )}
    </div>
  );
}

const markerClass =
  "absolute grid size-6 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border-2 border-white bg-[#111111] text-[11px] font-bold text-white shadow-md";

export function ImageMarkerBadges({
  data,
  aspectRatio,
}: { data: WorkflowNodeData; aspectRatio?: string | undefined }) {
  if (!data.markers?.length || data.markersVisible === false) return null;
  const [width, height] = (aspectRatio ?? "").split(":").map(Number);
  const ratio = width && height && width > 0 && height > 0 ? width / height : 1;
  return (
    <div
      className="pointer-events-none absolute inset-0 grid place-items-center [container-type:size]"
      aria-hidden="true"
      data-workflow-marker-badges=""
    >
      <div
        className="relative"
        style={{ width: `min(100%, ${ratio * 100}cqh)`, aspectRatio: ratio }}
      >
        {data.markers.map(({ id, x, y }, index) => (
          <span
            key={id}
            className={markerClass}
            style={{ left: `${x * 100}%`, top: `${y * 100}%` }}
          >
            {index + 1}
          </span>
        ))}
      </div>
    </div>
  );
}

export function ImageMarkerEditor({
  node,
  assetId,
  onClose,
  frame,
}: VisualToolProps & { frame: ExpandFrame }) {
  const { accessToken, layerFrames, updateNodeData, composerBoundaryRef } =
    useWorkflowCanvas();
  const manager = useImageMarkers(node, updateNodeData, layerFrames?.commit);
  const selection = useVisualImageModel(node);
  const submission = useVisualImageSubmission(node.id, assetId, onClose);
  const { setError } = submission;
  const [dimensions, setDimensions] = useState<{
    width: number;
    height: number;
  }>();
  const [selected, select] = useState<string>();
  const active = manager.markers.find(({ id }) => id === selected);
  const [draft, setDraft] = useState<{ id: string; value: string }>();
  const instruction =
    draft && draft.id === active?.id ? draft.value : active?.instruction;
  const focusSurface = useRef<HTMLButtonElement>(null);
  const [moving, setMoving] = useState<{ id: string; x: number; y: number }>();
  const drag = useRef<
    | { id: string; pointer: number; x: number; y: number; moved: boolean }
    | undefined
  >(undefined);
  const surface = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const controller = new AbortController();
    void loadSameOriginImageElement(assetId, accessToken, controller.signal)
      .then((image) => {
        if (!controller.signal.aborted)
          setDimensions({
            width: image.naturalWidth,
            height: image.naturalHeight,
          });
      })
      .catch((error) => {
        if (!controller.signal.aborted)
          setError(sanitizeErrorMessage(error, "无法显示原图。"));
      });
    return () => controller.abort();
  }, [accessToken, assetId, setError]);
  useEffect(() => {
    if (dimensions) focusSurface.current?.focus({ preventScroll: true });
  }, [dimensions]);
  const frameRect = dimensions
    ? computeContainedImageRect(frame, dimensions.width, dimensions.height)
    : frame;
  const boundaryWidth = composerBoundaryRef?.current?.clientWidth ?? 0;
  const middle = frameRect.left + frameRect.width / 2;
  const panelWidth = Math.min(420, Math.max(0, boundaryWidth - 16));
  const panelX = boundaryWidth
    ? Math.min(
        Math.max(panelWidth / 2 + 8, middle),
        boundaryWidth - panelWidth / 2 - 8,
      )
    : middle;
  const panelY = Math.min(
    frameRect.top + frameRect.height + 8,
    Math.max(
      8,
      (composerBoundaryRef?.current?.clientHeight ?? Number.POSITIVE_INFINITY) -
        230,
    ),
  );
  const mode =
    (selection.model?.imageCapabilities?.maxInputImages ?? 1) >= 2
      ? "dual"
      : "single";
  const markers = manager.markers.map((marker) =>
    draft?.id === marker.id ? { ...marker, instruction: draft.value } : marker,
  );
  const valid = markers.some(({ instruction }) => instruction.trim());

  function point(clientX: number, clientY: number) {
    const rect = surface.current?.getBoundingClientRect();
    return rect?.width && rect.height
      ? {
          x: normalizeMarkerCoord((clientX - rect.left) / rect.width),
          y: normalizeMarkerCoord((clientY - rect.top) / rect.height),
        }
      : { x: 0.5, y: 0.5 };
  }
  function add(x: number, y: number) {
    try {
      select(manager.add(x, y));
      setError("");
    } catch (error) {
      setError(sanitizeErrorMessage(error, "无法添加标记点。"));
    }
  }
  function updateDrag(event: PointerEvent<HTMLButtonElement>) {
    const current = drag.current;
    if (!current || current.pointer !== event.pointerId) return;
    if (Math.hypot(event.clientX - current.x, event.clientY - current.y) > 3)
      current.moved = true;
    if (current.moved)
      setMoving({ id: current.id, ...point(event.clientX, event.clientY) });
  }
  function endDrag(event: PointerEvent<HTMLButtonElement>) {
    const current = drag.current;
    if (!current || current.pointer !== event.pointerId) return;
    drag.current = undefined;
    setMoving(undefined);
    if (current.moved) {
      const location = point(event.clientX, event.clientY);
      manager.move(current.id, location.x, location.y);
    }
  }

  function flushDraft() {
    if (draft && draft.id === active?.id && draft.value !== active.instruction)
      manager.instruct(draft.id, draft.value);
  }

  function closeEditor() {
    flushDraft();
    onClose();
  }

  function generate() {
    flushDraft();
    if (!selection.model || !dimensions || !valid) return;
    void submission.submit({
      label: "按点修改图",
      modelId: selection.model.id,
      prompt: buildMarkerEditPrompt(markers, { mode }),
      sourceRatio: `${dimensions.width}:${dimensions.height}`,
      prepareReferences: async (original, signal) => {
        const clean = mode === "dual" ? await original() : undefined;
        const annotated = await renderAnnotatedMarkerImage({
          assetId,
          accessToken,
          markers,
          signal,
          budget: VISUAL_REFERENCE_LIMIT - (clean?.length ?? 0),
        });
        return clean ? [clean, annotated] : [annotated];
      },
    });
  }

  return (
    <div
      data-workflow-marker-overlay=""
      data-workflow-local-editor=""
      className="nodrag nopan nowheel nokey pointer-events-none absolute inset-0 z-[105]"
      onPointerDown={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape" && !event.nativeEvent.isComposing)
          closeEditor();
      }}
    >
      {dimensions && (
        <div
          ref={surface}
          className="pointer-events-auto absolute"
          style={{
            left: frameRect.left,
            top: frameRect.top,
            width: frameRect.width,
            height: frameRect.height,
          }}
        >
          <button
            type="button"
            ref={focusSurface}
            aria-label="在图上添加标记点"
            disabled={submission.busy}
            className="absolute inset-0 cursor-crosshair bg-transparent outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring"
            onClick={(event) => {
              const { x, y } = event.detail
                ? point(event.clientX, event.clientY)
                : { x: 0.5, y: 0.5 };
              add(x, y);
            }}
          />
          {manager.visible &&
            manager.markers.map((marker, index) => {
              const { x, y } = moving?.id === marker.id ? moving : marker;
              return (
                <button
                  type="button"
                  key={marker.id}
                  aria-label={`标记点 ${index + 1}`}
                  aria-pressed={selected === marker.id}
                  disabled={submission.busy}
                  className={`${markerClass} touch-none cursor-grab outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring`}
                  style={{ left: `${x * 100}%`, top: `${y * 100}%` }}
                  onClick={() => select(marker.id)}
                  onKeyDown={(event) => {
                    if (event.key !== "Backspace" && event.key !== "Delete")
                      return;
                    event.preventDefault();
                    event.stopPropagation();
                    manager.remove(marker.id);
                  }}
                  onPointerDown={(event) => {
                    if (event.button !== 0) return;
                    if (document.activeElement instanceof HTMLElement)
                      document.activeElement.blur();
                    select(marker.id);
                    drag.current = {
                      id: marker.id,
                      pointer: event.pointerId,
                      x: event.clientX,
                      y: event.clientY,
                      moved: false,
                    };
                    event.currentTarget.setPointerCapture(event.pointerId);
                  }}
                  onPointerMove={updateDrag}
                  onPointerUp={endDrag}
                  onLostPointerCapture={() => {
                    drag.current = undefined;
                    setMoving(undefined);
                  }}
                >
                  {index + 1}
                </button>
              );
            })}
        </div>
      )}
      <div
        className="pointer-events-auto absolute grid w-[min(420px,calc(100%-16px))] -translate-x-1/2 gap-2 rounded-xl border border-border bg-card p-3 text-xs shadow-card"
        style={{ left: panelX, top: panelY }}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="font-medium">
            打点 · {manager.markers.length}/20
          </span>
          <div className="flex gap-1">
            <button
              type="button"
              className="workflow-visual-control"
              disabled={submission.busy}
              onClick={manager.toggle}
            >
              {manager.visible ? "隐藏标记" : "显示标记"}
            </button>
            <button
              type="button"
              className="workflow-visual-control"
              disabled={submission.busy || !manager.markers.length}
              onClick={manager.clear}
            >
              清空
            </button>
            <button
              type="button"
              className="workflow-visual-control"
              onClick={closeEditor}
            >
              完成
            </button>
          </div>
        </div>
        <div className="flex max-w-full gap-1 overflow-x-auto">
          {manager.markers.map(({ id }, index) => (
            <button
              key={id}
              type="button"
              className="workflow-visual-control shrink-0"
              aria-label={`编辑标记点 ${index + 1}`}
              aria-pressed={selected === id}
              onClick={() => select(id)}
            >
              {index + 1}
            </button>
          ))}
        </div>
        {active && (
          <div className="flex gap-2">
            <input
              key={active.id}
              className="workflow-visual-control min-w-0 flex-1"
              aria-label="标记点修改指令"
              placeholder="填写此处的修改指令"
              value={instruction ?? ""}
              onChange={(event) =>
                setDraft({ id: active.id, value: event.target.value })
              }
              maxLength={500}
              disabled={submission.busy}
              onBlur={(event) => {
                if (event.currentTarget.value !== active.instruction)
                  manager.instruct(active.id, event.currentTarget.value);
                setDraft(undefined);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing)
                  event.currentTarget.blur();
              }}
            />
            <button
              type="button"
              className="workflow-visual-control"
              disabled={submission.busy}
              onClick={() => manager.remove(active.id)}
            >
              删点
            </button>
          </div>
        )}
        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-2">
          <VisualImageModelPicker
            selection={selection}
            busy={submission.busy}
            onError={setError}
          />
          <button
            type="button"
            className="workflow-visual-control workflow-visual-submit"
            disabled={
              !valid || !dimensions || !selection.model || submission.busy
            }
            onClick={generate}
          >
            {submission.busy ? "正在提交…" : "按点生成修改图"}
          </button>
        </div>
        <div className="text-muted-foreground">
          {!valid
            ? "请至少为 1 个标记点填写修改指令"
            : selection.model && mode === "single"
              ? "当前模型仅支持单张参考图，将使用标注图并要求擦除所有标记。"
              : null}
        </div>
        {submission.error && <p role="alert">{submission.error}</p>}
      </div>
    </div>
  );
}
