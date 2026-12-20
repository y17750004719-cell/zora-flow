"use client";

import { SegmentedPlatePicker } from "@/components/ui/motif/resolution-picker";
import {
  IMAGE_ASPECT_RATIO_AUTO,
  type ImageBackground,
  type ImageComplexity,
  type ImageGenerationMode,
  type ImageSvgReasoningEffort,
  getImageOutputFormats,
  isSupportedImageRequestSize,
  supportsImageOutputCompression,
  supportsTransparentImageFormat,
} from "@zora/shared";
import { useState } from "react";
import type { ImageModelInfo } from "../../lib/server-api";
import {
  type ImageSettingsValue,
  normalizeImageOutputOptionsForModel,
} from "../../providers/image-options";

type CapabilityImageSettingsProps = {
  surface?: "canvas" | "preference";
  disabled?: boolean;
  model: ImageModelInfo | undefined;
  value: ImageSettingsValue;
  mode?: ImageGenerationMode;
  onChange: (value: ImageSettingsValue) => void;
};

export function CapabilityImageSettings({
  surface,
  disabled = false,
  model,
  value,
  mode = "text-to-image",
  onChange,
}: CapabilityImageSettingsProps) {
  const [sizeDraft, setSizeDraft] = useState<string>();
  const [durationDraft, setDurationDraft] = useState<string>();
  const [svgModelDraft, setSvgModelDraft] = useState<string>();
  const caps = model?.imageCapabilities;
  if (!caps) return null;
  const formats = getImageOutputFormats(caps, mode);
  const outputFormat =
    value.outputFormat && formats.includes(value.outputFormat)
      ? value.outputFormat
      : formats[0];
  const inputFidelities = caps.inputFidelities ?? [];
  const background = value.background ?? caps.backgrounds?.[0] ?? "auto";
  const outputCompression = value.outputCompression ?? 100;
  const complexity =
    value.complexity ?? caps.complexityLevels?.at(-1) ?? "high";
  const gif = outputFormat === "gif" ? caps.gif : undefined;
  const svg = outputFormat === "svg" ? caps.svg : undefined;
  const update = (patch: Partial<ImageSettingsValue>) =>
    onChange(
      normalizeImageOutputOptionsForModel(model, { ...value, ...patch }, mode),
    );
  const updateSize = (text: string) => {
    const size = text.trim().toLowerCase();
    setSizeDraft(text);
    if (isSupportedImageRequestSize(caps, size, outputFormat)) {
      update({
        size,
        ...(value.aspectRatio === IMAGE_ASPECT_RATIO_AUTO
          ? { aspectRatio: undefined }
          : {}),
      });
    } else if (
      /^[1-9]\d{0,3}:[1-9]\d{0,3}$/.test(size) &&
      (!caps.aspectRatios ||
        caps.supportsCustomSize ||
        caps.aspectRatios.includes(size))
    ) {
      update({
        size: undefined,
        aspectRatio: size,
        ...(value.resolution === "auto" ? { resolution: undefined } : {}),
      });
    } else if (size === "auto" && caps.resolutions.includes("auto")) {
      update({ size: undefined, resolution: "auto" });
    } else if (size === "") {
      update({
        size: undefined,
        ...(value.resolution === "auto" ? { resolution: undefined } : {}),
      });
    }
  };
  const handleBackgroundChange = (background: ImageBackground) =>
    update({
      background,
      ...(background === "transparent" &&
      !supportsTransparentImageFormat(outputFormat)
        ? {
            outputFormat: formats.includes("png")
              ? "png"
              : formats.find((format) =>
                  supportsTransparentImageFormat(format),
                ),
          }
        : {}),
    });
  const updateSvg = (
    patch: Partial<NonNullable<ImageSettingsValue["svg"]>>,
  ) => {
    const svg = { ...(value.svg ?? {}), ...patch };
    update({
      outputFormat,
      svg: svg.model || svg.reasoning?.effort ? svg : undefined,
    });
  };
  return (
    <>
      {surface !== "preference" &&
        !gif?.requiresAutoSize &&
        (caps.supportsExactSize || caps.supportsCustomSize) && (
          <label className="mt-5 block text-xs font-medium">
            请求尺寸
            <input
              disabled={disabled}
              aria-label="请求尺寸"
              value={
                sizeDraft ??
                value.size ??
                (value.resolution === "auto" ? "auto" : "")
              }
              onBlur={() => setSizeDraft(undefined)}
              placeholder={
                caps.exactSizes?.join(" / ") ?? "auto / 3:2 / 1536x1024"
              }
              onChange={(event) => updateSize(event.target.value)}
              className="mt-2 h-8 w-full rounded-md border border-border bg-transparent px-2 font-mono text-xs"
            />
          </label>
        )}
      {!!caps.moderationLevels?.length && (
        <fieldset className="mt-5">
          <legend className="mb-2 text-xs font-medium">内容审核</legend>
          <SegmentedPlatePicker
            disabled={disabled}
            value={
              value.moderation ??
              caps.defaultModeration ??
              caps.moderationLevels[0] ??
              "auto"
            }
            options={caps.moderationLevels.map((value) => ({
              value,
              label: value === "auto" ? "自动" : "较宽松",
            }))}
            onChange={(moderation) => update({ moderation })}
          />
        </fieldset>
      )}
      {mode === "image-to-image" && inputFidelities.length > 0 && (
        <fieldset className="mt-5">
          <legend className="mb-2 text-xs font-medium">
            参考图保真度（仅图片编辑）
          </legend>
          <SegmentedPlatePicker
            aria-label="参考图保真度"
            disabled={disabled}
            value={value.inputFidelity ?? ""}
            options={[
              { value: "", label: "默认" },
              ...inputFidelities.map((value) => ({
                value,
                label: value === "high" ? "高" : "低",
              })),
            ]}
            onChange={(inputFidelity) =>
              update({ inputFidelity: inputFidelity || undefined })
            }
          />
        </fieldset>
      )}
      {!!caps.backgrounds?.length && !gif && (
        <fieldset className="mt-5">
          <legend className="mb-2 text-xs font-medium">背景</legend>
          <SegmentedPlatePicker
            disabled={disabled}
            value={background}
            options={(
              [
                { value: "auto", label: "自动" },
                { value: "transparent", label: "透明" },
                { value: "opaque", label: "不透明" },
              ] as const
            ).filter(({ value }) => caps.backgrounds?.includes(value))}
            onChange={handleBackgroundChange}
          />
        </fieldset>
      )}
      {caps.supportsOutputCompression &&
        supportsImageOutputCompression(outputFormat) && (
          <label className="mt-5 block text-xs">
            <span className="mb-2 flex items-center justify-between font-medium">
              <span>压缩</span>
              <output>{outputCompression}%</output>
            </span>
            <input
              disabled={disabled}
              aria-label="输出压缩"
              type="range"
              min={0}
              max={100}
              step={1}
              value={outputCompression}
              onChange={(event) =>
                update({
                  outputFormat,
                  outputCompression: Number(event.target.value),
                })
              }
              className="w-full accent-foreground"
            />
          </label>
        )}
      {!!caps.complexityLevels?.length && !gif?.excludeComplexity && (
        <fieldset className="mt-5">
          <legend className="mb-2 text-xs font-medium">复杂度</legend>
          <SegmentedPlatePicker
            disabled={disabled}
            value={complexity}
            options={(
              [
                { value: "low", label: "低" },
                { value: "medium", label: "中" },
                { value: "high", label: "高" },
              ] as const
            ).filter(({ value }) => caps.complexityLevels?.includes(value))}
            onChange={(complexity: ImageComplexity) => update({ complexity })}
          />
        </fieldset>
      )}
      {gif && (
        <div className="mt-5 space-y-4">
          <label className="block text-xs">
            <span className="mb-2 flex items-center justify-between font-medium">
              <span>帧数</span>
              <output>
                {value.frameCount ??
                  gif.defaultFrameCount ??
                  gif.frameCountRange[0]}
              </output>
            </span>
            <input
              disabled={disabled}
              aria-label="GIF 帧数"
              type="range"
              min={gif.frameCountRange[0]}
              max={gif.frameCountRange[1]}
              step={1}
              value={
                value.frameCount ??
                gif.defaultFrameCount ??
                gif.frameCountRange[0]
              }
              onChange={(event) =>
                update({ outputFormat, frameCount: Number(event.target.value) })
              }
              className="w-full accent-foreground"
            />
          </label>
          <label className="block text-xs">
            <span className="mb-2 flex items-center justify-between font-medium">
              <span>每帧时长</span>
              <output>
                {value.frameDurationMs ??
                  gif.defaultFrameDurationMs ??
                  gif.minFrameDurationMs}{" "}
                ms
              </output>
            </span>
            <input
              disabled={disabled}
              aria-label="GIF 每帧时长"
              type="number"
              min={gif.minFrameDurationMs}
              step={gif.frameDurationStepMs ?? 1}
              value={
                durationDraft ??
                value.frameDurationMs ??
                gif.defaultFrameDurationMs ??
                gif.minFrameDurationMs
              }
              onChange={(event) => setDurationDraft(event.target.value)}
              onBlur={(event) => {
                if (
                  durationDraft !== undefined &&
                  Number.isFinite(event.currentTarget.valueAsNumber)
                )
                  update({
                    outputFormat,
                    frameDurationMs: event.currentTarget.valueAsNumber,
                  });
                setDurationDraft(undefined);
              }}
              className="w-full accent-foreground"
            />
          </label>
        </div>
      )}
      {svg &&
        (svg.model ||
          svg.allowCustomModel ||
          svg.reasoningEfforts.length > 0) && (
          <div className="mt-5 space-y-4">
            {svg.allowCustomModel && !svg.modelRequired ? (
              <label className="block text-xs font-medium">
                SVG 模型（可选）
                <input
                  disabled={disabled}
                  aria-label="SVG 模型"
                  value={svgModelDraft ?? value.svg?.model ?? ""}
                  onChange={(event) => setSvgModelDraft(event.target.value)}
                  onBlur={() => {
                    if (svgModelDraft !== undefined)
                      updateSvg({ model: svgModelDraft.trim() || undefined });
                    setSvgModelDraft(undefined);
                  }}
                  className="mt-2 h-8 w-full rounded-md border border-border bg-transparent px-2 text-xs"
                />
              </label>
            ) : (
              svg.model && (
                <p className="text-xs font-medium">
                  SVG 模型 <span>{svg.model}</span>
                </p>
              )
            )}
            {svg.reasoningEfforts.length > 0 && (
              <label className="block text-xs font-medium">
                SVG 推理强度
                <select
                  disabled={disabled}
                  aria-label="SVG 推理强度"
                  value={value.svg?.reasoning?.effort ?? ""}
                  onChange={(event) =>
                    updateSvg({
                      reasoning: event.target.value
                        ? {
                            effort: event.target
                              .value as ImageSvgReasoningEffort,
                          }
                        : undefined,
                    })
                  }
                  className="mt-2 h-8 w-full rounded-md border border-border bg-transparent px-2 text-xs"
                >
                  <option value="">默认</option>
                  {svg.reasoningEfforts.map((effort) => (
                    <option key={effort} value={effort}>
                      {effort}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
        )}
    </>
  );
}
