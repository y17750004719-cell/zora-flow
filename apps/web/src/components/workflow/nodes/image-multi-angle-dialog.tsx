// Adapted from zhengxinlan1995-code/Atelier-Canvas@7119127ddabfbdb87dcce78c0bacb833fa6b9521 (MIT License, Copyright (c) 2026 桥豆麻衣酱工作室).
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { localMediaUrl } from "@/lib/local-media-url";
import { type PointerEvent, useEffect, useRef, useState } from "react";
import {
  type VisualToolProps,
  useVisualImageModel,
  useVisualImageSubmission,
} from "../hooks/use-visual-image-edit";
import {
  DEFAULT_MULTI_ANGLE,
  MULTI_ANGLE_PRESETS,
  type MultiAngleState,
  buildMultiAnglePrompt,
  normalizeMultiAngleState,
  shotDistance,
  summarizeMultiAngle,
} from "../utils/multi-angle-camera";
import { VisualImageModelPicker } from "./image-marker-editor";

function AngleAdjustIcon() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4.5 9.5 12 5.5l7.5 4v8L12 21.5l-7.5-4v-8Z" />
      <path d="M4.5 9.5 12 13.5 19.5 9.5M12 13.5V21.5M13.8 3.6c1.7.15 3.2 1.15 3.95 2.7m-1.2-1.35 1.35 2.05-2.2.55" />
    </svg>
  );
}

const faceTransforms = [
  ["前", "", 46],
  ["背", "rotateY(180deg)", 46],
  ["左", "rotateY(-90deg)", 68],
  ["右", "rotateY(90deg)", 68],
  ["顶", "rotateX(90deg)", 68],
  ["底", "rotateX(-90deg)", 68],
] as const;

function transform({ yaw, pitch, distance }: MultiAngleState) {
  return `scale(${shotDistance(distance).scale}) rotateX(${-pitch}deg) rotateY(${-yaw}deg)`;
}

export function MultiAnglePreview({
  assetId,
  state,
  onChange,
  onSourceRatio,
}: {
  onSourceRatio?: (ratio: string) => void;
  assetId: string;
  state: MultiAngleState;
  onChange: (state: MultiAngleState) => void;
}) {
  const cube = useRef<HTMLSpanElement>(null);
  const raf = useRef(0);
  const drag = useRef<
    | {
        pointer: number;
        x: number;
        y: number;
        start: MultiAngleState;
        current: MultiAngleState;
      }
    | undefined
  >(undefined);
  const [failed, setFailed] = useState(false);
  const caption = useRef<HTMLElement>(null);
  useEffect(() => () => cancelAnimationFrame(raf.current), []);
  function move(event: PointerEvent<HTMLButtonElement>) {
    const current = drag.current;
    if (!current || current.pointer !== event.pointerId) return;
    current.current = normalizeMultiAngleState({
      ...current.start,
      yaw: current.start.yaw + (event.clientX - current.x) * 1.2,
      pitch: current.start.pitch - (event.clientY - current.y) * 0.65,
    });
    if (!raf.current)
      raf.current = requestAnimationFrame(() => {
        raf.current = 0;
        if (cube.current)
          cube.current.style.transform = transform(current.current);
        if (caption.current)
          caption.current.textContent = summarizeMultiAngle(current.current);
      });
  }
  function finish(event: PointerEvent<HTMLButtonElement>) {
    const current = drag.current;
    if (!current || current.pointer !== event.pointerId) return;
    drag.current = undefined;
    cancelAnimationFrame(raf.current);
    raf.current = 0;
    if (cube.current) {
      cube.current.style.transform = transform(current.current);
      cube.current.style.removeProperty("transition");
    }
    if (caption.current)
      caption.current.textContent = summarizeMultiAngle(current.current);
    onChange(current.current);
  }
  return (
    <div className="grid gap-2">
      <button
        type="button"
        aria-label="拖动 3D 机位预览"
        className="relative grid min-h-[270px] touch-none cursor-grab select-none place-items-center rounded-xl border border-border bg-muted active:cursor-grabbing"
        style={{ perspective: "560px" }}
        onPointerDown={(event) => {
          if (event.button !== 0 || drag.current) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = {
            pointer: event.pointerId,
            x: event.clientX,
            y: event.clientY,
            start: state,
            current: state,
          };
          if (cube.current) cube.current.style.transition = "none";
        }}
        onPointerMove={move}
        onPointerUp={finish}
        onLostPointerCapture={finish}
        onKeyDown={(event) => {
          const deltas = (
            {
              ArrowLeft: [-5, 0],
              ArrowRight: [5, 0],
              ArrowUp: [0, 5],
              ArrowDown: [0, -5],
            } as const
          )[event.key as "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown"];
          if (!deltas) return;
          event.preventDefault();
          onChange(
            normalizeMultiAngleState({
              ...state,
              yaw: state.yaw + deltas[0],
              pitch: state.pitch + deltas[1],
            }),
          );
        }}
      >
        <span className="sr-only">方向键调整水平角和俯仰角</span>
        <span
          ref={cube}
          data-camera-cube=""
          className="relative block size-[136px] motion-safe:transition-transform motion-safe:duration-300"
          style={{ transformStyle: "preserve-3d", transform: transform(state) }}
        >
          {faceTransforms.map(([face, rotation, depth], index) => (
            <span
              key={face}
              className="absolute top-1/2 left-1/2 grid place-items-center overflow-hidden border border-border bg-card text-lg font-medium text-muted-foreground"
              style={{
                width: index === 2 || index === 3 ? 92 : 136,
                height: index >= 4 ? 92 : 136,
                transform: `translate(-50%, -50%) ${rotation} translateZ(${depth}px)`,
                backfaceVisibility: "hidden",
              }}
            >
              {index === 0 && !failed ? (
                <img
                  src={localMediaUrl("", assetId)}
                  alt="原图正面"
                  draggable={false}
                  className="size-full object-contain"
                  onLoad={({
                    currentTarget: { naturalWidth, naturalHeight },
                  }) => {
                    if (naturalWidth > 0 && naturalHeight > 0)
                      onSourceRatio?.(`${naturalWidth}:${naturalHeight}`);
                  }}
                  onError={() => setFailed(true)}
                />
              ) : (
                face
              )}
            </span>
          ))}
        </span>
      </button>
      <strong
        ref={caption}
        className="text-center text-xs font-medium text-muted-foreground"
      >
        {summarizeMultiAngle(state)}
      </strong>
      {failed && (
        <output className="text-xs text-muted-foreground">
          无法加载预览缩略图，请检查原图。
        </output>
      )}
    </div>
  );
}

