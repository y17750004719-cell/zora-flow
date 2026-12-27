"use client";

import { imagePreferenceParamsSchema } from "@zora/shared";
import type { RefObject } from "react";
import type { useImageModelPreference } from "../../hooks/use-image-model-preference";
import { sanitizeImagePreferenceForModel } from "../../lib/media-preference-sanitize";
import {
  type ImageSettingsValue,
  getImageParameterChoices,
  normalizeWorkflowImageSettings,
  readWorkflowImageSettings,
} from "../../providers/image-options";
import { ImageGenerationSettingsForm } from "../canvas/image-generation-settings-form";
import { MediaModelSelect } from "./media-model-select";

export function ImagePreferenceTab({
  state,
  disabled = false,
  portalContainer,
  nativeAvailable = false,
  nativeEngine = "codex",
}: {
  state: ReturnType<typeof useImageModelPreference>;
  disabled?: boolean;
  portalContainer?: RefObject<HTMLDialogElement | null>;
  nativeAvailable?: boolean;
  nativeEngine?: "codex" | "antigravity-acp";
}) {
  const { preference, selectedModel: model, updateParams } = state;
  const params =
    model && preference.params
      ? sanitizeImagePreferenceForModel(preference.params, model)
      : preference.params;
  const values = params ?? {};
  const defaults = model
    ? normalizeWorkflowImageSettings(model.id, model, {}, "text-to-image")
    : {};
  const resolution = values.resolution ?? defaults.resolution ?? "";
  const choices = getImageParameterChoices(model?.id ?? "", model);
  const ratio = values.aspectRatio ?? defaults.aspectRatio ?? "";
  const changeOutput = (value: ImageSettingsValue) => {
    updateParams(
      imagePreferenceParamsSchema.parse({
        ...readWorkflowImageSettings({ ...values, ...value }),
        svg: value.svg,
      }),
    );
  };
  return (
    <MediaModelSelect
      disabled={disabled}
      imageSelection={{
        mode: preference.mode,
        nativeAvailable,
        nativeEngine,
        setMode: state.setMode,
      }}
      portalContainer={portalContainer}
      models={state.models}
      model={preference.models[0]}
      onChange={state.selectModelFromPicker}
      status={state.catalogStatus}
      retry={state.retryCatalog}
      unavailable={state.unavailable}
      onReset={state.resetParams}
    >
      {model && preference.mode === "manual" && (
        <ImageGenerationSettingsForm
          key={model.id}
          surface="preference"
          disabled={disabled}
          currentModel={model}
          ratio={ratio}
          resolution={resolution}
          customRatio=""
          sizeError={null}
          dimensions={undefined}
          quality={values.quality ?? defaults.quality ?? ""}
          thinkingLevel={
            params?.thinkingLevel ?? defaults.thinkingLevel ?? "minimal"
          }
          outputFormat={values.outputFormat}
          outputOptions={values}
          imageMode="text-to-image"
          choices={choices}
          handleAspectRatioChange={(aspectRatio) =>
            updateParams({ aspectRatio })
          }
          handleCustomRatioChange={() => {}}
          handleResolutionChange={(next) => updateParams({ resolution: next })}
          handleQualityChange={(quality) => updateParams({ quality })}
          handleThinkingLevelChange={(thinkingLevel) =>
            updateParams({ thinkingLevel })
          }
          handleOutputFormatChange={(format) =>
            updateParams({
              outputFormat:
                imagePreferenceParamsSchema.shape.outputFormat.parse(format),
              ...(format === "gif" && choices.resolutions.includes("auto")
                ? { resolution: "auto" }
                : {}),
            })
          }
          handleOutputOptionsChange={changeOutput}
        />
      )}
    </MediaModelSelect>
  );
}
