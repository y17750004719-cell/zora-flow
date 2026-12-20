import {
  groupGenerationModels,
  matchesModelGroup,
  preferredModelSpec,
} from "@/components/settings/generation-model-groups";
import {
  type ImageModelInfo,
  type VideoModelInfo,
  resolveImageCapabilitiesForProtocol,
} from "@zora/shared";
import { expect, it } from "vitest";
import { getZhenzhenImageCapabilities } from "../../addons/zhenzhen/image-options";

const common = {
  outputFormats: ["png", "svg"],
  qualities: [],
  resolutions: ["2k", "4k", "8k"],
  svg: { modes: ["text-to-image"], reasoningEfforts: [] },
  inputModes: ["text-to-image"],
  maxOutputs: 1,
  layerDecomposition: "prompt-multi-image",
} satisfies NonNullable<ImageModelInfo["imageCapabilities"]>;

function image(
  displayName: string,
  provider: string,
  imageCapabilities: ImageModelInfo["imageCapabilities"] = common,
): ImageModelInfo {
  return {
    id: `${provider}:${displayName}`,
    displayName,
    model: displayName,
    provider,
    description: "",
    imageCapabilities,
  };
}

it("merges matching routes, unordered option sets and resolution variants while preserving metadata", () => {
  const routes = [
    image("nano-banana-3", "change2pro"),
    ...["2k", "4k", "8k"].map((resolution) => ({
      ...image(`gemini-nano-banana-3-${resolution}`, "comfyui"),
      imageCapabilities: {
        ...common,
        resolutions: ["8k", "4k", "2k"],
        requestFields: ["image_size"],
        providerAspectRatio: "omit" as const,
        defaultResolution: resolution,
      },
    })),
  ];
  const [group] = groupGenerationModels("image", routes);
  if (!group) throw new Error("Missing image group");
  expect(group.name).toBe("Nano Banana 3");
  expect(group.specs).toHaveLength(1);
  expect(group.specs[0]?.providers).toEqual(["change2pro", "comfyui"]);
  expect(group.specs[0]?.routes).toEqual(routes);
  expect(group.highlights).toEqual(["拆图层", "SVG"]);
  expect(matchesModelGroup(group, "banana-3-8k")).toBe(true);
  expect(matchesModelGroup(group, "comfyui")).toBe(true);
});

it("labels distinct specs from one supplier uniquely and prefers an exact supplier search", () => {
  const restricted = { ...common, svg: { modes: [], reasoningEfforts: [] } };
  const [group] = groupGenerationModels("image", [
    image("zhenzhen-image-nb-3-variant", "ZHENZHEN", {
      ...restricted,
      resolutions: ["4k"],
    }),
    image("nano-banana-3", "change2pro"),
    image("zhenzhen-image-nb-3", "ZHENZHEN", restricted),
  ]);
  if (!group) throw new Error("Missing image group");
  expect(group.specs.map((spec) => spec.label)).toEqual([
    "通用能力",
    "ZHENZHEN",
    "ZHENZHEN 2",
  ]);
  expect(preferredModelSpec(group, "zhenzhen")?.providers).toEqual([
    "ZHENZHEN",
  ]);
});

it("maps plugin aliases and keeps unknown and video names recognizable", () => {
  expect(
    groupGenerationModels("image", [
      image("zhenzhen-image-nb-2.1-lowprice", "ZHENZHEN"),
      image("dola-seedream-5.5-i2i", "ZHENZHEN"),
      image("zhenzhen-image-g-v2.6-lowprice", "ZHENZHEN"),
      image("midjourney-v7", "studio"),
      image("Custom Image", "first"),
      image("custom image", "second"),
    ]).map((group) => group.name),
  ).toEqual([
    "Nano Banana 2.1",
    "Seedream 5.5",
    "GPT Image 2.6",
    "Midjourney",
    "Custom Image",
  ]);
  const video = (displayName: string, provider: string): VideoModelInfo => ({
    id: `${provider}:${displayName}`,
    provider,
    displayName,
    description: "",
    capabilities: {
      textToVideo: true,
      imageToVideo: true,
      videoToVideo: false,
      audio: true,
    },
  });
  const videos = groupGenerationModels("video", [
    video("Vendor/Video Example", "first"),
    video("video example", "second"),
  ]);
  expect(videos).toHaveLength(1);
  expect(videos[0]?.name).toBe("Vendor/Video Example");
  expect(videos[0]?.highlights).toEqual(["音频"]);
});

it.each([
  ["nano-banana-2.1", "gemini-nano-banana-2.1", true],
  ["nano-banana-pro", "nano-banana-pro", false],
  ["gemini-3-pro-image", "gemini-3-pro-image", false],
  ["gemini-3.1-flash-image", "gemini-3.1-flash-image", false],
  ["gemini-2.5-flash-image", "gemini-2.5-flash-image", false],
])("groups actual route capabilities for %s", (gemini, openai, zhenzhen) => {
  const routes = [
    image(
      gemini,
      "change2pro",
      resolveImageCapabilitiesForProtocol(gemini, "gemini"),
    ),
    image(
      openai,
      "comfyui",
      resolveImageCapabilitiesForProtocol(openai, "openai"),
    ),
    ...(zhenzhen
      ? ["zhenzhen-image-nb-2.1", "zhenzhen-image-nb-2.1-lowprice"].map(
          (name) =>
            image(
              name,
              "ZHENZHEN",
              getZhenzhenImageCapabilities(name).imageCapabilities,
            ),
        )
      : []),
  ];
  const [group] = groupGenerationModels("image", routes);
  expect(group?.specs.map((spec) => spec.label)).toEqual(
    zhenzhen ? ["通用能力", "ZHENZHEN"] : ["通用能力"],
  );
  expect(group?.specs[0]?.providers).toEqual(["change2pro", "comfyui"]);
});
