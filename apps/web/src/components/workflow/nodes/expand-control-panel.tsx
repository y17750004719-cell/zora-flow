import { Button } from "@/components/ui/button";
import {
  ResolutionPicker,
  SegmentedPlatePicker,
} from "@/components/ui/motif/resolution-picker";
import type { ImageExpandResolution } from "@zora/shared";
import { Check, Scan, X } from "lucide-react";
import { useId, useState } from "react";
import {
  type ExpandFrame,
  type ExpandPresetId,
  expandPresets,
} from "../utils/expand-geometry";

export function ExpandControlPanel({
  outer,
  preset,
  resolution,
  supports4k,
  note,
  size,
  sourceLabel,
  sourceLoading,
  unbound,
  error,
  loading,
  submitting,
  canSubmit,
  onPreset,
  onResolution,
  onNote,
  onSettings,
  onClose,
  onSubmit,
}: {
  outer: ExpandFrame;
  preset: ExpandPresetId | undefined;
  resolution: ImageExpandResolution | undefined;
  supports4k: boolean;
  note: string;
  size?: { hasPadding: boolean; tooBig: boolean } | undefined;
  sourceLabel?: string | undefined;
  sourceLoading: boolean;
  unbound: boolean;
  error: string;
  loading: boolean;
  submitting: boolean;
  canSubmit: boolean;
  onPreset: (preset: ExpandPresetId) => void;
  onResolution: (resolution: ImageExpandResolution) => void;
  onNote: (note: string) => void;
  onSettings: (trigger: HTMLElement) => void;
  onClose: () => void;
  onSubmit: () => void;
}) {
  const [group, setGroup] = useState("general");
  const presetName = useId();
  return (
    <section
      aria-label="扩图面板"
      className="nodrag nopan nowheel pointer-events-auto absolute z-20 grid gap-3 overflow-auto overscroll-contain rounded-2xl border border-border bg-card/95 p-4 text-sm shadow-card backdrop-blur-lg"
      style={{
        left: outer.left + outer.width + 12,
        top: outer.top,
        width: 300,
      }}
      onPointerDown={(event) => event.stopPropagation()}
      onWheel={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <div className="grid gap-1">
        <div className="flex items-center justify-between">
          <h2 className="font-semibold">扩图改比例</h2>
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label="关闭扩图"
            disabled={submitting}
            onClick={onClose}
          >
            <X aria-hidden="true" />
          </Button>
        </div>
        <div className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
          {sourceLoading && <span>正在读取来源…</span>}
          {sourceLabel && <span className="break-all">{sourceLabel}</span>}
          <button
            type="button"
            className="text-primary underline underline-offset-2"
            disabled={submitting}
            onClick={(event) => onSettings(event.currentTarget)}
          >
            {unbound ? "未绑定来源 · 去设置" : "切换来源"}
          </button>
        </div>
      </div>
      {resolution && (
        <fieldset className="grid gap-1">
          <legend className="mb-1 font-medium">清晰度</legend>
          <ResolutionPicker
            aria-label="扩图清晰度"
            size="sm"
            value={resolution}
            disabled={submitting}
            options={[
              { value: "2k", label: "2K" },
              {
                value: "4k",
                label: "4K",
                disabled: !supports4k,
                title: supports4k ? undefined : "当前模型不支持 4K",
              },
            ]}
            onChange={onResolution}
          />
        </fieldset>
      )}
      <div className="grid gap-1">
        <span className="font-medium" id={presetName}>
          预设
        </span>
        <SegmentedPlatePicker
          aria-label="预设分类"
          size="sm"
          value={group}
          disabled={submitting}
          options={[
            { value: "general", label: "通用" },
            { value: "social", label: "社交媒体" },
          ]}
          onChange={setGroup}
        />
        <div role="radiogroup" aria-labelledby={presetName} className="grid">
          {expandPresets
            .filter((item) => item.group === group)
            .map((item) => (
              <label
                key={item.id}
                className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1 hover:bg-muted has-[:checked]:bg-muted has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring has-[:disabled]:cursor-default has-[:disabled]:opacity-50"
              >
                <input
                  className="sr-only"
                  type="radio"
                  name={presetName}
                  checked={preset === item.id}
                  disabled={!size || submitting}
                  onChange={() => onPreset(item.id)}
                  aria-label={
                    "detail" in item
                      ? `${item.label} ${item.detail}`
                      : item.label
                  }
                />
                <span
                  className="grid size-4 place-items-center text-primary"
                  aria-hidden="true"
                >
                  {preset === item.id && <Check className="size-3.5" />}
                </span>
                <span
                  className="grid size-4 place-items-center text-muted-foreground"
                  aria-hidden="true"
                >
                  {item.ratio === 0 ? (
                    <Scan className="size-4" />
                  ) : (
                    <span
                      className="rounded-[2px] border border-current"
                      style={{
                        width: 14 * Math.min(1, item.ratio),
                        height: 14 * Math.min(1, 1 / item.ratio),
                      }}
                    />
                  )}
                </span>
                <span>{item.label}</span>
                {"detail" in item && (
                  <span className="ml-auto text-xs text-muted-foreground">
                    {item.detail}
                  </span>
                )}
              </label>
            ))}
        </div>
      </div>
      {loading && <output>正在读取原图…</output>}
      {size?.tooBig ? (
        <p role="alert" className="text-xs text-muted-foreground">
          扩展范围过大，请缩小画布。
        </p>
      ) : (
        size &&
        !size.hasPadding && (
          <p className="text-xs text-muted-foreground">
            拖动四边或选择其他比例以扩展画面。
          </p>
        )
      )}
      <label className="grid gap-1">
        <span className="font-medium">提示词（选填）</span>
        <textarea
          placeholder="描述你想如何扩图"
          rows={3}
          maxLength={2000}
          className="w-full resize-y rounded-lg border border-border bg-background px-2 py-1.5"
          value={note}
          disabled={submitting}
          onChange={(event) => onNote(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing &&
              event.keyCode !== 229 &&
              canSubmit
            ) {
              event.preventDefault();
              onSubmit();
            }
          }}
        />
      </label>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      <div className="grid grid-cols-2 gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={submitting}
          onClick={onClose}
        >
          取消
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={!canSubmit}
          onClick={onSubmit}
        >
          {submitting ? "正在准备…" : "生成"}
        </Button>
      </div>
    </section>
  );
}
