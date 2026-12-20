import { readFile, readdir } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import {
  IMAGE_MODEL_CATALOG,
  type ImageModelCapabilities,
  type ImageModelProfile,
  type ImageThinkingLevel,
  calculateImageModelSize,
  isLayerDecompositionOnlyModel,
  normalizeCatalogModelName,
  resolveGeminiWireSpec,
  resolveImageCapabilitiesForProtocol,
  resolveImageModelOptions,
  resolveImageModelProfile,
  resolveImageSizeStrategy,
  resolveOpenAIWireSpec,
} from "../../../../packages/shared/src/index.js";
import { SEEDREAM_5_5_CUSTOM_SIZE_BOUNDS } from "../../../../packages/shared/src/models/image-catalog/families/seedream.js";
import { imageCatalogProtocol } from "../../../../packages/shared/src/models/image-catalog/registry.js";

function coreCapabilities({
  defaultResolution,
  requestFields,
  providerAspectRatio,
  ...core
}: ImageModelCapabilities) {
  return core;
}

function normalizeProfile(model: string) {
  return resolveImageModelProfile(model)?.id;
}

describe("image model catalog", () => {
  it.each([
    "nano-banana-3",
    "gemini-nano-banana-3-1k",
    "nano-banana-3-2k",
    "nano-banana-3-4k",
    "nano-banana-3-8k",
    "models/nano-banana-3-preview",
    "nano-banana-3-latest",
    "nano-banana-3-2026-12-10",
    "nano-banana-3-20261210",
    "relay/images:models/nano-banana-3-20261210_4k",
    "relay/images: GEMINI-NANO-BANANA-3 ",
    "nano-banana-3_8k-20261210",
    "gemini-nano-banana-3-2k",
    "gemini-nano-banana-3-4k",
    "gemini-nano-banana-3-8k",
    "comfyui/conn-ae58d28a:gemini-nano-banana-3-8k",
    "nano-banana-3-preview-4k",
    "nano-banana-3-4k-preview",
    "nano-banana-3_1k",
    "nano-banana-3-latest_2k",
    "nano-banana-3_2k-latest",
    "nano-banana-3-2026-12-10_4k",
    "nano-banana-3_8k-2026-12-10",
  ])("shares the Nano 3 profile, capabilities and table for %s", (model) => {
    const profile = IMAGE_MODEL_CATALOG.find(
      ({ id }) => id === "nano-banana-3",
    );
    expect(profile).toBeDefined();
    expect(resolveImageModelProfile(model)).toBe(profile);
    expect(resolveImageSizeStrategy(model, "openai")).toBe(
      profile?.sizeStrategy,
    );
    expect(resolveImageSizeStrategy(model, "gemini")).toBe(
      profile?.sizeStrategy,
    );
    const openai = resolveImageCapabilitiesForProtocol(model, "openai");
    const gemini = resolveImageCapabilitiesForProtocol(model, "gemini");
    expect(coreCapabilities(openai)).toEqual(coreCapabilities(gemini));
    expect(openai.aspectRatios).toBe(profile?.capabilities.aspectRatios);
    expect(openai.aspectRatios).toHaveLength(14);
    expect(isLayerDecompositionOnlyModel(openai)).toBe(false);
    expect(
      resolveOpenAIWireSpec(model).supportsPromptMultiImageDecomposition,
    ).toBe(true);
    expect(openai).toMatchObject({
      outputFormats: ["png", "svg"],
      backgrounds: ["auto", "opaque", "transparent"],
      nativeUpscale: true,
      qualities: [],
      resolutions: ["1k", "2k", "4k", "8k", "auto"],
      thinkingLevels: ["minimal", "medium", "high"],
      defaultThinkingLevel: "medium",
      inputModes: ["text-to-image", "image-to-image"],
      maxInputImages: 14,
      maxOutputs: 1,
      layerDecomposition: "prompt-multi-image",
      layerDecompositionOptions: {
        maxPromptLength: 10_000,
        numLayersRange: [3, 6],
        defaultNumLayers: 4,
        supportsNamedLayers: true,
        maxLayerDescriptionLength: 500,
        resolutions: ["1k", "2k", "4k"],
        defaultResolution: "2k",
        aspectRatios: ["auto", ...(openai.aspectRatios ?? [])],
        defaultAspectRatio: "auto",
        supportsSeed: false,
      },
    });
    expect(resolveGeminiWireSpec(model).supportsImageSize).toBe(true);
    expect(gemini.outputFormats).toBe(profile?.capabilities.outputFormats);
    expect(openai).toMatchObject({
      defaultResolution: "auto",
      requestFields: [
        "aspect_ratio",
        "image_size",
        "thinking_level",
        "background",
        "task",
      ],
      providerAspectRatio: "aspect-ratio-auto",
    });
    expect(gemini).toMatchObject({
      defaultResolution: "1k",
      requestFields: [
        "aspectRatio",
        "imageSize",
        "thinkingLevel",
        "background",
        "task",
      ],
      providerAspectRatio: "omit",
    });
  });

  it.each([
    "nano-banana-2.1",
    "nano-banana-pro",
    "gemini-3.1-flash-image-preview",
    "gemini-2.5-flash-image",
    "gpt-image-2.6-flare",
  ])("leaves layer decomposition disabled for %s", (model) => {
    for (const protocol of ["gemini", "openai"] as const) {
      const capabilities = resolveImageCapabilitiesForProtocol(model, protocol);
      expect(capabilities.layerDecomposition).toBeUndefined();
      expect(capabilities.layerDecompositionOptions).toBeUndefined();
    }
  });

  it("preserves manually selected framing and explicit thinking with automatic resolution", () => {
    const model = "gemini-nano-banana-3-8k";
    expect(resolveImageModelOptions({ model }, "openai")).not.toHaveProperty(
      "thinkingLevel",
    );
    expect(
      resolveImageModelOptions(
        {
          model,
          resolution: "auto",
          aspectRatio: "16:9",
          thinkingLevel: "high",
        },
        "openai",
      ),
    ).toMatchObject({
      resolution: "auto",
      aspectRatio: "16:9",
      thinkingLevel: "high",
    });
  });

  it.each([
    [{ task: "upscale", background: "auto" }, "background"],
    [{ outputFormat: "svg", background: "transparent" }, "transparent"],
    [{ thinkingLevel: "low" as ImageThinkingLevel }, "thinkingLevel"],
  ] as const)("rejects incompatible Nano 3 options %j", (options, error) => {
    expect(() =>
      resolveImageModelOptions(
        { model: "nano-banana-3", ...options },
        "openai",
      ),
    ).toThrow(error);
  });

  const tiers = [
    [0, "1k"],
    [1, "2k"],
    [2, "4k"],
    [3, "8k"],
  ] as const;
  const sizes = [
    ["1:1", "1024x1024", "2048x2048", "4096x4096", "8192x8192"],
    ["1:4", "512x2048", "1024x4096", "2048x8192", "4096x16384"],
    ["1:8", "352x2816", "704x5632", "1408x11264", "2816x22528"],
    ["2:3", "832x1248", "1664x2496", "3328x4992", "6656x9984"],
    ["3:2", "1248x832", "2496x1664", "4992x3328", "9984x6656"],
    ["3:4", "864x1152", "1752x2336", "3504x4672", "7008x9344"],
    ["4:1", "2048x512", "4096x1024", "8192x2048", "16384x4096"],
    ["4:3", "1152x864", "2336x1752", "4672x3504", "9344x7008"],
    ["4:5", "895x1120", "1817x2272", "3634x4544", "7268x9088"],
    ["5:4", "1120x895", "2272x1817", "4544x3634", "9088x7268"],
    ["8:1", "2816x352", "5632x704", "11264x1408", "22528x2816"],
    ["9:16", "756x1344", "1530x2720", "3060x5440", "6120x10880"],
    ["16:9", "1344x756", "2720x1530", "5440x3060", "10880x6120"],
    ["21:9", "1493x640", "3061x1312", "6122x2624", "12244x5248"],
  ] as const;
  it.each(
    sizes.flatMap(([aspectRatio, ...dimensions]) =>
      tiers.map(
        ([index, resolution]) =>
          [aspectRatio, resolution, dimensions[index]] as const,
      ),
    ),
  )(
    "uses the exact Nano 3 %s %s preview dimensions",
    (aspectRatio, resolution, dimensions) => {
      const [width, height] = dimensions.split("x").map(Number);
      const input = { model: "nano-banana-3", aspectRatio, resolution };
      expect(calculateImageModelSize(input, "gemini")).toEqual({
        width,
        height,
      });
      expect(calculateImageModelSize(input, "openai")).toEqual({
        width,
        height,
        size: resolution.toUpperCase(),
      });
    },
  );

  it.each(["auto", undefined])(
    "uses 1K preview dimensions and lowercase auto for %s",
    (resolution) => {
      const aspectRatio = "1:8";
      const input = { model: "nano-banana-3", aspectRatio, resolution };
      expect(calculateImageModelSize(input, "gemini")).toEqual({
        width: 352,
        height: 2816,
      });
      expect(calculateImageModelSize(input, "openai")).toEqual({
        width: 352,
        height: 2816,
        size: "auto",
      });
    },
  );
  it.each([
    "nano-banana-2",
    "nano-banana-2.1",
    "nano-banana-pro",
    "nano-banana-3-pro",
    "gemini-3-pro-image",
    "gemini-3.1-flash-image",
    "gemini-2.5-flash-image",
    "nano-banana-3.1",
    "nano-banana-30",
    "nano-banana-3-preview-extra",
    "nano-banana-3-2k-4k",
    "nano-banana-3-16k",
    "nano-banana-3-preview-2k-latest",
    "nano-banana-3-2k-preview_4k",
    "not-nano-banana-3",
    "models/not_nano-banana-3-20261210",
    "zhenzhen-image-nb-3",
  ])("keeps %s outside the Nano 3 profile", (model) => {
    expect(normalizeProfile(model)).not.toBe("nano-banana-3");
    for (const protocol of ["openai", "gemini"] as const)
      expect(
        resolveImageCapabilitiesForProtocol(model, protocol).resolutions,
      ).not.toContain("8k");
  });

  it("rejects explicit OpenAI quality for Nano 3", () => {
    const model = "nano-banana-3";
    expect(resolveImageModelOptions({ model }, "openai")).not.toHaveProperty(
      "quality",
    );
    expect(() =>
      resolveImageModelOptions({ model, quality: "high" }, "openai"),
    ).toThrow("quality");
  });

  it.each([
    ["gpt-image-2.5-flare", true, true],
    ["gpt-image-2.6-sunburst-2026-11-14", true, true],
    ["gpt-image-2", false, true],
    ["gpt-image-1.5", false, false],
    ["gpt-image-2.5", false, false],
    ["zhenzhen-image-g-v2.6-flare", false, false],
  ])(
    "declares objective size and mask capabilities for %s",
    (model, mask, custom) => {
      const caps = resolveImageCapabilitiesForProtocol(model, "openai");
      expect(caps.supportsEditMask).toBe(mask || undefined);
      if (custom) expect(caps.customSize).toBeDefined();
      else expect(caps.customSize).toBeUndefined();
      if (!custom)
        expect(caps.exactSizes).toEqual([
          "1024x1024",
          "1536x1024",
          "1024x1536",
        ]);
    },
  );

  it.each([
    "gpt-image-2.6-sunburst",
    "gpt-image-2.6-flare",
    "gpt-image-2.6-flare-2026-11-14",
    "zhenzhen-image-g-v2.6-sunburst",
    "zhenzhen-image-g-v2.6-flare",
    "zhenzhen-image-g-v2.6-lowprice",
    "relay/images:ZHENZHEN-IMAGE-G-V2.6-FLARE",
  ])("recognizes GIF support for verified profile %s", (model) => {
    const caps = resolveImageCapabilitiesForProtocol(model, "openai");
    expect(caps.outputFormats).toContain("gif");
    expect(caps.gif).toBeDefined();
  });

  it.each([
    "gpt-image-2.6",
    "gpt-image-2.6-lowprice",
    "image2.6-custom",
    "foo-image-2.6-flare",
    "gpt-image-retired",
    "zhenzhen-image-g-v2.60-flare",
    "zhenzhen-image-g-v2.61-flare",
    "zhenzhen-image-g-v12.6-flare",
    "zhenzhen-image-g-v2.6.1-flare",
    "zhenzhen-image-g-v2.5-flare",
    "zhenzhen-g-v2.6-flare",
    "image-provider/images:chat-v2.6",
  ])(
    "does not infer image output support from unverified model %s",
    (model) => {
      const caps = resolveImageCapabilitiesForProtocol(model, "openai");
      expect(caps.outputFormats).toEqual([]);
      expect(caps.gif).toBeUndefined();
    },
  );
  it.each([
    ["1k", "1:1"],
    ["1.5k", "16:9"],
    ["2k", "4:3"],
  ] as const)("calculates a valid %s %s size", (resolution, aspectRatio) => {
    const result = calculateImageModelSize(
      {
        model: "seedream-v5.5",
        resolution,
        aspectRatio,
      },
      "openai",
    );
    expect(result.width % 16).toBe(0);
    expect(result.height % 16).toBe(0);
    expect(result.width * result.height).toBeGreaterThanOrEqual(921_600);
    expect(result.width * result.height).toBeLessThanOrEqual(4_624_220);
  });

  it("raises a 1K ultrawide request above the minimum pixel floor", () => {
    const result = calculateImageModelSize(
      {
        model: "seedream-v5.5",
        resolution: "1k",
        aspectRatio: "21:9",
      },
      "openai",
    );
    expect(result.width * result.height).toBeGreaterThanOrEqual(921_600);
  });

  it.each(["800x600", "2560x2048", "4097x240", "4096x128"])(
    "rejects invalid explicit size %s",
    (size) =>
      expect(() =>
        calculateImageModelSize({ model: "seedream-v5.5", size }, "openai"),
      ).toThrow(),
  );

  it.each([
    ["1k", "1K"],
    ["1.5k", "1.5K"],
    ["2k", "2K"],
  ] as const)("keeps provider framing resolution %s", (resolution, size) => {
    expect(
      calculateImageModelSize(
        {
          model: "seedream-v5.5",
          resolution,
          aspectRatioMode: "provider",
        },
        "openai",
      ),
    ).toMatchObject({ size });
  });

  it("omits provider size when resolution is automatic", () => {
    expect(
      calculateImageModelSize(
        {
          model: "seedream-v5.5",
          resolution: "auto",
          aspectRatioMode: "provider",
        },
        "openai",
      ),
    ).toMatchObject({ size: "auto" });
  });

  it("keeps extended quality in the OpenAI model family", () => {
    expect(
      resolveImageModelOptions(
        {
          model: "relay:zhenzhen-image-g-v2.6-lowprice",
          quality: "max",
        },
        "openai",
      ).quality,
    ).toBe("max");
    expect(() =>
      resolveImageModelOptions(
        { model: "gpt-image-1.5", quality: "max" },
        "openai",
      ),
    ).toThrow();
    expect(
      resolveImageModelOptions({ model: "gpt-image-1.5" }, "openai").resolution,
    ).toBe("1k");
  });
  it("uses OpenAI quality values for Nano models without enabling size fields", () => {
    expect(() =>
      resolveImageModelOptions(
        { model: "nano-banana", quality: "low" },
        "openai",
      ),
    ).toThrow();
    expect(
      resolveImageModelOptions({ model: "nano-banana" }, "openai").resolution,
    ).toBe("auto");
    expect(() =>
      resolveImageModelOptions(
        { model: "nano-banana", quality: "max" },
        "openai",
      ),
    ).toThrow();
    expect(() =>
      calculateImageModelSize(
        {
          model: "nano-banana",
          size: "1024x1024",
        },
        "openai",
      ),
    ).toThrow("aspect_ratio, not size");
  });
  it("preserves exact requested sizes and checks model-specific bounds", () => {
    expect(
      calculateImageModelSize(
        {
          model: "gpt-image-1.5",
          resolution: "2k",
          size: "1536x1024",
        },
        "openai",
      ),
    ).toEqual({ width: 1536, height: 1024, size: "1536x1024" });
    expect(
      calculateImageModelSize(
        {
          model: "gpt-image-2.6-flare",
          outputFormat: "gif",
          resolution: "4k",
        },
        "openai",
      ),
    ).toEqual({ width: 4096, height: 4096, size: "4096x4096" });
    expect(
      calculateImageModelSize(
        {
          model: "gpt-image-2",
          size: "1536x864",
        },
        "openai",
      ),
    ).toEqual({ width: 1536, height: 864, size: "1536x864" });
    expect(
      calculateImageModelSize(
        { model: "gpt-image-2", resolution: "4k" },
        "openai",
      ),
    ).toEqual({ width: 2880, height: 2880, size: "2880x2880" });
    for (const size of ["4096x4096", "512x512", "2048x512", "1025x1024"])
      expect(() =>
        calculateImageModelSize(
          {
            model: "gpt-image-2",
            size,
          },
          "openai",
        ),
      ).toThrow();
    expect(() =>
      calculateImageModelSize(
        { model: "gpt-image-1.5", aspectRatio: "16:9" },
        "openai",
      ),
    ).toThrow();
  });
  it("uses Gemini model ratios and resolutions without rounding user intent", () => {
    expect(
      resolveImageModelOptions(
        {
          model: "gemini-3.1-flash-image",
          aspectRatio: "1:8",
          resolution: "0.5k",
        },
        "gemini",
      ),
    ).toMatchObject({ aspectRatio: "1:8", resolution: "0.5k" });
    expect(
      calculateImageModelSize(
        {
          model: "gemini-3.1-flash-image",
          aspectRatio: "1:8",
          resolution: "0.5k",
        },
        "gemini",
      ),
    ).toEqual({ width: 192, height: 1536 });
    expect(() =>
      resolveImageModelOptions(
        {
          model: "gemini-3-pro-image",
          aspectRatio: "1:8",
        },
        "gemini",
      ),
    ).toThrow();
    expect(() =>
      resolveImageModelOptions(
        {
          model: "gemini-3-pro-image",
          aspectRatio: "1.78",
        },
        "gemini",
      ),
    ).toThrow();
    expect(
      resolveImageModelOptions({ model: "gemini-2.5-flash-image" }, "gemini")
        .resolution,
    ).toBe("1k");
    expect(() =>
      resolveImageModelOptions(
        {
          model: "gemini-2.5-flash-image",
          resolution: "2k",
        },
        "gemini",
      ),
    ).toThrow();
  });
  it("shares Gemini 3.1 Flash Image capabilities with the Nano Banana 2 name", () => {
    const stable = resolveImageCapabilitiesForProtocol(
      "gemini-3.1-flash-image",
      "gemini",
    );
    const preview = resolveImageCapabilitiesForProtocol(
      "gemini-3.1-flash-image-preview",
      "gemini",
    );
    expect(stable).toMatchObject({
      thinkingLevels: ["minimal", "high"],
      defaultThinkingLevel: "minimal",
    });
    expect(preview).toEqual(stable);
    expect(
      resolveImageModelOptions({ model: "gemini-3.1-flash-image" }, "gemini"),
    ).toMatchObject({ thinkingLevel: "minimal" });
    expect(
      resolveImageModelOptions(
        {
          model: "gemini-3.1-flash-image-preview",
          thinkingLevel: "high",
        },
        "gemini",
      ),
    ).toMatchObject({ thinkingLevel: "high" });
    expect(() =>
      resolveImageModelOptions(
        {
          model: "gemini-3.1-flash-image",
          thinkingLevel: "medium",
        },
        "gemini",
      ),
    ).toThrow("思考等级");
  });
  it.each(["nano-banana-pro", "gemini-3-pro-image-preview"])(
    "uses the native Pro Gemini resolution tiers for %s",
    (model) => {
      expect(
        resolveImageCapabilitiesForProtocol(model, "gemini"),
      ).toMatchObject({
        resolutions: ["1k", "2k", "4k", "auto"],
      });
      expect(resolveGeminiWireSpec(model).supportsImageSize).toBe(true);
      expect(resolveImageModelOptions({ model }, "gemini").resolution).toBe(
        "2k",
      );
      expect(
        resolveImageModelOptions({ model, resolution: "auto" }, "gemini")
          .resolution,
      ).toBe("auto");
    },
  );
  it("resolves advanced Gemini model options only for Nano Banana 3", () => {
    const model = "nano-banana-3";
    expect(resolveImageCapabilitiesForProtocol(model, "gemini")).toMatchObject({
      backgrounds: expect.arrayContaining(["transparent"]),
      svg: { modes: ["text-to-image", "image-to-image"] },
      nativeUpscale: true,
    });
    for (const options of [
      { background: "auto" },
      { background: "opaque", outputFormat: "svg" },
      { background: "transparent", outputFormat: "png" },
      { task: "upscale" },
    ] as const) {
      expect(
        resolveImageModelOptions({ model, ...options }, "gemini"),
      ).toMatchObject(options);
      expect(() =>
        resolveImageModelOptions(
          {
            model: "gemini-nano-banana-2.1",
            ...options,
          },
          "gemini",
        ),
      ).toThrow();
    }
    expect(() =>
      resolveImageModelOptions(
        {
          model,
          outputFormat: "svg",
          background: "transparent",
        },
        "gemini",
      ),
    ).toThrow();
    expect(() =>
      resolveImageModelOptions({ model, outputFormat: "webp" }, "gemini"),
    ).toThrow();
    for (const background of ["auto", "opaque", "transparent"] as const)
      expect(() =>
        resolveImageModelOptions(
          { model, task: "upscale", background },
          "gemini",
        ),
      ).toThrow("upscale does not support a background");
  });

  it("uses Nano Banana 2.1 Gemini capabilities and defaults", () => {
    const model = "gemini-nano-banana-2.1";
    expect(resolveImageCapabilitiesForProtocol(model, "gemini")).toMatchObject({
      resolutions: ["1k", "2k", "4k", "auto"],
      defaultResolution: "1k",
      maxInputImages: 14,
      thinkingLevels: ["minimal", "medium", "high"],
      defaultThinkingLevel: "medium",
    });
    expect(resolveImageModelOptions({ model }, "gemini")).toMatchObject({
      resolution: "1k",
      thinkingLevel: "medium",
    });
    expect(
      resolveImageModelOptions(
        {
          model,
          aspectRatio: "1:8",
          resolution: "1k",
        },
        "gemini",
      ),
    ).toMatchObject({ aspectRatio: "1:8", resolution: "1k" });
    expect(
      calculateImageModelSize(
        { model, aspectRatio: "1:8", resolution: "1k" },
        "gemini",
      ),
    ).toEqual({ width: 384, height: 3072 });
    expect(
      resolveImageModelOptions(
        {
          model,
          aspectRatio: "1:8",
          resolution: "2k",
          thinkingLevel: "high",
        },
        "gemini",
      ),
    ).toMatchObject({ aspectRatio: "1:8", thinkingLevel: "high" });
    expect(
      resolveImageModelOptions({ model, resolution: "auto" }, "gemini")
        .resolution,
    ).toBe("auto");
  });

  it.each([
    [{ quality: "high" }, "quality"],
    [{ outputFormat: "gif" }, "output format"],
    [
      { outputFormat: "svg", background: "transparent" },
      "Transparent backgrounds",
    ],
    [{ task: "upscale", outputFormat: "svg" }, "raster"],
  ] as const)("rejects invalid Gemini Nano 3 controls %j", (input, error) => {
    expect(() =>
      resolveImageModelOptions({ model: "nano-banana-3", ...input }, "gemini"),
    ).toThrow(error);
  });

  it.each([
    [{ model: "nano-banana-3", resolution: "0.5k" }, "only support resolution"],
    [{ model: "nano-banana-3", aspectRatio: "16.0:9" }, "integer W:H"],
    [{ model: "seedream-v5.5", resolution: "8k" }, "1.5K"],
    [{ model: "gpt-image-1.5", resolution: "8k" }, "标准尺寸"],
  ])("rejects invalid OpenAI framing %j", (input, error) => {
    expect(() => calculateImageModelSize(input, "openai")).toThrow(error);
  });

  it("validates explicit Seedream pixel geometry alongside automatic sizing", () => {
    const model = "seedream-v5.5";
    expect(
      calculateImageModelSize({ model, size: "1280x1024" }, "openai"),
    ).toEqual({ width: 1280, height: 1024, size: "1280x1024" });
    expect(
      calculateImageModelSize({ model, size: "auto" }, "openai").size,
    ).toBe("auto");
    expect(
      calculateImageModelSize({ model, resolution: "auto" }, "openai").size,
    ).toBe("auto");
    expect(
      calculateImageModelSize(
        { model, resolution: "auto", aspectRatio: "7:5" },
        "openai",
      ).size,
    ).not.toBe("auto");
  });

  it("keeps unknown OpenAI relays on generic sizing and quality", () => {
    const model = "vendor/canvas:custom-image-v1";
    expect(
      resolveImageModelOptions({ model, quality: "low" }, "openai").quality,
    ).toBe("low");
    expect(
      calculateImageModelSize({ model, size: "1360x800" }, "openai").size,
    ).toBe("1360x800");
    expect(
      calculateImageModelSize({ model, resolution: "auto" }, "openai").size,
    ).toBe("auto");
  });

  it("declares Nano 3 SVG and upscale wire controls", () => {
    const model = "nano-banana-3";
    expect(resolveOpenAIWireSpec(model)).toMatchObject({
      svgMode: "task-svg-layering",
      upscaleMode: "task-upscale",
      thinkingLevelField: { casing: "upper" },
    });
    expect(() =>
      resolveImageModelOptions(
        { model, task: "upscale", outputFormat: "svg" },
        "openai",
      ),
    ).toThrow("raster");
  });

  it("reports unsupported Nano 3 aspect ratios with the protocol's model label", () => {
    const input = { model: "nano-banana-3", aspectRatio: "7:5" };
    expect(() => calculateImageModelSize(input, "openai")).toThrow(
      /^此模型不支持比例 7:5，支持：/,
    );
    expect(() => calculateImageModelSize(input, "gemini")).toThrow(
      /^此 Gemini 模型不支持比例 7:5，支持：/,
    );
  });

  it("omits cleared thinking capabilities from Gemini Nano 2.1 aliases", () => {
    const caps = resolveImageCapabilitiesForProtocol(
      "nano_banana_2.1",
      "gemini",
    );
    expect(Object.hasOwn(caps, "thinkingLevels")).toBe(false);
    expect(Object.hasOwn(caps, "defaultThinkingLevel")).toBe(false);
    expect(
      resolveImageCapabilitiesForProtocol("nano-banana-2.1", "gemini")
        .thinkingLevels,
    ).toBeDefined();
  });

  it.each([
    "nano-banana-3",
    "nano-banana-2.1",
    "gemini-nano-banana-2.1",
    "nano_banana_2.1",
    "nano-banana-2.1-preview",
    "nano-banana-pro",
    "gemini-3-pro-image",
    "gemini-3-pro-image-preview",
    "gemini-3.1-flash-image",
    "gemini-3.1-flash-image-preview",
    "gemini-2.5-flash-image",
    "nano-banana",
    "nano-banana-2",
  ])("shares core capabilities and sizing across routes for %s", (model) => {
    const openai = resolveImageCapabilitiesForProtocol(model, "openai");
    const gemini = resolveImageCapabilitiesForProtocol(model, "gemini");
    const core = ({
      requestFields,
      providerAspectRatio,
      defaultResolution,
      ...rest
    }: typeof openai) => rest;
    expect(core(openai)).toEqual(core(gemini));
    expect(openai.qualities).toEqual([]);
    expect(openai.outputFormats).toContain("png");
    expect(openai.defaultResolution).toBe("auto");
    expect(openai.providerAspectRatio).toBe("aspect-ratio-auto");
    expect(resolveImageSizeStrategy(model, "openai")).toEqual(
      resolveImageSizeStrategy(model, "gemini"),
    );
  });

  it("validates Nano route boundaries and flash size mapping", () => {
    const input = {
      model: "gemini-3.1-flash-image",
      aspectRatio: "1:8",
      resolution: "0.5k",
    };
    expect(calculateImageModelSize(input, "openai")).toEqual({
      width: 192,
      height: 1536,
      size: "0.5K",
    });
    expect(calculateImageModelSize(input, "gemini")).toEqual({
      width: 192,
      height: 1536,
    });
    expect(() =>
      resolveImageModelOptions({ ...input, thinkingLevel: "medium" }, "openai"),
    ).toThrow();
    expect(
      resolveOpenAIWireSpec("gemini-2.5-flash-image").imageSizeField,
    ).toBeUndefined();
    expect(() =>
      resolveImageModelOptions(
        { model: "gemini-2.5-flash-image", resolution: "2k" },
        "openai",
      ),
    ).toThrow();
    for (const protocol of ["openai", "gemini"] as const) {
      expect(
        resolveImageCapabilitiesForProtocol("nano_banana_2.1", protocol)
          .thinkingLevels,
      ).toBeUndefined();
      expect(() =>
        resolveImageModelOptions(
          { model: "nano_banana_2.1", thinkingLevel: "high" },
          protocol,
        ),
      ).toThrow();
      expect(
        resolveImageCapabilitiesForProtocol("nano-banana-2.1-preview", protocol)
          .aspectRatios,
      ).toHaveLength(14);
      expect(
        resolveImageCapabilitiesForProtocol("nano-banana-2.1-preview", protocol)
          .thinkingLevels,
      ).toEqual(["minimal", "medium", "high"]);
    }
  });

  it("retains per-protocol size estimates and Gemini relay wire metadata", () => {
    const input = {
      model: "nano-banana-pro",
      aspectRatio: "16:9",
      resolution: "2k",
    };
    expect(calculateImageModelSize(input, "openai")).toEqual({
      width: 2752,
      height: 1536,
      size: "2K",
    });
    expect(calculateImageModelSize(input, "gemini")).toEqual({
      width: 2752,
      height: 1536,
    });
    expect(
      resolveGeminiWireSpec("gemini-3.1-flash-image").imageSizeMap,
    ).toEqual({ "0.5k": "512" });
    expect(
      resolveGeminiWireSpec("gemini-2.5-flash-image").supportsImageSize,
    ).toBe(false);
    expect(
      calculateImageModelSize(
        { model: "relay: GEMINI-2.5-FLASH-IMAGE", aspectRatio: "16:9" },
        "gemini",
      ),
    ).toEqual({ width: 1344, height: 768 });
  });

  it.each(["sunburst", "flare", "lowprice"])(
    "isolates the GPT 2.6 relay alias %s",
    (variant) => {
      const model = `zhenzhen-image-g-v2.6-${variant}`;
      expect(normalizeProfile(model)).toBe("gpt-image-2.6-relay-alias");
      const caps = resolveImageCapabilitiesForProtocol(model, "openai");
      expect(caps).toMatchObject({
        outputFormats: ["png", "jpg", "webp", "gif", "svg"],
        qualities: ["auto", "low", "medium", "high", "xhigh", "max"],
        backgrounds: ["auto", "opaque"],
        resolutions: ["1k", "auto"],
        exactSizes: ["1024x1024", "1536x1024", "1024x1536"],
      });
      for (const field of [
        "customSize",
        "supportsEditMask",
        "complexityLevels",
      ])
        expect(caps).not.toHaveProperty(field);
      expect(
        resolveImageCapabilitiesForProtocol("gpt-image-2.6-flare", "openai"),
      ).toMatchObject({
        supportsCustomSize: true,
        supportsEditMask: true,
        backgrounds: expect.arrayContaining(["transparent"]),
      });
      expect(
        IMAGE_MODEL_CATALOG.filter(({ family }) => family === "gpt-image"),
      ).toHaveLength(9);
    },
  );

  it.each([
    ["seedream-v5.5", "seedream-5.5", undefined],
    ["seedream-v5-pro", "seedream-5.5", undefined],
    ["seedream-5.5", "seedream-5.5", undefined],
    ["seedream-5-5-261028", "seedream-5.5", undefined],
    ["seedream-5-lite", undefined, undefined],
    ["seedream-4.5", undefined, undefined],
    ["seedream-v5.5-turbo", undefined, undefined],
    ["foo-seedream-5.5", undefined, undefined],
    ["relay/images: SEEDREAM-5.5", "seedream-5.5", undefined],
    ["doubao-seedream-5-5", "seedream-5.5", "parameter"],
    ["dola-seedream-5-5-261028", "seedream-5.5", "parameter"],
    [
      "relay/images:seedream-v5.5/layer-decomposition",
      "seedream-layer-decomposition",
      "dedicated-model",
    ],
    ["seedream-5-0", undefined, undefined],
    ["zhenzhen-image-nb-3", undefined, undefined],
  ])(
    "normalizes and distinguishes %s from other profiles",
    (model, id, layerDecomposition) => {
      expect(normalizeProfile(model)).toBe(id);
      const caps = resolveImageCapabilitiesForProtocol(model, "openai");
      expect(caps.layerDecomposition).toBe(layerDecomposition);
      if (id?.startsWith("seedream")) {
        expect(caps.qualities).toEqual([]);
        expect(resolveOpenAIWireSpec(model)).toMatchObject({
          inputTransport: "generations-json",
          inputImageEncoding: "data-uri-array",
          providerAspectRatio: "size-auto-with-resolution",
        });
      }
    },
  );

  it("declares the complete Seedream 5.5 public capabilities", () => {
    expect(
      resolveImageCapabilitiesForProtocol("seedream-v5.5", "openai"),
    ).toEqual({
      outputFormats: ["png", "jpg"],
      qualities: [],
      resolutions: ["1k", "1.5k", "2k", "auto"],
      defaultResolution: "2k",
      requestFields: ["size", "output_format", "background"],
      inputModes: ["text-to-image", "image-to-image"],
      maxInputImages: 10,
      maxOutputs: 1,
      backgrounds: ["auto", "opaque", "transparent"],
      supportsCustomSize: true,
      customSize: SEEDREAM_5_5_CUSTOM_SIZE_BOUNDS,
      providerAspectRatio: "size-auto-with-resolution",
    });
  });

  it("keeps the normalized path and the leaf independently", () => {
    const raw = "relay/images: SEEDREAM-v5.5/layer-decomposition ";
    expect(normalizeCatalogModelName(raw)).toEqual({
      raw,
      afterColon: "seedream-v5.5/layer-decomposition",
      leaf: "layer-decomposition",
    });
  });

  it("accepts a standalone declaration without registering a model or changing the engine", () => {
    const model = "flux-3.1-pro";
    const profile: ImageModelProfile = {
      id: "flux-3.1",
      family: "flux",
      defaultProtocol: "openai",
      match: ({ leaf }) => leaf === model,
      capabilities: {
        outputFormats: ["png", "jpg", "webp"],
        qualities: [],
        resolutions: ["2k", "auto"],
        defaultResolution: "2k",
        aspectRatios: ["1:1", "16:9"],
        requestFields: ["aspect_ratio", "image_size"],
        inputModes: ["text-to-image", "image-to-image"],
        maxInputImages: 4,
        maxOutputs: 1,
      },
      sizeStrategy: { kind: "standard-grid" },
      openaiWire: {
        framing: "aspect-ratio",
        providerAspectRatio: "aspect-ratio-auto",
        inputTransport: "edits-multipart",
        inputImageEncoding: "multipart-raster",
        imageSizeField: {
          name: "image_size",
          casing: "upper",
          omitOnAuto: true,
        },
      },
    };
    const context = { profile };
    const input = { model, aspectRatio: "16:9" };
    expect(resolveImageModelProfile(model)).toBeUndefined();
    expect(
      resolveImageCapabilitiesForProtocol(model, "openai", context),
    ).toEqual({
      ...profile.capabilities,
      providerAspectRatio: "aspect-ratio-auto",
    });
    expect(resolveImageModelOptions(input, "openai", context)).toMatchObject({
      aspectRatio: "16:9",
      resolution: "2k",
    });
    expect(calculateImageModelSize(input, "openai", context)).toEqual({
      width: 2048,
      height: 1152,
      size: "2K",
    });
    expect(() =>
      resolveImageModelOptions(
        { ...input, quality: "high" },
        "openai",
        context,
      ),
    ).toThrow("quality");
  });

  it("keeps catalog imports independent of provider facades and the shared barrel", async () => {
    const root = new URL(
      "../../../../packages/shared/src/models/image-catalog/",
      import.meta.url,
    );
    const files = [
      ...(await readdir(root)).filter(
        (file) => file.endsWith(".ts") && !file.endsWith(".test.ts"),
      ),
      ...(await readdir(new URL("families/", root))).map(
        (file) => `families/${file}`,
      ),
    ];
    for (const file of files) {
      const source = await readFile(new URL(file, root), "utf8");
      expect(source, file).not.toMatch(
        /["'](?:\.\.\/)+(?:providers\/|index\.js)/,
      );
      expect(source, file).not.toMatch(/["']@(?:zora|loomic)\/shared["']/);
    }
  });
});

it.each([
  ["openai-image", "openai"],
  ["responses", "openai"],
  ["chat-completions", "openai"],
  ["gemini", "gemini"],
  ["openai-video", undefined],
  [undefined, undefined],
])("uses the catalog matching configured protocol %s", (protocol, catalog) => {
  expect(imageCatalogProtocol(protocol)).toBe(catalog);
});
