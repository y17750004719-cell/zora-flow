import {
  calculateImageSizeForModel,
  getImageParameterChoices,
  normalizeImageOutputOptionsForModel,
  resolveImageOptionsForModel,
} from "@/providers/image-options";
import { getZhenzhenImageCapabilities } from "@zora/addon-zhenzhen/image-options";
import {
  isSupportedImageRequestSize,
  resolveImageCapabilitiesForProtocol,
} from "@zora/shared";
import { describe, expect, it } from "vitest";

describe("provider-owned image settings", () => {
  const model = {
    id: "ZHENZHEN/z-image:zhenzhen-image-g-v2.6-sunburst",
    model: "zhenzhen-image-g-v2.6-sunburst",
    provider: "ZHENZHEN/z-image",
    displayName: "Sunburst",
    description: "ZHENZHEN Sunburst",
    protocol: "openai-image",

    imageCapabilities: getZhenzhenImageCapabilities(
      "zhenzhen-image-g-v2.6-sunburst",
    ).imageCapabilities,
  };

  it("keeps low-price 2.6 exact sizes within the provider bounds", () => {
    const native = "zhenzhen-image-g-v2.6-lowprice";
    const imageCapabilities =
      getZhenzhenImageCapabilities(native).imageCapabilities;
    const lowprice = {
      ...model,
      id: `ZHENZHEN/z-image:${native}`,
      model: native,
      imageCapabilities,
    };
    expect(imageCapabilities.supportsExactSize).toBe(true);
    expect(imageCapabilities.supportsCustomSize).toBeUndefined();
    for (const size of ["1000x1000", "5000x5000", "3840x3840"]) {
      expect(isSupportedImageRequestSize(imageCapabilities, size, "png")).toBe(
        false,
      );
      expect(
        normalizeImageOutputOptionsForModel(lowprice, { size }),
      ).not.toHaveProperty("size");
    }
    expect(
      isSupportedImageRequestSize(imageCapabilities, "1536x1024", "png"),
    ).toBe(true);
    expect(
      normalizeImageOutputOptionsForModel(lowprice, { size: "1536x1024" }),
    ).toMatchObject({ size: "1536x1024" });
  });

  it.each(["3", "3-lowprice"])(
    "offers Nano Banana %s sizes and ratios",
    (variant) => {
      const id = `ZHENZHEN/z-image:zhenzhen-image-nb-${variant}`;
      const choices = getImageParameterChoices(id, undefined, "image-to-image");
      expect(choices.resolutions).toEqual(["1k", "2k", "4k", "8k"]);
      expect(choices.formats).toEqual([]);
      expect(choices.qualities).toEqual([]);
      const ratios = Object.values(choices.ratios);
      expect(ratios).toHaveLength(14);
      expect(ratios).toEqual(
        expect.arrayContaining(["1:4", "1:8", "4:1", "8:1"]),
      );
      expect(resolveImageOptionsForModel({ model: id })).toMatchObject({
        resolution: "1k",
        aspectRatio: "1:1",
      });
      expect(
        calculateImageSizeForModel({
          model: id,
          resolution: "8k",
          aspectRatio: "8:1",
        }),
      ).toEqual({ width: 22528, height: 2816 });
    },
  );

  it("clears incompatible static settings for GIF while preserving ZHENZHEN quality and long frame timing", () => {
    expect(
      normalizeImageOutputOptionsForModel(model, {
        outputFormat: "gif",
        quality: "max",
        complexity: "low",
        outputCompression: 50,
        frameDurationMs: 3000,
      }),
    ).toEqual({
      outputFormat: "gif",
      quality: "max",
      frameDurationMs: 3000,
    });
  });

  it("uses vendor defaults, choices and dimensions without broadening custom providers", () => {
    const nano = "ZHENZHEN/z-image:zhenzhen-image-nb-2";
    expect(getImageParameterChoices(nano).resolutions).toContain("0.5k");
    expect(getImageParameterChoices(nano).resolutions).not.toContain("8k");
    expect(getImageParameterChoices("custom:image").resolutions).not.toContain(
      "0.5k",
    );
    expect(
      resolveImageOptionsForModel({
        model: model.id,
        quality: "max",
        aspectRatio: "5:4",
      }),
    ).toMatchObject({ quality: "max", aspectRatio: "5:4" });
    expect(
      calculateImageSizeForModel({
        model: model.id,
        size: "1600x1200",
      }),
    ).toEqual({ width: 1600, height: 1200 });
    expect(getImageParameterChoices("custom:image").qualities).not.toContain(
      "max",
    );
    expect(
      normalizeImageOutputOptionsForModel(
        {
          ...model,
          model: "zhenzhen-image-nb-2",
          imageCapabilities: getZhenzhenImageCapabilities("zhenzhen-image-nb-2")
            .imageCapabilities,
        },
        { aspectRatio: "8:1", quality: "max" },
      ),
    ).toEqual({
      aspectRatio: "8:1",
    });
  });
  it("keeps canonical options scoped to model capabilities", () => {
    const options = {
      outputFormat: "png" as const,
      quality: "max",
      complexity: "medium" as const,
    };
    expect(
      normalizeImageOutputOptionsForModel(
        {
          ...model,
          id: "custom:gpt-image-2.6-flare",
          model: "gpt-image-2.6-flare",
          protocol: "openai-image",
          imageCapabilities: resolveImageCapabilitiesForProtocol(
            "gpt-image-2.6-flare",
            "openai",
          ),
        },
        options,
      ),
    ).toEqual({ outputFormat: "png", quality: "max", complexity: "medium" });
    expect(
      normalizeImageOutputOptionsForModel(
        {
          ...model,
          model: "zhenzhen-image-nb-2.1",

          imageCapabilities: getZhenzhenImageCapabilities(
            "zhenzhen-image-nb-2.1",
          ).imageCapabilities,
        },
        options,
      ),
    ).toEqual({});
  });
  it("keeps canonical exact sizes and quality", () => {
    expect(
      normalizeImageOutputOptionsForModel(model, {
        outputFormat: "png",
        quality: "max",
        size: "1600x1200",
      }),
    ).toEqual({
      outputFormat: "png",
      quality: "max",
      size: "1600x1200",
    });
  });
});
