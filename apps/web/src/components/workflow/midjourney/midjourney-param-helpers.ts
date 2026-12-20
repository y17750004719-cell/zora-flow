import { type MjParams, mjParamsSchema, mjVersion } from "@zora/shared";

export function midjourneyImageRefs(
  params: MjParams,
  incoming: readonly { assetId: string }[],
) {
  const assigned = new Set(
    [...params.srefItems, ...params.consistencyRefs]
      .filter((item) => item.kind === "asset")
      .map((item) => item.value),
  );
  return [
    ...new Set([
      ...incoming.map(({ assetId }) => assetId),
      ...params.imageRefs,
    ]),
  ].filter((id) => !assigned.has(id));
}

export function countActiveMidjourneyAdvancedParams(params: MjParams) {
  const version = mjVersion(params.version, params.customVersion ?? "7");
  return (
    countSecondaryMidjourneyAdvancedParams(params, false) +
    [
      (params.stylize ?? 100) !== 100,
      (params.chaos ?? 0) !== 0,
      (params.weird ?? 0) !== 0,
      params.personalize === true || Boolean(params.personalizeCode?.trim()),
      params.srefItems.length > 0,
      Boolean(version.consistency && params.consistencyRefs.length),
    ].filter(Boolean).length
  );
}

export function countSecondaryMidjourneyAdvancedParams(
  params: MjParams,
  countManualReferences = true,
) {
  const version = mjVersion(params.version, params.customVersion ?? "7");
  return [
    params.raw === false,
    params.tile === true,
    countManualReferences &&
      params.srefItems.some((item) => item.kind !== "asset"),
    Boolean(
      countManualReferences &&
        version.consistency &&
        params.consistencyRefs.some((item) => item.kind !== "asset"),
    ),
    Boolean(version.consistency && params.consistencyWeight !== undefined),
    (params.iw ?? 1) !== 1,
    (params.sw ?? 0) !== 0,
    version.sv && params.sv !== undefined,
    version.modern && params.exp !== undefined,
    params.stop !== undefined,
    params.seed !== undefined,
    !!params.no?.trim(),
    !!params.customArgs?.trim(),
  ].filter(Boolean).length;
}

export function resetMidjourneyAdvancedParams(params: MjParams) {
  const defaults = mjParamsSchema.parse({
    version: params.version,
    ...(params.customVersion ? { customVersion: params.customVersion } : {}),
    ...(params.connectionId ? { connectionId: params.connectionId } : {}),
    aspectRatio: params.aspectRatio,
    speedMode: params.speedMode,
  });
  return {
    ...defaults,
    imageRefs: params.imageRefs,
    quality: params.quality,
    srefItems: [],
    consistencyRefs: [],
    stylize: undefined,
    chaos: undefined,
    weird: undefined,
    exp: undefined,
    tile: undefined,
    personalize: undefined,
    personalizeCode: undefined,
    seed: undefined,
    stop: undefined,
    no: undefined,
    customArgs: undefined,
    iw: undefined,
    sw: undefined,
    sv: undefined,
    consistencyWeight: undefined,
  };
}

export function applyMidjourneyVersionPatch(
  params: MjParams,
  version: MjParams["version"],
  customVersion = params.customVersion,
) {
  return mjParamsSchema.parse({ ...params, version, customVersion });
}

export function midjourneySubmissionParams(params: MjParams): MjParams {
  const version = mjVersion(params.version, params.customVersion);
  const personalizeCode = params.personalizeCode?.trim() || undefined;
  const uniqueItems = <
    T extends { kind: string; value: string; weight?: number | undefined },
  >(
    items: readonly T[],
  ) =>
    Array.from(
      new Map<string, T>(
        items.map((item) => [assetKey(item), item] as const),
      ).values(),
    );
  const srefItems = uniqueItems(params.srefItems);
  const styleAssetIds = new Set(
    srefItems.filter((item) => item.kind === "asset").map((item) => item.value),
  );
  const consistencyRefs = version.consistency
    ? uniqueItems(params.consistencyRefs).filter(
        (item) => item.kind !== "asset" || !styleAssetIds.has(item.value),
      )
    : [];
  return {
    ...params,
    imageRefs: [...new Set(params.imageRefs)],
    personalize: personalizeCode ? true : params.personalize,
    personalizeCode,
    srefItems,
    consistencyRefs,
    quality: version.quality.some((choice) => choice === params.quality)
      ? params.quality
      : undefined,
    exp: version.modern ? params.exp : undefined,
    sv: version.sv ? params.sv : undefined,
    iw: params.iw === undefined ? undefined : Math.min(params.iw, version.iw),
    consistencyWeight:
      version.consistency && params.consistencyWeight !== undefined
        ? Math.min(
            params.consistencyWeight,
            version.consistency === "oref" ? 1000 : 100,
          )
        : undefined,
  };
}

function assetKey(item: {
  kind: string;
  value: string;
  weight?: number | undefined;
}) {
  return `${item.kind}:${item.value}:${item.weight ?? ""}`;
}
