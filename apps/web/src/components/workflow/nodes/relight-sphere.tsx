// Adapted from zhengxinlan1995-code/Atelier-Canvas@7119127ddabfbdb87dcce78c0bacb833fa6b9521 (MIT License, Copyright (c) 2026 桥豆麻衣酱工作室).
import { type PointerEvent, useId, useMemo, useRef, useState } from "react";
import {
  type LightViewMode,
  type LightingSettings,
  buildLightOrbitPaths,
  clampToRimLightZone,
  kelvinToHex,
  projectLightPosition,
  unprojectLightPointer,
  useAnimatedLightPosition,
} from "../utils/relight-math";

const center = 128;

function beamPolygon(x: number, y: number) {
  const dx = center - x;
  const dy = center - y;
  const length = Math.hypot(dx, dy) || 1;
  const px = (-dy / length) * 20;
  const py = (dx / length) * 20;
  return `${x},${y} ${center + px},${center + py} ${center - px},${center - py}`;
}

export function RelightSphere({
  settings,
  view,
  onChange,
}: {
  settings: LightingSettings;
  view: LightViewMode;
  onChange: (patch: Partial<LightingSettings>) => void;
}) {
  const id = useId();
  const [dragging, setDragging] = useState(false);
  const surface = useRef<HTMLDivElement>(null);
  const drag = useRef<
    { pointer: number; rim: boolean; back: boolean } | undefined
  >(undefined);
  const position = useAnimatedLightPosition(settings.main, dragging);
  const main = projectLightPosition(position, view);
  const rim = projectLightPosition(
    clampToRimLightZone(settings.rim, view),
    view,
  );
  const orbits = useMemo(
    () => buildLightOrbitPaths(position, view, center, dragging ? 40 : 96),
    [position, view, dragging],
  );
  const color = kelvinToHex(settings.temperature);
  function move(event: PointerEvent) {
    const current = drag.current;
    const rect = surface.current?.getBoundingClientRect();
    if (
      !current ||
      current.pointer !== event.pointerId ||
      !rect?.width ||
      !rect.height
    )
      return;
    const next = unprojectLightPointer(
      event.clientX - rect.left - rect.width / 2,
      event.clientY - rect.top - rect.height / 2,
      rect.width * 0.36,
      view,
      current.back,
    );
    onChange(
      current.rim ? { rim: clampToRimLightZone(next, view) } : { main: next },
    );
  }
  function start(event: PointerEvent, rimHandle: boolean) {
    if (event.button !== 0 || drag.current) return;
    event.stopPropagation();
    drag.current = {
      pointer: event.pointerId,
      rim: rimHandle,
      back: rimHandle ? true : event.shiftKey,
    };
    surface.current?.setPointerCapture(event.pointerId);
    setDragging(true);
    move(event);
  }
  return (
    <div
      ref={surface}
      role="application"
      aria-label="拖动光球调整光位"
      className="relative mx-auto size-[190px] touch-none select-none"
      onPointerMove={move}
      onLostPointerCapture={() => {
        drag.current = undefined;
        setDragging(false);
      }}
    >
      <button
        type="button"
        aria-label="主光球，拖动调整光位"
        className="absolute inset-0 cursor-grab rounded-full outline-offset-2"
        onPointerDown={(event) => start(event, false)}
        onKeyDown={(event) => {
          const delta = (
            {
              ArrowLeft: [-5, 0],
              ArrowRight: [5, 0],
              ArrowUp: [0, -5],
              ArrowDown: [0, 5],
            } as const
          )[event.key as "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown"];
          if (!delta) return;
          event.preventDefault();
          onChange({
            main: unprojectLightPointer(
              main.x + delta[0],
              main.y + delta[1],
              88,
              view,
              main.depth < 0,
            ),
          });
        }}
      />
      <svg
        viewBox="0 0 256 256"
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 size-full"
      >
        <defs>
          <radialGradient id={id} cx="40%" cy="32%">
            <stop stopColor="var(--border)" />
            <stop offset="1" stopColor="var(--muted)" />
          </radialGradient>
        </defs>
        <circle
          cx={center}
          cy={center}
          r="120"
          fill={`url(#${id})`}
          stroke="var(--border)"
        />
        {orbits.back.map((path) => (
          <path
            key={path}
            d={path}
            fill="none"
            stroke="var(--muted-foreground)"
            strokeOpacity=".32"
            strokeDasharray="3 4"
          />
        ))}
        {orbits.front.map((path) => (
          <path
            key={path}
            d={path}
            fill="none"
            stroke="var(--muted-foreground)"
            strokeOpacity=".55"
          />
        ))}
        <polygon
          points={beamPolygon(center + main.x, center + main.y)}
          fill={color}
          opacity=".35"
        />
        <circle
          cx={center + main.x}
          cy={center + main.y}
          r={main.depth >= 0 ? "11" : "8"}
          fill={color}
          stroke="#111111"
          strokeWidth="2"
        />
        {settings.rimEnabled && (
          <polygon
            points={beamPolygon(center + rim.x, center + rim.y)}
            fill="#ffffff"
            opacity=".24"
          />
        )}
      </svg>
      {settings.rimEnabled && (
        <button
          type="button"
          aria-label="轮廓光柄"
          className="absolute size-4 -translate-x-1/2 -translate-y-1/2 cursor-grab rounded-full border-2 border-[#111111] bg-white"
          style={{
            left: `${(center + rim.x) / 2.56}%`,
            top: `${(center + rim.y) / 2.56}%`,
          }}
          onPointerDown={(event) => start(event, true)}
          onKeyDown={(event) => {
            const delta = (
              {
                ArrowLeft: [-5, 0],
                ArrowRight: [5, 0],
                ArrowUp: [0, -5],
                ArrowDown: [0, 5],
              } as const
            )[
              event.key as "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown"
            ];
            if (!delta) return;
            event.preventDefault();
            onChange({
              rim: clampToRimLightZone(
                unprojectLightPointer(
                  rim.x + delta[0],
                  rim.y + delta[1],
                  88,
                  view,
                  true,
                ),
                view,
              ),
            });
          }}
        />
      )}
    </div>
  );
}
