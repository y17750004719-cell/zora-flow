import {
  IMAGE_ASPECT_RATIO_AUTO,
  UNSUPPORTED_PROVIDER_IMAGE_ASPECT_RATIO,
} from "@zora/shared";
import { Link2 } from "lucide-react";
import { Input } from "../ui/input";
import { RatioPicker } from "../ui/motif/ratio-picker";
import type { ImageGeneratorControlsProps } from "./image-generator-controls";

const RATIO_PRESETS: readonly [string, string][] = [
  ["square", "1:1"],
  ["landscape", "3:2"],
  ["portrait", "2:3"],
  ["landscape43", "4:3"],
  ["portrait43", "3:4"],
  ["story", "9:16"],
  ["wide", "16:9"],
];

export function ImageSizeControls({
  surface = "canvas",
  disabled = false,
  imageMode,
  ratio,
  resolution,
  customRatio,
  sizeError,
  dimensions,
  outputOptions,
  currentModel,
  choices,
  handleAspectRatioChange,
  handleCustomRatioChange,
}: Pick<
  ImageGeneratorControlsProps,
  | "imageMode"
  | "ratio"
  | "resolution"
  | "customRatio"
  | "sizeError"
  | "dimensions"
  | "outputOptions"
  | "currentModel"
  | "choices"
  | "handleAspectRatioChange"
  | "handleCustomRatioChange"
> & { surface?: "canvas" | "preference"; disabled?: boolean }) {
  const caps = currentModel?.imageCapabilities;
  const ratioOptions =
    caps?.aspectRatios || surface === "preference"
      ? Object.values(choices.ratios)
      : RATIO_PRESETS.map(([, ratio]) => ratio);
  const providerFraming = caps?.providerAspectRatio;
  const autoDisabled = surface === "canvas" && !providerFraming;
  const framing = providerFraming === "size-auto" ? "比例和尺寸" : "比例";
  const automaticSize =
    !outputOptions.size &&
    (resolution === "auto" || ratio === IMAGE_ASPECT_RATIO_AUTO);
  return (
    <>
      {surface === "canvas" && (
        <div className="mt-5">
          <p
            className="mb-2 text-xs font-medium"
            title="尺寸随比例联动，实际输出以模型结果为准"
          >
            尺寸
          </p>
          <div className="flex items-center gap-2" aria-live="polite">
            <label className="flex min-w-0 flex-1 items-center gap-2 rounded-lg bg-muted/60 px-3">
              <span
                aria-hidden="true"
                className="text-xs text-muted-foreground"
              >
                W
              </span>
              <input
                disabled={disabled}
                aria-label="宽度"
                readOnly
                value={automaticSize ? "auto" : (dimensions?.width ?? "—")}
                className="h-9 w-full min-w-0 bg-transparent text-xs outline-none"
              />
            </label>
            <Link2
              aria-hidden="true"
              className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
            />
            <label className="flex min-w-0 flex-1 items-center gap-2 rounded-lg bg-muted/60 px-3">
              <span
                aria-hidden="true"
                className="text-xs text-muted-foreground"
              >
                H
              </span>
              <input
                disabled={disabled}
                aria-label="高度"
                readOnly
                value={automaticSize ? "auto" : (dimensions?.height ?? "—")}
                className="h-9 w-full min-w-0 bg-transparent text-xs outline-none"
              />
            </label>
          </div>
        </div>
      )}
      {ratioOptions.length > 0 && (
        <fieldset className="mt-5">
          <legend className="mb-2 text-xs font-medium">宽高比</legend>
          <RatioPicker
            value={ratio}
            options={[
              ...ratioOptions,
              {
                value: IMAGE_ASPECT_RATIO_AUTO,
                label: "自动",
                disabled: autoDisabled,
              },
            ]}
            disabled={disabled}
            onChange={handleAspectRatioChange}
          />
          {surface === "canvas" &&
            (autoDisabled || ratio === IMAGE_ASPECT_RATIO_AUTO) &&
            sizeError !== UNSUPPORTED_PROVIDER_IMAGE_ASPECT_RATIO && (
              <p className="mt-1 text-xs text-muted-foreground">
                {autoDisabled
                  ? UNSUPPORTED_PROVIDER_IMAGE_ASPECT_RATIO
                  : imageMode === "image-to-image"
                    ? `自动时由供应商/模型选择${framing}，不保证保持参考图比例。`
                    : `自动时由供应商选择${framing}。`}
              </p>
            )}
        </fieldset>
      )}
      {surface === "canvas" &&
        ratioOptions.length > 0 &&
        (!caps?.aspectRatios || caps.supportsCustomSize) && (
          <details
            className="mt-3 text-xs text-muted-foreground"
            open={ratio === "custom" || undefined}
          >
            <summary
              className={
                disabled
                  ? "cursor-not-allowed"
                  : "w-fit cursor-pointer rounded py-1 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
              }
              aria-disabled={disabled || undefined}
              tabIndex={disabled ? -1 : undefined}
              onClick={(event) => {
                if (disabled) event.preventDefault();
              }}
              onKeyDown={(event) => {
                if (disabled && (event.key === "Enter" || event.key === " "))
                  event.preventDefault();
              }}
            >
              自定义比例
            </summary>
            <div className="mt-2 flex gap-2">
              <Input
                disabled={disabled}
                aria-label="自定义宽高比"
                aria-invalid={!!sizeError}
                value={customRatio}
                onChange={(event) =>
                  handleCustomRatioChange(event.target.value)
                }
                placeholder="16:9 或 1.78"
                className="h-8 min-w-0 flex-1 text-xs"
              />
            </div>
          </details>
        )}
    </>
  );
}
