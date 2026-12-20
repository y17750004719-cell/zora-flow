import {
  pickNearestAspectRatio,
  pickRegionResolution,
} from "@zora/addon-sdk/image-size";
import { describe, expect, it } from "vitest";
import {
  type ImageRatio,
  RES_LONG_SIDE,
  RES_PIXEL_LIMIT,
  calculateImageSize,
  nearestImageAspectRatio,
  parseImageRatio,
  resolveImageOptions,
} from "../../packages/shared/src/image-generation.js";

describe("image size contract", () => {
  const presets: [ImageRatio, string[]][] = [
    ["square", ["1024x1024", "2048x2048", "4096x4096", "8192x8192"]],
    ["portrait", ["1024x1536", "1360x2048", "2352x3520", "6656x9984"]],
    ["landscape", ["1536x1024", "2048x1360", "3520x2352", "9984x6656"]],
    ["portrait43", ["1008x1344", "1536x2048", "2448x3264", "7008x9344"]],
    ["landscape43", ["1344x1008", "2048x1536", "3264x2448", "9344x7008"]],
    ["story", ["720x1280", "1152x2048", "2160x3840", "6120x10880"]],
    ["wide", ["1280x720", "2048x1152", "3840x2160", "10880x6120"]],
    ["ultrawide", ["1280x544", "2048x880", "3840x1648", "12244x5248"]],
    ["ultratall", ["544x1280", "880x2048", "1648x3840", "5248x12244"]],
  ];
  for (const [ratio, sizes] of presets) {
    it.each(["1k", "2k", "4k", "8k"] as const)(
      `${ratio} %s matches the size contract`,
      (resolution) => {
        const { width, height } = calculateImageSize(ratio, resolution);
        expect(`${width}x${height}`).toBe(
          sizes[["1k", "2k", "4k", "8k"].indexOf(resolution)],
        );
        expect(
          resolveImageOptions({ size: `${width}x${height}` }),
        ).toMatchObject({ ratio, resolution });
      },
    );
  }
  it.each(["1k", "2k", "4k", "8k"] as const)(
    "bounds custom ratios at %s",
    (resolution) => {
      for (const ratio of ["1:1", "16:9", "9:16", "1.78", "20:1", "1:20"]) {
        const { width, height } = calculateImageSize(
          "custom",
          resolution,
          ratio,
        );
        expect(Math.max(width, height)).toBeLessThanOrEqual(
          RES_LONG_SIDE[resolution],
        );
        expect(width * height).toBeLessThanOrEqual(RES_PIXEL_LIMIT[resolution]);
        expect(Math.min(width, height)).toBeGreaterThanOrEqual(64);
        expect((width % 16) + (height % 16)).toBe(0);
        expect(
          Math.abs(width / height / parseImageRatio(ratio) - 1),
        ).toBeLessThan(0.12);
      }
    },
  );
  it.each([
    ["1:1", 8192, 8192],
    ["1:4", 4096, 16384],
    ["4:1", 16384, 4096],
    ["1:8", 2816, 22528],
    ["8:1", 22528, 2816],
  ])("calculates aligned 8K dimensions at %s", (ratio, width, height) => {
    expect(calculateImageSize("custom", "8k", ratio)).toEqual({
      width,
      height,
    });
  });

  it("keeps size independent of quality and provides defaults", () => {
    expect(resolveImageOptions({})).toMatchObject({
      ratio: "square",
      resolution: "2k",
      quality: "high",
    });
    for (const quality of [
      "auto",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ] as const) {
      const options = resolveImageOptions({
        aspectRatio: "16:9",
        resolution: "1k",
        quality,
      });
      expect(options.quality).toBe(quality);
      expect(calculateImageSize(options.ratio, options.resolution)).toEqual({
        width: 1280,
        height: 720,
      });
    }
  });

  it("defaults GIF size to auto and keeps explicit sizes and quality", () => {
    expect(resolveImageOptions({ outputFormat: "gif" })).toMatchObject({
      resolution: "auto",
      quality: "high",
    });
    expect(
      resolveImageOptions({
        outputFormat: "gif",
        resolution: "1k",
        quality: "low",
      }),
    ).toMatchObject({
      resolution: "1k",
      quality: "low",
    });
  });

  it.each(["", "0", "-1", "1:0", "1:2:3", "Infinity", "9".repeat(400)])(
    "rejects invalid ratio %s",
    (value) => {
      expect(() => parseImageRatio(value)).toThrow();
    },
  );
  it("rejects a missing or too narrow custom ratio", () => {
    expect(() => calculateImageSize("custom", "2k")).toThrow();
    expect(() => calculateImageSize("custom", "1k", "100:1")).toThrow("64px");
  });
  it("resolves custom and automatic sizes", () => {
    expect(resolveImageOptions({ aspectRatio: "1.78" }).aspectRatio).toBe(
      "1.78",
    );
    expect(calculateImageSize("square", "auto")).toEqual({
      width: 1024,
      height: 1024,
    });
    expect(calculateImageSize("custom", "auto", "16:9")).toEqual({
      width: 1024,
      height: 1024,
    });
    expect(() => calculateImageSize("custom", "auto")).toThrow();
  });
  it("chooses the nearest supported ratio", () => {
    expect(nearestImageAspectRatio("16:9", ["1:1", "3:2", "2:3"])).toBe("3:2");
    expect(nearestImageAspectRatio("9:16", ["1:1", "3:2", "2:3"])).toBe("2:3");
    expect(nearestImageAspectRatio("1:1", [])).toBe("1:1");
  });
  it("does not invent a resolution when the model declares none", () => {
    expect(pickRegionResolution(1024, 1024, [])).toBeUndefined();
    expect(pickRegionResolution(1024, 1024, ["auto"])).toBe("auto");
    expect(pickRegionResolution(1024, 1024, ["2k"])).toBe("2k");
  });
});

describe("region image sizing", () => {
  const ratios = ["1:1", "16:9", "9:16", "4:5", "4:1"];

  it.each([
    [1024, 1024, "1:1"],
    [1600, 910, "16:9"],
    [910, 1600, "9:16"],
    [790, 1000, "4:5"],
    [3900, 1000, "4:1"],
  ])("selects %sx%s as %s", (width, height, expected) => {
    expect(pickNearestAspectRatio(width, height, ratios)).toBe(expected);
  });

  it("defaults to square when no ratios are advertised", () => {
    expect(pickNearestAspectRatio(1600, 900, [])).toBe("1:1");
  });

  it.each([
    {
      levels: ["0.5k", "1k", "2k", "4k", "auto"],
      expected: ["1k", "2k", "2k", "4k"],
    },
    { levels: ["1k", "2k", "4k", "auto"], expected: ["1k", "2k", "2k", "4k"] },
    { levels: ["1k", "auto"], expected: ["1k", "1k", "1k", "1k"] },
    { levels: ["auto"], expected: ["auto", "auto", "auto", "auto"] },
    { levels: ["0.5k", "auto"], expected: ["0.5k", "0.5k", "0.5k", "0.5k"] },
  ])("chooses a supported resolution from $levels", ({ levels, expected }) => {
    expect(
      [1536, 1537, 2048, 2049].map((edge) =>
        pickRegionResolution(512, edge, levels),
      ),
    ).toEqual(expected);
  });
});
