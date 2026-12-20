import {
  type ImageModelInfo,
  type VideoModelInfo,
  normalizeCatalogModelName,
  resolveImageModelProfile,
} from "@zora/shared";

export type ModelKind = "image" | "video";
export type GenerationModel = ImageModelInfo | VideoModelInfo;

export interface ModelSpec {
  id: string;
  label: string;
  providers: string[];
  routes: [GenerationModel, ...GenerationModel[]];
}

export interface ModelGroup {
  id: string;
  name: string;
  highlights: string[];
  iconModel: GenerationModel;
  specs: ModelSpec[];
}

const familyNames: Record<string, string> = {
  "nano-banana-3": "Nano Banana 3",
  "nano-banana-2.1": "Nano Banana 2.1",
  "nano-banana-pro": "Nano Banana Pro",
  "nano-banana-legacy": "Nano Banana",
  "gemini-3-pro-image": "Gemini 3 Pro Image",
  "gemini-3.1-flash-image": "Gemini 3.1 Flash Image",
  "gemini-2.5-flash-image": "Gemini 2.5 Flash Image",
  "gpt-image-2.6-sunburst-flare": "GPT Image 2.6",
  "gpt-image-2.5-sunburst-flare": "GPT Image 2.5",
  "gpt-image-2.5": "GPT Image 2.5",
  "gpt-image-2": "GPT Image 2",
  "gpt-image-1.5": "GPT Image 1.5",
  "gpt-image-1-mini": "GPT Image 1 Mini",
  "gpt-image-1": "GPT Image 1",
  "chatgpt-image-latest": "ChatGPT Image",
  "seedream-5.5": "Seedream 5.5",
  "seedream-layer-decomposition": "Seedream 图层拆分",
  midjourney: "Midjourney",
};

const aliases = [
  ["zhenzhen-image-nb-3", "nano-banana-3"],
  ["zhenzhen-image-nb-2.1", "nano-banana-2.1"],
  ["zhenzhen-image-g-v2.6-", "gpt-image-2.6-sunburst-flare"],
  ["dola-seedream-5.5", "seedream-5.5"],
  ["midjourney", "midjourney"],
] as const;

const ignoredFields = new Set([
  "requestFields",
  "providerAspectRatio",
  "defaultResolution",
]);
// These arrays describe sets of supported options, unlike ordered ranges.
const optionSets = new Set([
  "outputFormats",
  "qualities",
  "resolutions",
  "aspectRatios",
  "inputModes",
  "backgrounds",
  "thinkingLevels",
  "complexityLevels",
  "inputFidelities",
  "moderationLevels",
  "modes",
  "reasoningEfforts",
  "allowedDurations",
  "allowedResolutions",
  "allowedAspectRatios",
]);

function normalizeCapabilities(value: unknown, field?: string): unknown {
  if (Array.isArray(value)) {
    const items = value.map((item) => normalizeCapabilities(item));
    return field && optionSets.has(field) ? items.sort() : items;
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key, item]) => !ignoredFields.has(key) && item !== undefined)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => [key, normalizeCapabilities(item, key)]),
    );
  }
  return value;
}

function familyIdentity(kind: ModelKind, model: GenerationModel) {
  const { displayName } = model;
  const { leaf } = normalizeCatalogModelName(displayName);
  if (kind === "image") {
    const profileId =
      aliases.find(([prefix]) => leaf.startsWith(prefix))?.[1] ??
      resolveImageModelProfile(displayName)?.id;
    if (profileId && !profileId.startsWith("generic-")) {
      return { id: profileId, name: familyNames[profileId] ?? displayName };
    }
  }
  return { id: `name:${leaf}`, name: displayName };
}

export function routeProvider(route: GenerationModel) {
  return route.providerId ?? route.provider;
}

function imageCapabilities(route: GenerationModel) {
  return (route as ImageModelInfo).imageCapabilities;
}

export function routeRequestFields(route: GenerationModel): readonly string[] {
  const video = route as VideoModelInfo & {
    capabilities?: { requestFields?: readonly string[] };
    requestFields?: readonly string[];
  };
  return (
    imageCapabilities(route)?.requestFields ??
    video.capabilities?.requestFields ??
    video.requestFields ??
    []
  );
}

