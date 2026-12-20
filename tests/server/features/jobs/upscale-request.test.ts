import type { ImageModelCapabilities } from "@zora/shared";
import sharp from "sharp";
import { expect, it } from "vitest";
import {
  prepareUpscaleAsset,
  validateUpscaleAsset,
} from "../../../../apps/server/src/features/jobs/image-erase.js";
import { buildUpscaleGenerateParams } from "../../../../apps/server/src/features/jobs/upscale-request.js";

const capability: ImageModelCapabilities = {
  inputModes: ["image-to-image"],
  maxInputImages: 1,
  resolutions: [],
  outputFormats: ["png"],
  qualities: [],
  maxOutputs: 1,
  aspectRatios: ["1:1", "4:3", "3:4"],
};
const input = {
  width: 600,
  height: 800,
  dataUrl: "data:image/png;base64,AA==",
};
const params = {
  model: "test",
  prompt: "old",
  outputFormat: "png" as const,
  size: "1x1",
};

it.each([
  { resolutions: ["1k", "4K", "2k"], resolution: "4K" },
  { resolutions: ["1k", "1.5k", "2k"], resolution: "2k" },
  { resolutions: ["1k", "1.5k"], resolution: "1.5k" },
  { resolutions: ["auto", "1k"], resolution: "1k" },
  { resolutions: ["0.5k", "auto"], resolution: "0.5k" },
  { resolutions: ["auto"], resolution: "auto" },
  { resolutions: ["native"], resolution: "native" },
  { resolutions: [], resolution: undefined },
])(
  "selects the best supported tier from $resolutions",
  ({ resolutions, resolution }) => {
    const result = buildUpscaleGenerateParams(params, input, {
      ...capability,
      resolutions,
    });
    expect(result).toMatchObject({
      inputImages: [input.dataUrl],
      aspectRatio: "3:4",
    });
    expect(result.resolution).toBe(resolution);
    expect(result.prompt).toContain("Preserve its exact composition");
    expect(result).not.toHaveProperty("outputFormat");
    expect(result).not.toHaveProperty("size");
    expect(result).not.toHaveProperty("inputFidelity");
    expect(result).not.toHaveProperty("task");
  },
);

it("adds the internal upscale task only with native support and keeps the 4K cap", () => {
  const caps = { ...capability, resolutions: ["8k", "4k", "2k"] };
  const request = { ...params, resolution: "8k" };
  expect(
    buildUpscaleGenerateParams(request, input, {
      ...caps,
      nativeUpscale: true,
    }),
  ).toMatchObject({ task: "upscale", resolution: "4k" });
  const generic = buildUpscaleGenerateParams(
    { ...request, task: "upscale" },
    input,
    caps,
  );
  expect(generic.resolution).toBe("4k");
  expect(generic).not.toHaveProperty("task");
});

it("honors requested native tiers and caps custom dimensions to the chosen resolution", () => {
  const native = {
    ...capability,
    resolutions: ["2k", "4k", "8k"],
    nativeUpscale: true,
  };
  for (const resolution of ["2k", "4k", "8k"] as const)
    expect(
      buildUpscaleGenerateParams(params, input, native, resolution),
    ).toMatchObject({ task: "upscale", resolution });
  const custom = {
    ...capability,
    customSize: {
      minEdge: 128,
      maxEdge: 3840,
      minArea: 16384,
      maxArea: 8_294_400,
      minRatio: 0.5,
      maxRatio: 2,
      align: 16,
    },
    resolutions: ["2k", "4k"],
  };
  expect(
    buildUpscaleGenerateParams(
      params,
      { ...input, width: 600, height: 600 },
      custom,
      "2k",
    ).size,
  ).toBe("2048x2048");
  expect(
    buildUpscaleGenerateParams(
      params,
      { ...input, width: 600, height: 338 },
      custom,
      "4k",
    ).size,
  ).toBe("3840x2160");
  expect(() => buildUpscaleGenerateParams(params, input, custom, "8k")).toThrow(
    "该模型不支持 8K 清晰度。",
  );
});

it("chooses the largest exact size among the closest ratios and preserves high fidelity when supported", () => {
  expect(
    buildUpscaleGenerateParams(params, input, {
      ...capability,
      exactSizes: ["auto", "300x400", "1600x1600", "1200x1600"],
      inputFidelities: ["high"],
    }),
  ).toMatchObject({ size: "1200x1600", inputFidelity: "high" });
});

it("fits the long edge to 4K and falls back when custom aspect ratio bounds exclude the original", () => {
  const customSize = {
    minEdge: 128,
    maxEdge: 4096,
    minArea: 16384,
    maxArea: 4096 ** 2,
    minRatio: 0.5,
    maxRatio: 2,
    align: 16,
  };
  const caps = { ...capability, customSize, resolutions: ["auto", "2k"] };
  expect(buildUpscaleGenerateParams(params, input, caps)).toMatchObject({
    size: "3072x4096",
  });
  const wide = { ...input, width: 3000 };
  expect(buildUpscaleGenerateParams(params, wide, caps)).toMatchObject({
    resolution: "auto",
  });
  expect(
    buildUpscaleGenerateParams(params, wide, { ...caps, resolutions: ["2k"] }),
  ).toMatchObject({ aspectRatio: "4:3", resolution: "2k" });
});

it("rejects models without image-to-image support", () => {
  for (const unsupported of [
    { ...capability, inputModes: ["text-to-image"] } as const,
    {
      ...capability,
      inputModes: [],
      layerDecomposition: "dedicated-model",
    } as const,
    undefined,
  ])
    expect(() =>
      buildUpscaleGenerateParams(params, input, unsupported),
    ).toThrow("该模型不支持高清处理。");
});

it("normalizes EXIF orientation and rejects unreadable or oversized assets", async () => {
  const image = await sharp({
    create: { width: 40, height: 30, channels: 3, background: "red" },
  })
    .jpeg()
    .withMetadata({ orientation: 6 })
    .toBuffer();
  await expect(validateUpscaleAsset(image)).resolves.toBeUndefined();
  await expect(prepareUpscaleAsset(image)).resolves.toMatchObject({
    width: 30,
    height: 40,
    dataUrl: expect.stringMatching(/^data:image\/png;base64,/),
  });
  const oversized = await sharp({
    create: { width: 6000, height: 4001, channels: 3, background: "red" },
  })
    .jpeg()
    .toBuffer();
  for (const bytes of [
    oversized,
    image.subarray(0, image.length - 40),
    Buffer.from("broken"),
  ]) {
    await expect(validateUpscaleAsset(bytes)).rejects.toMatchObject({
      statusCode: 400,
    });
    await expect(prepareUpscaleAsset(bytes)).rejects.toMatchObject({
      statusCode: 400,
    });
  }
});
