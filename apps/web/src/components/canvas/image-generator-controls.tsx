"use client";
import { useComposerBoundary } from "@/components/canvas/composer-boundary";
import { Popover } from "@base-ui/react/popover";
import { IMAGE_ASPECT_RATIO_AUTO } from "@zora/shared";
import type {
  ImageGenerationMode,
  ImageOutputOptions,
  ImageThinkingLevel,
} from "@zora/shared";
import { ChevronDown, X } from "lucide-react";
import type { ReactNode } from "react";
import type { ImageModelInfo } from "../../lib/server-api";
import type { getImageParameterChoices } from "../../providers/image-options";
import { getImageOutputSummary } from "../../providers/image-options";
import type { ImageSettingsValue } from "../../providers/image-options";
import { mediaModelGroups } from "../media/media-model-groups";
import { ModelSelect } from "../ui/motif/model-select";
import { GenerateButton } from "./generator-composer";
import {
  ImageGenerationSettingsForm,
  QUALITIES,
} from "./image-generation-settings-form";

export const imageGeneratorDropdownClass =
  "flex h-8 min-w-0 items-center rounded-lg px-2 text-xs text-foreground transition-colors hover:bg-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring";

export function ImageGeneratorDropdownLabel({
  children,
}: { children: ReactNode }) {
  return (
    <>
      <span className="truncate">{children}</span>
      <ChevronDown
        aria-hidden="true"
        className="h-3 w-3 shrink-0 text-muted-foreground"
      />
    </>
  );
}

export type ImageGeneratorControlsProps = {
  model: string;
  ratio: string;
  resolution: string;
  customRatio: string;
  sizeError: string | null;
  dimensions: { width: number; height: number } | undefined;
  quality: string;
  thinkingLevel: ImageThinkingLevel;
  outputFormat: ImageOutputOptions["outputFormat"];
  outputOptions: ImageSettingsValue;
  imageMode: ImageGenerationMode;
  loading: boolean;
  canSubmit: boolean;
  models: ImageModelInfo[];
  groups?: ReturnType<typeof mediaModelGroups>;
  currentModel: ImageModelInfo | undefined;
  choices: ReturnType<typeof getImageParameterChoices>;
  handleAspectRatioChange: (ratio: string, resolution?: string) => void;
  handleCustomRatioChange: (ratio: string) => void;
  handleResolutionChange: (resolution: string) => void;
  handleQualityChange: (quality: string) => void;
  handleThinkingLevelChange: (level: ImageThinkingLevel) => void;
  handleOutputFormatChange: (format: string) => void;
  handleOutputOptionsChange: (options: ImageSettingsValue) => void;
  handleModelChange: (model: string) => void;
  uploading: boolean;
  handleGenerate: () => void;
  portalContainer?: HTMLElement | null;
};
export function ImageGeneratorControls({
  model,
  ratio,
  resolution,
  customRatio,
  sizeError,
  dimensions,
  quality,
  thinkingLevel,
  outputFormat,
  outputOptions,
  imageMode,
  loading,
  canSubmit,
  models,
  groups,
  currentModel,
  choices,
  handleAspectRatioChange,
  handleCustomRatioChange,
  handleResolutionChange,
  handleQualityChange,
  handleThinkingLevelChange,
  handleOutputFormatChange,
  handleOutputOptionsChange,
  handleModelChange,
  uploading,
  handleGenerate,
  portalContainer,
}: ImageGeneratorControlsProps) {
  const collisionBoundary = useComposerBoundary();
  return (
    <>
      <Popover.Root>
        <Popover.Trigger
          aria-label="图像设置"
          className={`${imageGeneratorDropdownClass} gap-1`}
        >
          <ImageGeneratorDropdownLabel>
            {ratio === IMAGE_ASPECT_RATIO_AUTO &&
            Object.keys(choices.ratios).length
              ? "自动"
              : (getImageOutputSummary(currentModel, outputOptions, quality) ??
                [
                  choices.qualities.length
                    ? (QUALITIES.find((option) => option.value === quality)
                        ?.label ?? quality)
                    : "",
                  resolution !== "auto" && Object.keys(choices.ratios).length
                    ? ratio === "custom"
                      ? customRatio
                      : ratio
                    : "",
                  resolution === "auto" ? "auto" : resolution.toUpperCase(),
                ]
                  .filter(Boolean)
                  .join(" · "))}
          </ImageGeneratorDropdownLabel>
        </Popover.Trigger>
        <Popover.Portal container={portalContainer}>
          <Popover.Positioner
            collisionBoundary={collisionBoundary}
            side="top"
            align="start"
            sideOffset={10}
            className="z-[110]"
          >
            <Popover.Popup
              className="nodrag nopan nowheel nokey max-h-[min(600px,var(--available-height))] w-[304px] max-w-[min(calc(100vw-24px),var(--available-width))] overflow-y-auto rounded-xl border border-border bg-popover p-4 text-popover-foreground shadow-card outline-none"
              onKeyDown={(event) => event.stopPropagation()}
              onPointerDown={(event) => event.stopPropagation()}
            >
              <div className="mb-4 flex items-center justify-between">
                <Popover.Title className="text-sm font-semibold">
                  图像设置
                </Popover.Title>
                <Popover.Close
                  aria-label="关闭图像设置"
                  className="rounded p-1 text-muted-foreground hover:bg-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
                >
                  <X aria-hidden="true" className="h-3.5 w-3.5" />
                </Popover.Close>
              </div>
              <ImageGenerationSettingsForm
                ratio={ratio}
                resolution={resolution}
                customRatio={customRatio}
                sizeError={sizeError}
                dimensions={dimensions}
                quality={quality}
                thinkingLevel={thinkingLevel}
                outputFormat={outputFormat}
                outputOptions={outputOptions}
                imageMode={imageMode}
                currentModel={currentModel}
                choices={choices}
                handleAspectRatioChange={handleAspectRatioChange}
                handleCustomRatioChange={handleCustomRatioChange}
                handleResolutionChange={handleResolutionChange}
                handleQualityChange={handleQualityChange}
                handleThinkingLevelChange={handleThinkingLevelChange}
                handleOutputFormatChange={handleOutputFormatChange}
                handleOutputOptionsChange={handleOutputOptionsChange}
              />
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>

      <div className="flex min-w-0 items-center gap-1">
        <ModelSelect
          ariaLabel="选择图像模型"
          groups={groups ?? mediaModelGroups(models)}
          value={model}
          onValueChange={handleModelChange}
          placeholder={
            model.split(":").pop()?.split("/").pop() || "选择图像模型"
          }
          triggerClassName={`${imageGeneratorDropdownClass} gap-1.5`}
          collisionBoundary={collisionBoundary}
          portalContainer={portalContainer ?? collisionBoundary}
          side="top"
          align="end"
        />
        <GenerateButton
          label="生成图片"
          run={handleGenerate}
          loading={loading}
          disabled={!canSubmit || !!sizeError || uploading}
        />
      </div>
    </>
  );
}
