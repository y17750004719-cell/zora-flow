import { getZhenzhenImageCapabilities } from "@zora/addon-zhenzhen/image-options";
import { ZhenzhenImageProvider } from "@zora/addon-zhenzhen/server/image-adapter";
import { resolveImageCapabilitiesForProtocol } from "@zora/shared";
import { describe, expect, it } from "vitest";
import { buildRegionEditGenerateParams } from "../../../../apps/server/src/features/jobs/region-edit-request.js";
import { OpenAIImageProvider } from "../../../../apps/server/src/generation/providers/openai-image.js";

const region = (width: number, height: number) => ({
  width,
  height,
  original: "data:image/png;base64,b3JpZ2luYWw=",
  marked: "data:image/png;base64,bWFya2Vk",
  selection: new Uint8Array(width * height),
});

const capabilities = {
  outputFormats: ["png"] as const,
  qualities: [],
  resolutions: ["1k", "2k", "4k", "auto"],
  inputModes: ["text-to-image", "image-to-image"] as const,
  maxInputImages: 16,
  maxOutputs: 1,
};

describe("buildRegionEditGenerateParams", () => {
  it.each([
    [undefined, "800x400", "1k", "4096x2048"],
    ["2k", "2048x1024", "2k", "2048x1024"],
    ["4k", "3840x1920", "4k", "4096x2048"],
  ] as const)(
    "maps %s expand resolution across sizing capabilities",
    async (requested, custom, discrete, fixed) => {
      const params = { model: "outpaint", prompt: "expand" };
      const input = region(800, 400);
      const sized = await buildRegionEditGenerateParams(
        params,
        input,
        {
          ...capabilities,
          resolutions: ["auto"],
          customSize: { maxEdge: 3840, maxArea: 8_294_400 },
        },
        requested,
      );
      expect(sized.size).toBe(custom);
      const ratio = await buildRegionEditGenerateParams(
        params,
        input,
        capabilities,
        requested,
      );
      expect(ratio.resolution).toBe(discrete);
      const exact = await buildRegionEditGenerateParams(
        params,
        input,
        {
          ...capabilities,
          exactSizes: ["4096x2048", "2048x1024", "2048x2048"],
        },
        requested,
      );
      expect(exact.size).toBe(fixed);
    },
  );

  it("builds a mask request with fitted custom pixels", async () => {
    const params = await buildRegionEditGenerateParams(
      {
        model: "mask",
        prompt: "edit",
        editMask: Buffer.from("old"),
        resolution: "2k",
      },
      region(800, 600),
      {
        ...capabilities,
        supportsEditMask: true,
        customSize: { maxEdge: 3840, maxArea: 8_294_400, align: 16 },
      },
    );
    expect(params.inputImages).toEqual([region(1, 1).original]);
    expect(params.editMask?.subarray(0, 8)).toEqual(
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    );
    expect(params.size).toMatch(/^\d+x\d+$/);
    expect(params).not.toHaveProperty("resolution");
  });

  it("uses auto resolution when a custom-size mask cannot fit an extreme ratio", async () => {
    const params = await buildRegionEditGenerateParams(
      { model: "mask", prompt: "edit", resolution: "2k" },
      region(4096, 8),
      {
        ...capabilities,
        supportsEditMask: true,
        customSize: {
          maxEdge: 3840,
          maxArea: 8_294_400,
          minRatio: 1 / 3,
          maxRatio: 3,
          align: 16,
        },
      },
    );
    expect(params.size).toBeUndefined();
    expect(params.resolution).toBe("auto");
  });

  it.each([
    { size: "1024x1024" },
    { aspectRatio: "1:1" },
    { aspectRatioMode: "provider" as const },
  ])("keeps resolution when mask framing is explicit: %j", async (framing) => {
    const params = await buildRegionEditGenerateParams(
      { model: "mask", prompt: "edit", resolution: "2k", ...framing },
      region(2, 2),
      { ...capabilities, supportsEditMask: true },
    );
    expect(params).toMatchObject({ ...framing, resolution: "2k" });
  });

  it("drops old size and aspect ratio mode for an explicit mask resolution", async () => {
    const params = await buildRegionEditGenerateParams(
      {
        model: "mask",
        prompt: "expand",
        size: "1024x1024",
        aspectRatioMode: "provider",
        outputFormat: "png",
      },
      region(80, 40),
      { ...capabilities, supportsEditMask: true },
      "4k",
    );
    expect(params).toMatchObject({ resolution: "4k", outputFormat: "png" });
    expect(params).not.toHaveProperty("size");
    expect(params).not.toHaveProperty("aspectRatioMode");
  });

  it("selects legal fixed sizes and strips reference-image conflicts", async () => {
    const params = await buildRegionEditGenerateParams(
      {
        model: "fixed",
        prompt: "edit",
        size: "1024x1024",
        aspectRatioMode: "provider",
        outputFormat: "gif",
        editMask: Buffer.from("old"),
      },
      region(1600, 900),
      {
        ...capabilities,
        exactSizes: ["1024x1024", "1536x1024", "1024x1536"],
      },
    );
    expect(params.inputImages).toEqual([
      region(1, 1).original,
      region(1, 1).marked,
    ]);
    expect(params.size).toBe("1536x1024");
    expect(params.aspectRatioMode).toBeUndefined();
    expect(params.outputFormat).toBeUndefined();
    expect(params.editMask).toBeUndefined();
  });

  it("uses aspect ratios without inventing unsupported resolutions", async () => {
    const params = await buildRegionEditGenerateParams(
      { model: "multi", prompt: "edit" },
      region(1600, 900),
      { ...capabilities, aspectRatios: ["1:1", "3:2"], resolutions: [] },
    );
    expect(params.aspectRatio).toBe("3:2");
    expect(params.resolution).toBeUndefined();
  });

  it("strips stale resolution for exact-size models", async () => {
    const model = "gpt-image-1";
    const provider = new OpenAIImageProvider("fixture");
    const params = await buildRegionEditGenerateParams(
      { model, prompt: "edit", resolution: "2k" },
      region(1600, 900),
      resolveImageCapabilitiesForProtocol(model, "openai"),
    );
    expect(params).not.toHaveProperty("resolution");
    expect(params.size).toBe("1536x1024");
    expect(() => provider.validateParams(params)).not.toThrow();
  });

  it("fits Seedream region edits to its pixel bounds", async () => {
    const model = "seedream-v5.5";
    const provider = new OpenAIImageProvider("fixture", undefined, {
      models: [
        {
          id: model,
          protocol: "openai-image",
          displayName: model,
          description: "",
        },
      ],
    });
    const seedream = resolveImageCapabilitiesForProtocol(model, "openai");
    const params = await buildRegionEditGenerateParams(
      { model, prompt: "edit", resolution: "2k" },
      region(800, 600),
      seedream,
    );
    const [width = 0, height = 0] = (params.size ?? "0x0")
      .split("x")
      .map(Number);
    expect(width * height).toBeGreaterThanOrEqual(921_600);
    expect(() => provider.validateParams(params)).not.toThrow();

    const extreme = await buildRegionEditGenerateParams(
      { model, prompt: "edit", resolution: "2k" },
      region(4096, 8),
      seedream,
    );
    expect(extreme.size).toBeUndefined();
    expect(extreme.resolution).toBe("auto");
  });

  it.each(["zhenzhen-image-g-v2.6-lowprice", "zhenzhen-image-g-v2.5-flare"])(
    "validates two reference images for ZHENZHEN %s",
    async (model) => {
      const provider = new ZhenzhenImageProvider("fixture", {
        name: "ZHENZHEN/z-image",
        models: [],
      });
      const params = await buildRegionEditGenerateParams(
        { model, prompt: "edit", resolution: "2k" },
        region(1600, 900),
        getZhenzhenImageCapabilities(model).imageCapabilities,
      );
      expect(params.inputImages).toHaveLength(2);
      expect(() => provider.validateParams(params)).not.toThrow();
    },
  );

  it("rejects models without objective region-edit support", async () => {
    await expect(
      buildRegionEditGenerateParams(
        { model: "text-only", prompt: "edit" },
        region(2, 2),
        { ...capabilities, inputModes: ["text-to-image"], maxInputImages: 1 },
      ),
    ).rejects.toMatchObject({ code: "invalid_input" });
  });
});
