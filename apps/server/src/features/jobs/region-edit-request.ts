import type { ImageRegion } from "@zora/addon-sdk";
import { createTransparentEditMask } from "@zora/addon-sdk/image-expand";
import {
  fitRegionSizeToBounds,
  pickNearestAspectRatio,
  pickRegionResolution,
} from "@zora/addon-sdk/image-size";
import {
  IMAGE_RATIOS,
  type ImageExpandResolution,
  type ImageModelCapabilities,
  resolveRegionEditStrategy,
} from "@zora/shared";
import type { ImageGenerateParams } from "../../generation/types.js";
import { GenerationError } from "../../generation/utils.js";

export async function buildRegionEditGenerateParams(
  params: ImageGenerateParams,
  region: ImageRegion,
  capabilities: ImageModelCapabilities | undefined,
  requestedResolution?: ImageExpandResolution,
): Promise<ImageGenerateParams> {
  const strategy = resolveRegionEditStrategy(capabilities);
  if (!strategy)
    throw new GenerationError(
      "image",
      "invalid_input",
      "该模型不支持区域编辑。",
    );

  const {
    editMask: _editMask,
    size,
    aspectRatioMode,
    outputFormat,
    resolution,
    ...cleanParams
  } = params;
  const preservedOptions =
    strategy === "mask"
      ? {
          ...(!requestedResolution && size !== undefined ? { size } : {}),
          ...(!requestedResolution && aspectRatioMode !== undefined
            ? { aspectRatioMode }
            : {}),
          ...(outputFormat !== undefined ? { outputFormat } : {}),
        }
      : {};
  const result: ImageGenerateParams = {
    ...cleanParams,
    ...preservedOptions,
    inputImages:
      strategy === "mask"
        ? [region.original]
        : [region.original, region.marked],
    ...(strategy === "mask"
      ? { editMask: await createTransparentEditMask(region) }
      : {}),
  };

  if (
    !requestedResolution &&
    (params.aspectRatio !== undefined ||
      (strategy === "mask" &&
        (size !== undefined || aspectRatioMode !== undefined)))
  )
    return resolution === undefined ? result : { ...result, resolution };

  const targetEdge = requestedResolution === "4k" ? 4096 : 2048;
  if (capabilities?.customSize) {
    const scale = requestedResolution
      ? targetEdge / Math.max(region.width, region.height)
      : 1;
    const fitted = fitRegionSizeToBounds(
      region.width * scale,
      region.height * scale,
      capabilities.customSize,
    );
    if (fitted) result.size = `${fitted.width}x${fitted.height}`;
    else if (capabilities.resolutions.includes("auto"))
      result.resolution = "auto";
  } else if (capabilities?.exactSizes?.length) {
    const sizes = capabilities.exactSizes.map((size) => size.replace("x", ":"));
    if (requestedResolution) {
      const edgeDistance = (size: string) =>
        Math.abs(Math.max(...size.split(":").map(Number)) - targetEdge);
      sizes.sort((a, b) => edgeDistance(a) - edgeDistance(b));
    }
    result.size = pickNearestAspectRatio(
      region.width,
      region.height,
      sizes,
    ).replace(":", "x");
  } else {
    result.aspectRatio = pickNearestAspectRatio(
      region.width,
      region.height,
      capabilities?.aspectRatios?.length
        ? capabilities.aspectRatios
        : Object.values(IMAGE_RATIOS),
    );
    const supported = capabilities?.resolutions ?? [];
    const resolution =
      (requestedResolution &&
        supported.find(
          (value) => value.toLowerCase() === requestedResolution,
        )) ??
      pickRegionResolution(region.width, region.height, supported);
    if (resolution !== undefined) result.resolution = resolution;
  }
  return result;
}
