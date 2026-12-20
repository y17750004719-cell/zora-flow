import { calculateImageSize } from "@zora/shared";
import { describe, expect, it } from "vitest";
import {
  imageOptionsSchema,
  imageOutputOptionsSchema,
} from "../../../apps/server/src/generation/image-options.js";

it.each([undefined, "png", "webp", "svg", "jpg", "gif"] as const)(
  "validates transparent background with format %s",
  (outputFormat) => {
    const result = imageOutputOptionsSchema.safeParse({
      background: "transparent",
      outputFormat,
    });
    expect(result.success).toBe(
      outputFormat === undefined ||
        outputFormat === "png" ||
        outputFormat === "webp",
    );
    if (!result.success)
      expect(result.error.issues[0]?.path).toEqual(["background"]);
  },
);

describe("independent image size and quality", () => {
  it.each([undefined, "png", "jpg", "webp", "gif"] as const)(
    "resolves %s defaults without leaking the format into size options",
    (outputFormat) => {
      expect(imageOptionsSchema.parse({ outputFormat })).toEqual({
        resolution: outputFormat === "gif" ? "auto" : "2k",
      });
      expect(
        imageOptionsSchema.parse({
          outputFormat,
          resolution: "1k",
          quality: "medium",
        }),
      ).toEqual({
        quality: "medium",
        resolution: "1k",
      });
    },
  );
  it.each([
    "",
    "0",
    "-1",
    "NaN",
    "Infinity",
    "1:0",
    "0:1",
    "1:2:3",
    "16x9",
    "1e309",
  ])("rejects invalid custom ratio %s", (customRatio) => {
    expect(
      imageOptionsSchema.safeParse({ aspectRatio: customRatio }).success,
    ).toBe(false);
  });
  it("accepts 8K with the Nano Banana 3 thinking levels", () => {
    expect(
      imageOptionsSchema.parse({
        aspectRatio: "1:8",
        resolution: "8k",
        thinkingLevel: "medium",
      }),
    ).toMatchObject({
      resolution: "8k",
      thinkingLevel: "medium",
    });
  });
  it("rejects excessively narrow custom ratios", () => {
    expect(() => calculateImageSize("custom", "1k", "100:1")).toThrow("64px");
  });
  it("rejects unsupported quality values", () => {
    for (const quality of ["standard", "hd", "ultra"])
      expect(imageOptionsSchema.safeParse({ quality }).success).toBe(false);
  });
  it("validates custom input even when resolution is auto", () => {
    expect(calculateImageSize("wide", "auto")).toEqual({
      width: 1024,
      height: 1024,
    });
    expect(
      imageOptionsSchema.safeParse({
        resolution: "auto",
        aspectRatio: "oops",
      }).success,
    ).toBe(false);
  });
});

describe("OpenAI image output options and legacy requests", () => {
  it.each([
    { outputFormat: "png", background: "transparent" },
    { background: "transparent" },
    { outputFormat: "webp", background: "transparent", outputCompression: 0 },
    { outputFormat: "jpg", outputCompression: 100 },
    {
      outputFormat: "gif",
      frameCount: 9,
      frameDurationMs: 200,
      complexity: "medium",
    },
  ])("accepts compatible output options %j", (options) => {
    expect(imageOutputOptionsSchema.safeParse(options).success).toBe(true);
  });
  it.each([
    { outputFormat: "jpg", background: "transparent" },
    { outputFormat: "gif", background: "transparent" },
    { outputFormat: "png", outputCompression: 50 },
    { outputCompression: 50 },
    { outputFormat: "webp", outputCompression: 101 },
    { complexity: "auto" },
  ])("rejects incompatible output options %j", (options) => {
    expect(imageOutputOptionsSchema.safeParse(options).success).toBe(false);
  });
});