function AngleControlSlider({
  label,
  value,
  display,
  min,
  max,
  onChange,
}: {
  label: string;
  value: number;
  display: string;
  min: number;
  max: number;
  onChange: (value: number) => void;
}) {
  return (
    <label className="grid gap-1">
      <span className="flex justify-between">
        {label}
        <span className="tabular-nums text-muted-foreground">{display}</span>
      </span>
      <input
        type="range"
        aria-label={label}
        aria-valuetext={display}
        value={value}
        min={min}
        max={max}
        onChange={(event) => onChange(event.target.valueAsNumber)}
      />
    </label>
  );
}

export function ImageMultiAngleDialog({
  node,
  assetId,
  onClose,
}: VisualToolProps) {
  const [state, setState] = useState(DEFAULT_MULTI_ANGLE);
  const [sourceRatio, setSourceRatio] = useState<string>();
  const [extraNote, setExtra] = useState("");
  const selection = useVisualImageModel(node);
  const submission = useVisualImageSubmission(node.id, assetId, onClose);
  const unedited =
    !state.yaw && !state.pitch && state.distance === 1 && !extraNote.trim();
  function update(patch: Partial<MultiAngleState>) {
    setState((previous) => normalizeMultiAngleState({ ...previous, ...patch }));
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        data-workflow-visual-dialog=""
        data-workflow-local-editor=""
        className="workflow-visual-dialog z-[115] max-h-[calc(100dvh-32px)] overflow-y-auto sm:max-w-3xl"
      >
        <div className="grid gap-1">
          <DialogTitle className="flex items-center gap-2">
            <AngleAdjustIcon />
            3D 多角度机位
          </DialogTitle>
          <DialogDescription>
            拖动视角块，或选择预设调整机位和景别。
          </DialogDescription>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <MultiAnglePreview
            assetId={assetId}
            state={state}
            onChange={setState}
            onSourceRatio={setSourceRatio}
          />
          <div className="grid content-start gap-3">
            <div className="grid grid-cols-4 gap-1">
              {MULTI_ANGLE_PRESETS.map(({ label, yaw, pitch }) => (
                <button
                  key={label}
                  type="button"
                  className="workflow-visual-control px-1 text-xs"
                  aria-pressed={state.yaw === yaw && state.pitch === pitch}
                  onClick={() => update({ yaw, pitch })}
                >
                  {label}
                </button>
              ))}
            </div>
            <AngleControlSlider
              label="水平旋转"
              value={state.yaw}
              display={`${state.yaw}°`}
              min={-180}
              max={180}
              onChange={(yaw) => update({ yaw })}
            />
            <AngleControlSlider
              label="俯仰角"
              value={state.pitch}
              display={`${state.pitch}°`}
              min={-30}
              max={60}
              onChange={(pitch) => update({ pitch })}
            />
            <AngleControlSlider
              label="景别"
              value={state.distance}
              display={shotDistance(state.distance).label}
              min={0}
              max={2}
              onChange={(distance) => update({ distance })}
            />
            <label className="grid gap-1">
              补充提示词（选填）
              <textarea
                rows={2}
                maxLength={500}
                className="workflow-visual-control py-1.5"
                value={extraNote}
                onChange={(event) => setExtra(event.target.value)}
              />
            </label>
            {unedited && (
              <p className="text-xs text-muted-foreground">
                当前与原视角一致，可调整机位后再生成。
              </p>
            )}
            <VisualImageModelPicker
              selection={selection}
              busy={submission.busy}
              onError={submission.setError}
            />
            {submission.error && <p role="alert">{submission.error}</p>}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                className="workflow-visual-control"
                onClick={() => {
                  setState(DEFAULT_MULTI_ANGLE);
                  setExtra("");
                }}
              >
                复位
              </button>
              <button
                type="button"
                className="workflow-visual-control workflow-visual-submit"
                disabled={submission.busy || !selection.model}
                onClick={() => {
                  if (selection.model)
                    void submission.submit({
                      label: "新角度图",
                      sourceRatio,
                      prompt: buildMultiAnglePrompt({ ...state, extraNote }),
                      modelId: selection.model.id,
                    });
                }}
              >
                {submission.busy ? "正在提交…" : "生成新角度图"}
              </button>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
