"use client";

import { useEffect, useState } from "react";
import { HexColorPicker } from "react-colorful";

const PRESETS = [
  "#7C3AED",
  "#2563EB",
  "#0891B2",
  "#059669",
  "#CA8A04",
  "#EA580C",
  "#DB2777",
  "#475569",
];

export function AgentAvatarColorPicker({
  color,
  defaultColor,
  onChange,
  onDragChange,
}: {
  color: string | null;
  defaultColor: string;
  onChange: (color: string | null) => void;
  onDragChange: (color: string | null) => void;
}) {
  const [hex, setHex] = useState(color ?? "");
  const [error, setError] = useState("");
  const [pickerOpen, setPickerOpen] = useState(false);
  const selectColor = (value: string | null) => {
    setError("");
    onChange(value);
    if (value === null) setPickerOpen(false);
  };
  useEffect(() => {
    setHex(color ?? "");
    setError("");
  }, [color]);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-end gap-2">
        <button
          type="button"
          aria-pressed={color === null}
          onClick={() => selectColor(null)}
          aria-label="造型默认色"
          className="rounded-full border px-3 py-1.5 text-xs aria-pressed:border-foreground/50 aria-pressed:bg-foreground/10"
        >
          造型默认色
        </button>
        {PRESETS.map((preset) => (
          <button
            key={preset}
            type="button"
            aria-label={`选择颜色 ${preset}`}
            aria-pressed={color === preset}
            title={preset}
            onClick={() => selectColor(preset)}
            className="size-[22px] rounded-full border border-border aria-pressed:ring-2 aria-pressed:ring-foreground aria-pressed:ring-offset-2 aria-pressed:ring-offset-card"
            style={{ backgroundColor: preset }}
          />
        ))}
        <button
          type="button"
          aria-label="自定义颜色"
          aria-expanded={pickerOpen}
          onClick={() => setPickerOpen((open) => !open)}
          className="flex items-center gap-2 rounded-full border border-border px-2.5 py-1 text-xs text-muted-foreground hover:text-foreground"
        >
          <span className="size-4 rounded-full bg-[conic-gradient(at_30%_30%,#f00,#ff0,#0f0,#0ff,#00f,#f0f,#f00)]" />
          {color ?? "自定义 / #Hex"}
        </button>
      </div>
      {pickerOpen && (
        <div className="flex flex-wrap items-start justify-end gap-4 pt-2">
          <HexColorPicker
            color={color ?? defaultColor}
            onChange={onDragChange}
          />
          <label className="space-y-1 text-sm">
            <span>Hex 颜色</span>
            <input
              aria-label="Hex 颜色"
              value={hex}
              placeholder="#RRGGBB"
              onBlur={(event) => {
                const value = event.currentTarget.value.trim();
                if (!value) {
                  setError("");
                  if (color !== null) onChange(null);
                } else if (/^#[\da-f]{6}$/i.test(value)) {
                  const normalized = value.toUpperCase();
                  setHex(normalized);
                  setError("");
                  if (normalized !== color) onChange(normalized);
                } else setError("请输入 #RRGGBB 格式颜色");
              }}
              onChange={(event) => {
                setHex(event.target.value);
                setError("");
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.currentTarget.blur();
              }}
              className="block h-9 w-32 rounded-md border border-input bg-background px-2 font-mono"
            />
            {error && (
              <span
                role="alert"
                className="block max-w-40 text-xs text-destructive"
              >
                {error}
              </span>
            )}
          </label>
        </div>
      )}
    </div>
  );
}
