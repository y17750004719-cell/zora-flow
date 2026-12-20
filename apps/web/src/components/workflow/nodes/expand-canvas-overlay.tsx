import {
  type ImageExpandPadding,
  MAX_IMAGE_EXPAND_PADDING,
} from "@zora/shared";
import { type PointerEvent, useRef } from "react";
import type { ExpandFrame, ExpandSide } from "../utils/expand-geometry";

const handles = {
  top: {
    label: "向上扩图",
    position: "top-0 left-1/2",
    horizontal: true,
    sign: -1,
  },
  bottom: {
    label: "向下扩图",
    position: "top-full left-1/2",
    horizontal: true,
    sign: 1,
  },
  left: {
    label: "向左扩图",
    position: "left-0 top-1/2",
    horizontal: false,
    sign: -1,
  },
  right: {
    label: "向右扩图",
    position: "left-full top-1/2",
    horizontal: false,
    sign: 1,
  },
} as const;
const sides = Object.keys(handles) as ExpandSide[];

export function ExpandCanvasOverlay({
  image,
  outer,
  pads,
  tooBig,
  disabled,
  onPad,
}: {
  image: ExpandFrame & { scale: number };
  outer: ExpandFrame;
  pads: ImageExpandPadding;
  tooBig: boolean;
  disabled: boolean;
  onPad: (side: ExpandSide, value: number) => void;
}) {
  const drag = useRef<{
    side: ExpandSide;
    pointerId: number;
    start: number;
    pad: number;
  } | null>(null);
  const releaseDrag = (event: PointerEvent<HTMLButtonElement>) => {
    if (drag.current?.pointerId === event.pointerId) drag.current = null;
  };
  const px = {
    left: pads.left * image.scale,
    right: pads.right * image.scale,
    top: pads.top * image.scale,
    bottom: pads.bottom * image.scale,
  };
  const strips = [
    { top: 0, left: 0, width: outer.width, height: px.top },
    { bottom: 0, left: 0, width: outer.width, height: px.bottom },
    { top: px.top, left: 0, width: px.left, height: image.height },
    { top: px.top, right: 0, width: px.right, height: image.height },
  ];
  return (
    <div
      className={`pointer-events-none absolute ${tooBig ? "text-destructive" : "text-primary"}`}
      style={outer}
    >
      {strips.map((style, index) => (
        <div
          key={sides[index]}
          aria-hidden="true"
          className="absolute bg-current/15"
          style={{
            ...style,
            backgroundImage:
              "repeating-conic-gradient(color-mix(in srgb, currentColor 14%, transparent) 0% 25%, transparent 0% 50%)",
            backgroundSize: "12px 12px",
          }}
        />
      ))}
      <div
        aria-hidden="true"
        className="absolute border border-dashed border-current/65"
        style={{
          left: px.left,
          top: px.top,
          width: image.width,
          height: image.height,
        }}
      />
      <div
        aria-hidden="true"
        className="absolute inset-0 border-[1.5px] border-current"
      />
      {sides.map((side) => {
        const { label, position, horizontal, sign } = handles[side];
        const axis = horizontal ? outer.height : outer.width;
        const perpendicular = horizontal ? outer.width : outer.height;
        const maxPad = Math.min(
          MAX_IMAGE_EXPAND_PADDING,
          Math.max(
            0,
            Math.round((10 * perpendicular - axis) / image.scale) + pads[side],
          ),
        );
        const updatePad = (value: number) =>
          onPad(side, Math.min(maxPad, Math.max(0, value)));
        return (
          <button
            key={side}
            type="button"
            aria-label={label}
            title={label}
            disabled={disabled}
            className={`nodrag nopan pointer-events-auto absolute flex size-8 -translate-x-1/2 -translate-y-1/2 touch-none items-center justify-center rounded focus-visible:outline-2 ${position} ${horizontal ? "cursor-ns-resize" : "cursor-ew-resize"}`}
            onPointerDown={(event) => {
              if (event.button !== 0 || drag.current) return;
              event.stopPropagation();
              event.currentTarget.setPointerCapture(event.pointerId);
              drag.current = {
                side,
                pointerId: event.pointerId,
                start: horizontal ? event.clientY : event.clientX,
                pad: pads[side],
              };
            }}
            onPointerMove={(event) => {
              const start = drag.current;
              if (
                start?.side !== side ||
                start.pointerId !== event.pointerId ||
                !(image.scale > 0)
              )
                return;
              const distance =
                (horizontal ? event.clientY : event.clientX) - start.start;
              updatePad(
                Math.round(start.pad + (sign * distance) / image.scale),
              );
            }}
            onPointerUp={releaseDrag}
            onPointerCancel={releaseDrag}
            onLostPointerCapture={releaseDrag}
            onKeyDown={(event) => {
              const backwards = horizontal ? "ArrowUp" : "ArrowLeft";
              const forwards = horizontal ? "ArrowDown" : "ArrowRight";
              if (event.key !== backwards && event.key !== forwards) return;
              event.preventDefault();
              event.stopPropagation();
              updatePad(
                pads[side] +
                  (event.key === forwards ? sign : -sign) *
                    (event.shiftKey ? 10 : 1),
              );
            }}
          >
            <span
              className={`rounded-full bg-current ring-1 ring-card ${horizontal ? "h-1.5 w-7" : "h-7 w-1.5"}`}
            />
          </button>
        );
      })}
    </div>
  );
}
