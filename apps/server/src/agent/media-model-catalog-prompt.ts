import type { ZhenzhenVideoModel } from "@zora/addon-zhenzhen/server/video-models";
import {
  imageCatalogProtocol,
  isLayerDecompositionOnlyModel,
  resolveImageModelProfile,
} from "@zora/shared";
import { z } from "zod";
import { getImageAddon, getVideoAddon } from "../addons/registry.js";
import type {
  AvailableModel,
  AvailableVideoModel,
} from "../generation/providers/registry.js";

const list = (label: string, values?: readonly (number | string)[]) =>
  values?.length ? `${label}=${values.join("/")}` : undefined;
const line = (id: string, fields: (string | false | undefined)[]) =>
  [id, ...fields.filter(Boolean)].join("; ");

export function modelCatalogField(
  kind: "image" | "video",
  models: readonly { id: string }[],
  catalog: string,
) {
  const ids = [...new Set(models.map(({ id }) => id))];
  return (ids.length ? z.enum(ids) : z.string().min(1))
    .optional()
    .describe(catalog || `No ${kind} models available.`);
}

export function formatImageModelCatalogForAgent(
  models: readonly AvailableModel[],
) {
  return models
    .filter((model) => !isLayerDecompositionOnlyModel(model.imageCapabilities))
    .map(
      ({
        id,
        displayName,
        description,
        imageCapabilities: c,
        protocol,
        capabilityModel,
        model,
      }) => {
        const route = imageCatalogProtocol(protocol);
        const options =
          getImageAddon(id)?.manifest.id ??
          (route === "gemini" ||
          (route === "openai" &&
            resolveImageModelProfile(capabilityModel ?? model ?? id)
              ?.openaiWire)
            ? route
            : undefined);
        return line(id, [
          displayName !== id && displayName,
          description !== displayName && description.replace(/\s+/g, " "),
          list("input", c?.inputModes),
          c?.maxInputImages !== undefined && `images<=${c.maxInputImages}`,
          list("ratios", c?.aspectRatios),
          list("resolutions", c?.resolutions),
          list("qualities", c?.qualities),
          list("thinking", c?.thinkingLevels),
          list("formats", c?.outputFormats),
          c?.gif &&
            `GIF ${c.gif.modes.join("/")}, frames=${c.gif.frameCountRange.join("-")}, ms>=${c.gif.minFrameDurationMs}${c.gif.frameDurationStepMs ? ` step=${c.gif.frameDurationStepMs}` : ""}`,
          c?.svg &&
            `SVG ${c.svg.modes.join("/")}${c.svg.reasoningEfforts.length ? `, effort=${c.svg.reasoningEfforts.join("/")}` : ""}${c.svg.modelRequired ? `, model=${c.svg.model}` : ""}`,
          list("backgrounds", c?.backgrounds),
          list("moderation", c?.moderationLevels),
          list("complexity", c?.complexityLevels),
          list("fidelity", c?.inputFidelities),
          c?.supportsOutputCompression && "outputCompression",
          options && `options=${options}`,
        ]);
      },
    )
    .join("\n");
}

export function formatVideoModelCatalogForAgent(
  models: readonly AvailableVideoModel[],
) {
  return models
    .map((model) => {
      const addon = getVideoAddon(model.id);
      const details = addon
        ? (model.details as ZhenzhenVideoModel | undefined)
        : undefined;
      const c = model.capabilities ?? details?.capabilities;
      const l = model.limits ?? details?.limits;
      const rules = details?.rules;
      return line(model.id, [
        c?.textToVideo && "text-to-video",
        c?.imageToVideo && "image-to-video",
        c?.videoToVideo && "video-to-video",
        l && `images=${rules?.minImages ?? 0}-${l.maxInputImages}`,
        l?.durationMode === "auto"
          ? "duration=auto"
          : (list("seconds", l?.allowedDurations) ??
            (l && `seconds<=${l.maxDuration}`)),
        list("resolutions", l?.allowedResolutions) ??
          (l && `resolution<=${l.maxResolution}`),
        list("ratios", l?.allowedAspectRatios),
        c?.audio &&
          (model.capabilities?.audioToggle === false
            ? "audio (fixed)"
            : "enableAudio"),
        addon?.manifest.id === "zhenzhen" &&
          rules &&
          "providerOptions.zhenzhen.metadata",
        list("metadata", rules?.metadataFields),
        list("requires", rules?.requiredFields),
      ]);
    })
    .join("\n");
}
