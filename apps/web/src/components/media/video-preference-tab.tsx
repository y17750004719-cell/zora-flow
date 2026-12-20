"use client";

import { videoPreferenceParamsSchema } from "@zora/shared";
import type { RefObject } from "react";
import type { useVideoModelPreference } from "../../hooks/use-video-model-preference";
import { supportedResolutions } from "../../lib/media-display-dimensions";
import { sanitizeVideoPreferenceForModel } from "../../lib/media-preference-sanitize";
import { getVideoAddon } from "../../providers/addons";
import {
  VIDEO_ASPECT_RATIOS,
  VideoGenerationSettingsForm,
} from "../canvas/video-generation-settings-form";
import { MediaModelSelect } from "./media-model-select";

export function VideoPreferenceTab({
  state,
  disabled = false,
  portalContainer,
}: {
  state: ReturnType<typeof useVideoModelPreference>;
  disabled?: boolean;
  portalContainer?: RefObject<HTMLDialogElement | null>;
}) {
  const { preference, selectedModel: model, updateParams } = state;
  const params =
    model && preference.params
      ? sanitizeVideoPreferenceForModel(preference.params, model)
      : {};
  const addon = getVideoAddon(model?.id);
  const durations = model?.limits?.allowedDurations ?? [4, 5, 6, 8];
  const resolutions = supportedResolutions(model);
  return (
    <MediaModelSelect
      disabled={disabled}
      portalContainer={portalContainer}
      models={state.models}
      model={preference.models[0]}
      onChange={state.selectModel}
      status={state.catalogStatus}
      retry={state.retryCatalog}
      unavailable={state.unavailable}
      onReset={state.resetParams}
    >
      {model && (
        <VideoGenerationSettingsForm
          surface="preference"
          disabled={disabled}
          currentModel={model}
          aspectRatio={
            params.aspectRatio ??
            model.limits?.allowedAspectRatios?.[0] ??
            VIDEO_ASPECT_RATIOS[0]
          }
          duration={
            params.duration ??
            model.limits?.defaultDuration ??
            durations[0] ??
            5
          }
          resolution={params.resolution ?? resolutions[0] ?? ""}
          durationOptions={durations}
          resolutionOptions={resolutions}
          enableAudio={params.enableAudio}
          handleAudioChange={(enableAudio) => updateParams({ enableAudio })}
          handleAspectRatioChange={(aspectRatio) =>
            updateParams({ aspectRatio })
          }
          handleDurationChange={(duration) => updateParams({ duration })}
          handleResolutionChange={(resolution) => updateParams({ resolution })}
          providerSettings={
            addon && (
              <addon.VideoSettings
                key={model.id}
                model={model.id}
                surface="preference"
                disabled={disabled}
                value={params}
                onChange={(patch) => {
                  const parsed = videoPreferenceParamsSchema.safeParse(patch);
                  if (parsed.success) updateParams(parsed.data);
                }}
              />
            )
          }
        />
      )}
    </MediaModelSelect>
  );
}