function fingerprint(kind: ModelKind, route: GenerationModel) {
  if (kind === "image")
    return JSON.stringify(
      normalizeCapabilities(imageCapabilities(route) ?? null),
    );
  const { capabilities, limits } = route as VideoModelInfo;
  return JSON.stringify(normalizeCapabilities({ capabilities, limits }));
}

function highlights(
  kind: ModelKind,
  groupId: string,
  routes: GenerationModel[],
) {
  if (kind === "video") {
    const videos = routes as VideoModelInfo[];
    return [
      videos.some(
        (route) =>
          route.capabilities?.imageToVideo &&
          (route.limits?.maxInputImages ?? 0) >= 2,
      )
        ? "首尾帧"
        : "",
      videos.some((route) => route.capabilities?.audio) ? "音频" : "",
    ].filter(Boolean);
  }
  const caps = routes.map(imageCapabilities);
  const resolution = caps.some((cap) => cap?.resolutions.includes("8k"))
    ? "8K"
    : caps.some((cap) => cap?.resolutions.includes("4k"))
      ? "4K"
      : "";
  return [
    caps.some((cap) => cap?.layerDecomposition) ? "拆图层" : "",
    caps.some((cap) => cap?.svg || cap?.outputFormats.includes("svg"))
      ? "SVG"
      : "",
    resolution,
    caps.some((cap) => cap?.supportsEditMask) ? "蒙版" : "",
    groupId === "midjourney" ? "MJ" : "",
  ]
    .filter(Boolean)
    .slice(0, 2);
}

export function groupGenerationModels(
  kind: ModelKind,
  models: readonly GenerationModel[],
): ModelGroup[] {
  const families = new Map<
    string,
    { name: string; routes: [GenerationModel, ...GenerationModel[]] }
  >();
  for (const model of models) {
    const { id, name } = familyIdentity(kind, model);
    const existing = families.get(id);
    if (existing) existing.routes.push(model);
    else families.set(id, { name, routes: [model] });
  }
  return Array.from(families, ([id, { name, routes }]) => {
    const byCapability = new Map<
      string,
      [GenerationModel, ...GenerationModel[]]
    >();
    for (const route of routes) {
      const hash = fingerprint(kind, route);
      const existing = byCapability.get(hash);
      if (existing) existing.push(route);
      else byCapability.set(hash, [route]);
    }
    const specs = Array.from(byCapability, ([id, routes]) => ({
      id,
      providers: [...new Set(routes.map(routeProvider))].sort(),
      routes,
    })).sort(
      (left, right) =>
        right.providers.length - left.providers.length ||
        Number(
          right.providers.some(
            (provider) => provider.toLowerCase() !== "zhenzhen",
          ),
        ) -
          Number(
            left.providers.some(
              (provider) => provider.toLowerCase() !== "zhenzhen",
            ),
          ) ||
        right.routes.length - left.routes.length ||
        left.providers.join(" ").localeCompare(right.providers.join(" ")) ||
        left.id.localeCompare(right.id),
    );
    const labelCounts = new Map<string, number>();
    return {
      id,
      name,
      highlights: highlights(kind, id, routes),
      iconModel: routes[0],
      specs: specs.map((spec, index) => {
        const label = index === 0 ? "通用能力" : spec.providers.join(" / ");
        const count = (labelCounts.get(label) ?? 0) + 1;
        labelCounts.set(label, count);
        return { ...spec, label: count === 1 ? label : `${label} ${count}` };
      }),
    };
  });
}

export function matchesModelGroup(group: ModelGroup, query: string) {
  return (
    group.name.toLowerCase().includes(query) ||
    group.id.toLowerCase().includes(query) ||
    group.specs.some((spec) =>
      spec.routes.some((route) =>
        [
          routeProvider(route),
          route.provider,
          route.displayName,
          route.model,
          (route as ImageModelInfo).capabilityModel,
          route.id,
        ].some((value) => value?.toLowerCase().includes(query)),
      ),
    )
  );
}

export function preferredModelSpec(group: ModelGroup, query: string) {
  const exact = (spec: ModelSpec) =>
    spec.providers.some((provider) => provider.toLowerCase() === query);
  return (
    group.specs.find((spec) => spec.providers.length === 1 && exact(spec)) ??
    group.specs.find(exact) ??
    group.specs[0]
  );
}
