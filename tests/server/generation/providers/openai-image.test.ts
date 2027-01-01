import { beforeEach, describe, expect, it, vi } from "vitest";
import { openAIImageProviderFixture } from "../../helpers/provider-fixtures.js";

import sharp from "sharp";

import { buildRegionEditGenerateParams } from "../../../../apps/server/src/features/jobs/region-edit-request.js";
import { assertCapabilities } from "../../../../apps/server/src/generation/image-capabilities.js";
import { GoogleImageProvider } from "../../../../apps/server/src/generation/providers/google-image.js";
import {
  OpenAIImageProvider,
  normalizeSeedreamInputImage,
} from "../../../../apps/server/src/generation/providers/openai-image.js";
import type { ImageGenerateParams } from "../../../../apps/server/src/generation/types.js";
import type { GenerationError } from "../../../../apps/server/src/generation/utils.js";
import { structuredLogger } from "../../../../apps/server/src/utils/structured-logger.js";

describe("OpenAIImageProvider", () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    fetchMock.mockReset();
  });

  describe("catalog-backed protocol adapters", () => {
    it.each([
      { id: "nano-banana-3" },
      { id: "vendor-nano", capabilityModel: "nano-banana-3" },
    ])(
      "publishes the same Nano Banana 3 core capabilities for $id",
      (identity) => {
        const model = {
          ...identity,
          displayName: identity.id,
          description: "",
        };
        const openai = new OpenAIImageProvider("fixture", undefined, {
          models: [{ ...model, protocol: "openai-image" }],
        }).models[0]?.imageCapabilities;
        const gemini = new GoogleImageProvider("fixture", {
          name: "fixture/gemini",
          models: [{ ...model, protocol: "gemini" }],
        }).models[0]?.imageCapabilities;
        if (!openai || !gemini) throw new Error("Missing catalog capabilities");
        const {
          defaultResolution: openaiDefault,
          requestFields: openaiFields,
          providerAspectRatio: openaiAspectRatio,
          ...openaiCore
        } = openai;
        const {
          defaultResolution: geminiDefault,
          requestFields: geminiFields,
          providerAspectRatio: geminiAspectRatio,
          ...geminiCore
        } = gemini;
        expect(openaiCore).toStrictEqual(geminiCore);
        expect([openaiDefault, openaiAspectRatio, openaiFields]).toEqual([
          "auto",
          "aspect-ratio-auto",
          [
            "aspect_ratio",
            "image_size",
            "thinking_level",
            "background",
            "task",
            "image[]",
          ],
        ]);
        expect([geminiDefault, geminiAspectRatio, geminiFields]).toEqual([
          "1k",
          "omit",
          [
            "contents",
            "aspectRatio",
            "imageSize",
            "thinkingLevel",
            "background",
            "task",
          ],
        ]);
      },
    );

    it.each(["responses", "chat-completions"])(
      "applies the same capability intersection to %s",
      (protocol) => {
        const models = [
          "nano-banana-3",
          "gpt-image-2.6-flare",
          "doubao-seedream-5-5",
        ].map((id) => ({ id, displayName: id, description: "" }));
        const images = new OpenAIImageProvider("fixture", undefined, {
          models: models.map((model) => ({
            ...model,
            protocol: "openai-image",
          })),
        });
        expect(
          images.models.map(({ imageCapabilities: caps }) => [
            caps?.nativeUpscale,
            caps?.supportsEditMask,
            caps?.layerDecomposition,
          ]),
        ).toEqual([
          [true, undefined, "prompt-multi-image"],
          [undefined, true, undefined],
          [undefined, undefined, "parameter"],
        ]);
        const provider = new OpenAIImageProvider("fixture", undefined, {
          models: models.map((model) => ({ ...model, protocol })),
        });
        for (const { imageCapabilities: caps } of provider.models) {
          expect(caps).toMatchObject({
            inputModes: ["text-to-image"],
            maxInputImages: 0,
          });
          for (const field of [
            "supportsEditMask",
            "nativeUpscale",
            "layerDecomposition",
            "layerDecompositionOptions",
            "providerAspectRatio",
          ])
            expect(caps).not.toHaveProperty(field);
        }
      },
    );

    it.each([
      [
        { task: "upscale", background: "auto" },
        "Native upscale does not support background.",
      ],
      [
        { task: "upscale", outputFormat: "svg" },
        "Native upscale requires raster output.",
      ],
    ] as const)(
      "rejects incompatible upscale options %j on both protocols",
      (input, message) => {
        const model = {
          id: "nano-banana-3",
          displayName: "Nano Banana 3",
          description: "",
        };
        const openai = new OpenAIImageProvider("fixture", undefined, {
          models: [model],
        });
        const gemini = new GoogleImageProvider("fixture", {
          name: "fixture/gemini",
          models: [model],
        });
        for (const provider of [openai, gemini])
          expect(() =>
            provider.validateParams({
              model: model.id,
              prompt: "Upscale",
              inputImages: ["fixture.png"],
              ...input,
            }),
          ).toThrowError(
            expect.objectContaining({ code: "unsupported_option", message }),
          );
      },
    );

    it("preserves unknown gateway defaults and one-reference edit transport", async () => {
      const model = "vendor-image";
      const provider = openAIImageProviderFixture(fetchMock);
      const png = await sharp({
        create: { width: 1, height: 1, channels: 3, background: "red" },
      })
        .png()
        .toBuffer();
      fetchMock.mockImplementation(async () =>
        Response.json({ data: [{ url: "https://cdn.test/output.png" }] }),
      );
      await provider.generate({ model, prompt: "Create" });
      await provider.generate({
        model,
        prompt: "Edit",
        inputImages: [`data:image/png;base64,${png.toString("base64")}`],
      });
      expect(
        JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)),
      ).toMatchObject({ model, quality: "high", n: 1 });
      const edit = fetchMock.mock.calls.find(([url]) =>
        String(url).endsWith("/images/edits"),
      );
      if (!edit) throw new Error("Missing edit request");
      const request = new Request(...edit);
      expect(new URL(request.url).pathname).toBe("/v1/images/edits");
      expect((await request.formData()).get("quality")).toBe("high");
    });

    it.each<
      [
        { outputFormat?: "gif" | "svg"; n?: number; inputImages?: string[] },
        string,
      ]
    >([
      [{ outputFormat: "gif", inputImages: ["reference.png"] }, "format"],
      [{ n: 0 }, "outputCount"],
      [{ n: 11 }, "outputCount"],
      [{ inputImages: ["reference.png", "second.png"] }, "inputCount"],
      [{ inputImages: ["reference.png"] }, "inputCount"],
      [{ outputFormat: "svg", n: 2 }, "unsupported_option"],
      [{ outputFormat: "gif", n: 2 }, "unsupported_option"],
    ])("maps validation failures for %j", (input, code) => {
      const model = {
        id: "gpt-image-2.6-flare",
        displayName: "GPT Image",
        description: "",
      };
      const caps = new OpenAIImageProvider("fixture", undefined, {
        models: [model],
      }).models[0]?.imageCapabilities;
      if (!caps) throw new Error("Missing catalog capabilities");
      expect(() =>
        assertCapabilities(
          {
            ...caps,
            inputModes: ["text-to-image"],
            maxInputImages: 1,
            maxOutputs: 10,
          },
          input,
          {
            provider: "fixture",
            errorCodes: {
              format: "format",
              inputCount: "inputCount",
              outputCount: "outputCount",
            },
          },
        ),
      ).toThrowError(expect.objectContaining({ provider: "fixture", code }));
    });
  });

  it.each([
    ["gpt-image-2.5-flare", 2, "816x816"],
    ["gpt-image-2.5-sunburst", 2, "816x816"],
    ["gpt-image-2.6-flare", 2, "816x816"],
    ["gpt-image-2.6-sunburst", 2, "816x816"],
    ["gpt-image-2.6-flare", 8, "auto"],
    ["relay/images: GPT-IMAGE-2.6-FLARE-2026-04-01", 8, "auto"],
  ])(
    "sends the native PNG edit mask for %s at width %i (size %s)",
    async (capabilityModel, width, size) => {
      const model =
        capabilityModel.split(":").at(-1)?.trim().toLowerCase() ??
        capabilityModel;
      const selection = Buffer.alloc(width * 2);
      selection[1] = 255;
      selection[2] = 1;
      const png = await sharp({
        create: { width, height: 2, channels: 4, background: "red" },
      })
        .png()
        .toBuffer();
      const original = `data:image/png;base64,${png.toString("base64")}`;
      fetchMock.mockImplementation(async (url, init) => {
        if (String(url).startsWith("data:")) return fetch(url, init);
        const request = new Request(url, init);
        expect(new URL(request.url).pathname).toBe("/v1/images/edits");
        const form = await request.formData();
        expect(form.get("model")).toBe(model);
        expect(form.get("size")).toBe(size);
        const mask = form.get("mask") as File;
        const [image] = form.getAll("image[]") as File[];
        expect(form.getAll("image[]")).toHaveLength(1);
        expect(image).toBeDefined();
        expect(mask.type).toBe("image/png");
        if (!image)
          return Response.json({ error: "missing image" }, { status: 500 });
        expect(Buffer.from(await image.arrayBuffer())).toEqual(png);
        const alpha = await sharp(Buffer.from(await mask.arrayBuffer()))
          .extractChannel("alpha")
          .raw()
          .toBuffer({ resolveWithObject: true });
        expect(alpha.info).toMatchObject({ width, height: 2, channels: 1 });
        expect([...alpha.data]).toEqual(
          Array.from(selection, (pixel) => (pixel ? 0 : 255)),
        );
        return Response.json({ data: [{ b64_json: png.toString("base64") }] });
      });
      const provider = openAIImageProviderFixture(
        fetchMock,
        {
          models: [
            {
              id: model,
              capabilityModel,
              protocol: "openai-image",
              displayName: model,
              description: "",
            },
          ],
        },
        "https://relay.test/v1",
      );
      const capabilities = provider.models[0]?.imageCapabilities;
      expect(capabilities?.supportsEditMask).toBe(true);
      await provider.generate(
        await buildRegionEditGenerateParams(
          { model, prompt: "Remove the circle" },
          {
            width,
            height: 2,
            original,
            marked: original,
            selection,
          },
          capabilities,
        ),
      );
      expect(
        fetchMock.mock.calls.filter(([url]) =>
          String(url).startsWith("https:"),
        ),
      ).toHaveLength(1);
    },
  );

  it.each([
    ["nano-banana-2.1", "4:1", "4K"],
    ["nano-banana-pro", "21:9", "4K"],
    ["nano-banana", "21:9", "4K"],
    ["nano-banana-2", "21:9", "4K"],
    ["gemini-3.1-flash-image-preview", "4:1", "4K"],
  ])(
    "uses two references and native sizing fields for %s",
    async (model, ratio, resolution) => {
      const provider = openAIImageProviderFixture(fetchMock, {
        models: [
          {
            id: model,
            protocol: "openai-image",
            displayName: model,
            description: "",
          },
        ],
      });
      const caps = provider.models[0]?.imageCapabilities;
      expect(caps?.supportsEditMask).toBeUndefined();
      expect(caps?.requestFields).toContain("image[]");
      expect(caps?.requestFields).not.toContain("mask");

      const images = await Promise.all(
        ["red", "blue"].map((background) =>
          sharp({ create: { width: 2, height: 2, channels: 3, background } })
            .png()
            .toBuffer(),
        ),
      );
      const [original = "", marked = ""] = images.map(
        (png) => `data:image/png;base64,${png.toString("base64")}`,
      );
      fetchMock.mockResolvedValue(
        Response.json({ data: [{ url: "https://cdn.test/output.png" }] }),
      );
      await provider.generate(
        await buildRegionEditGenerateParams(
          {
            model,
            prompt: "Expand",
            size: "1024x1024",
            aspectRatioMode: "provider",
            outputFormat: "gif",
            editMask: Buffer.from("unused"),
          },
          {
            width: 2560,
            height: 640,
            original,
            marked,
            selection: Buffer.alloc(0),
          },
          caps,
        ),
      );
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0] ?? [];
      expect(String(url)).toBe("https://relay.test/v1/images/edits");
      const form = await new Request(String(url), init).formData();
      expect(form.get("model")).toBe(model);
      expect(form.get("aspect_ratio")).toBe(ratio);
      expect(form.get("image_size")).toBe(resolution);
      expect(form.has("mask")).toBe(false);
      expect(form.has("output_format")).toBe(false);
      expect(form.has("size")).toBe(false);
      const files = form.getAll("image[]") as File[];
      expect(
        await Promise.all(
          files.map(async (file) => Buffer.from(await file.arrayBuffer())),
        ),
      ).toEqual(images);
    },
  );

  it("sends Nano Banana 3 generation and edit fields through an Images alias", async () => {
    const model = "comfyui/images:vendor-nano";
    const provider = openAIImageProviderFixture(fetchMock, {
      modelMap: { [model]: "vendor-nano" },
      models: [
        {
          id: model,
          capabilityModel: "gemini-nano-banana-3",
          protocol: "openai-image",
          displayName: model,
          description: "",
        },
      ],
    });
    expect(provider.models[0]?.imageCapabilities).toMatchObject({
      providerAspectRatio: "aspect-ratio-auto",
      maxInputImages: 14,
      qualities: [],
    });
    fetchMock.mockImplementation(async () =>
      Response.json({ data: [{ url: "https://cdn.test/output.png" }] }),
    );
    const params = { model, prompt: "A landscape", aspectRatio: "1:8" };
    expect(
      await provider.generate({ ...params, resolution: "8k" }),
    ).toMatchObject({
      width: 2816,
      height: 22528,
    });
    await provider.generate({ ...params, aspectRatioMode: "provider" });
    expect(
      fetchMock.mock.calls
        .slice(0, 2)
        .map(([url, init]) => [String(url), JSON.parse(String(init?.body))]),
    ).toEqual([
      [
        "https://relay.test/v1/images/generations",
        {
          model: "vendor-nano",
          prompt: params.prompt,
          n: 1,
          aspect_ratio: "1:8",
          image_size: "8K",
        },
      ],
      [
        "https://relay.test/v1/images/generations",
        {
          model: "vendor-nano",
          prompt: params.prompt,
          n: 1,
          aspect_ratio: "auto",
        },
      ],
    ]);

    const png = await sharp({
      create: { width: 2, height: 2, channels: 3, background: "red" },
    })
      .png()
      .toBuffer();
    const image = `data:image/png;base64,${png.toString("base64")}`;
    const inputImages = Array.from({ length: 14 }, () => image);
    await provider.generate({ ...params, resolution: "8k", inputImages });
    const [url, init] = fetchMock.mock.calls[2] ?? [];
    expect(String(url)).toBe("https://relay.test/v1/images/edits");
    const form = await new Request(String(url), init).formData();
    expect(form.getAll("image[]")).toHaveLength(14);
    expect(form.get("image_size")).toBe("8K");
    expect(form.get("aspect_ratio")).toBe("1:8");
    expect([...new Set(form.keys())].sort()).toEqual([
      "aspect_ratio",
      "image[]",
      "image_size",
      "model",
      "n",
      "prompt",
    ]);
    await expect(
      provider.generate({ ...params, quality: "high" }),
    ).rejects.toMatchObject({
      code: "unsupported_option",
    });
    await expect(
      provider.generate({ ...params, inputImages: [...inputImages, image] }),
    ).rejects.toMatchObject({
      code: "invalid_input",
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it.each([
    "gemini-nano-banana-3-1k",
    "gemini-nano-banana-3-2k",
    "gemini-nano-banana-3-4k",
    "gemini-nano-banana-3-8k",
  ])("sends the full Nano Banana 3 Images request for %s", async (native) => {
    const model = `comfyui/images:${native}`;
    const provider = openAIImageProviderFixture(fetchMock, {
      modelMap: { [model]: native },
      models: [
        {
          id: model,
          protocol: "openai-image",
          displayName: model,
          description: "",
        },
      ],
    });
    expect(provider.models[0]?.imageCapabilities).toMatchObject({
      resolutions: ["1k", "2k", "4k", "8k", "auto"],
      requestFields: [
        "aspect_ratio",
        "image_size",
        "thinking_level",
        "background",
        "task",
        "image[]",
      ],
      qualities: [],
      maxInputImages: 14,
    });
    fetchMock.mockResolvedValueOnce(
      Response.json({ data: [{ url: "https://cdn.test/output.png" }] }),
    );
    const prompt = "A landscape";
    await provider.generate({
      model,
      prompt,
      aspectRatio: "1:8",
      resolution: "1k",
    });
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(url)).toBe("https://relay.test/v1/images/generations");
    expect(JSON.parse(String(init?.body))).toEqual({
      model: native,
      prompt,
      n: 1,
      aspect_ratio: "1:8",
      image_size: "1K",
    });
  });

  it.each(["generations", "edits"])(
    "serializes Nano 3 transparent and SVG options through images/%s",
    async (endpoint) => {
      const model = "gemini-nano-banana-3-8k";
      const provider = openAIImageProviderFixture(fetchMock);
      const png = await sharp({
        create: { width: 2, height: 2, channels: 4, background: "transparent" },
      })
        .png()
        .toBuffer();
      const image = `data:image/png;base64,${png.toString("base64")}`;
      const svg = Buffer.from(
        '<?xml version="1.0"?><!-- layered --><svg xmlns="http://www.w3.org/2000/svg"/>',
      ).toString("base64");
      const params = {
        model,
        prompt: "Draw layers",
        aspectRatio: "16:9",
        resolution: "auto",
        thinkingLevel: "high",
        ...(endpoint === "edits" ? { inputImages: [image] } : {}),
      } as const satisfies ImageGenerateParams;
      fetchMock
        .mockImplementationOnce(async () =>
          Response.json({ data: [{ b64_json: png.toString("base64") }] }),
        )
        .mockImplementationOnce(async () =>
          Response.json({ data: [{ b64_json: svg }] }),
        )
        .mockImplementationOnce(async () =>
          Response.json({ data: [{ b64_json: png.toString("base64") }] }),
        );
      await expect(
        provider.generate({ ...params, background: "transparent" }),
      ).resolves.toMatchObject({ url: image, mimeType: "image/png" });
      await expect(
        provider.generate({
          ...params,
          outputFormat: "svg",
          background: "opaque",
          resolution: "8k",
        }),
      ).resolves.toMatchObject({
        url: `data:image/svg+xml;base64,${svg}`,
        mimeType: "image/svg+xml",
      });
      await expect(
        provider.generate({ ...params, outputFormat: "svg" }),
      ).rejects.toMatchObject({ code: "invalid_output" });
      const bodies = await Promise.all(
        fetchMock.mock.calls.map(async ([url, init]) => {
          expect(String(url)).toBe(`https://relay.test/v1/images/${endpoint}`);
          if (endpoint === "generations") return JSON.parse(String(init?.body));
          const form = await new Request(String(url), init).formData();
          expect(form.getAll("image[]")).toHaveLength(1);
          form.delete("image[]");
          return Object.fromEntries(form);
        }),
      );
      const base = {
        model,
        prompt: params.prompt,
        n: endpoint === "edits" ? "1" : 1,
      };
      expect(bodies).toEqual([
        {
          ...base,
          aspect_ratio: "16:9",
          thinking_level: "HIGH",
          background: "transparent",
          output_format: "png",
        },
        {
          ...base,
          aspect_ratio: "16:9",
          thinking_level: "HIGH",
          image_size: "8K",
          task: "SVG_LAYERING",
        },
        {
          ...base,
          aspect_ratio: "16:9",
          thinking_level: "HIGH",
          task: "SVG_LAYERING",
        },
      ]);
    },
  );

  it("limits Nano 3 UPSCALE to edits with 1 to 14 references", async () => {
    const provider = openAIImageProviderFixture(fetchMock);
    const params = {
      model: "gemini-nano-banana-3-8k",
      prompt: "Upscale",
      aspectRatio: "16:9",
      outputFormat: "png",
      resolution: "4k",
      thinkingLevel: "high",
      task: "upscale",
    } as const;
    const png = await sharp({
      create: { width: 2, height: 2, channels: 3, background: "red" },
    })
      .png()
      .toBuffer();
    const image = `data:image/png;base64,${png.toString("base64")}`;
    const maximum = Array.from({ length: 14 }, () => image);
    for (const invalid of [
      params,
      { ...params, inputImages: [] },
      { ...params, inputImages: [...maximum, image] },
    ]) {
      await expect(provider.generate(invalid)).rejects.toMatchObject({
        code: "invalid_input",
        message: "Native upscale requires 1 to 14 input images.",
      });
    }
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockImplementation(async () =>
      Response.json({ data: [{ url: "https://cdn.test/upscaled.png" }] }),
    );
    for (const inputImages of [[image], maximum]) {
      await provider.generate({ ...params, inputImages });
      const call = fetchMock.mock.lastCall;
      if (!call) throw new Error("Missing upscale edit request");
      const request = new Request(...call);
      expect(request.url).toBe("https://relay.test/v1/images/edits");
      const form = await request.formData();
      expect(form.getAll("image[]")).toHaveLength(inputImages.length);
      form.delete("image[]");
      expect(Object.fromEntries(form)).toEqual({
        model: params.model,
        prompt: params.prompt,
        n: "1",
        image_size: "4K",
        task: "UPSCALE",
      });
    }
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("rejects SVG references by declared MIME and SVG root before posting an edit", async () => {
    const provider = openAIImageProviderFixture(fetchMock);
    const nativeFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response("not a recognizable SVG", {
        headers: { "content-type": "image/svg+xml; charset=utf-8" },
      }),
    );
    vi.stubGlobal("fetch", nativeFetch);
    try {
      const svg = Buffer.from("<!-- layer --><svg/>").toString("base64");
      for (const image of [
        "data:image/svg+xml;base64,aW1hZ2U=",
        `data:image/png;base64,${svg}`,
        "https://cdn.test/reference",
      ]) {
        await expect(
          provider.generate({
            model: "gemini-nano-banana-3-8k",
            prompt: "Edit",
            outputFormat: "svg",
            inputImages: [image],
          }),
        ).rejects.toMatchObject({ code: "unsupported_input" });
      }
      expect(nativeFetch).toHaveBeenCalledTimes(1);
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each([
    ["nano-banana-3", "responses"],
    ["nano-banana-3", "chat-completions"],
    ["gpt-image-2.6-flare", "responses"],
    ["nano-banana-2.1", "chat-completions"],
  ])("rejects reference images for %s on %s", async (model, protocol) => {
    const provider = openAIImageProviderFixture(fetchMock, {
      models: [{ id: model, protocol, displayName: model, description: "" }],
    });
    const caps = provider.models[0]?.imageCapabilities;
    expect(caps?.inputModes).toEqual(["text-to-image"]);
    expect(caps?.maxInputImages).toBe(0);
    expect(caps?.supportsEditMask).toBeUndefined();
    expect(caps).not.toHaveProperty("nativeUpscale");
    await expect(
      provider.generate({ model, prompt: "Upscale", task: "upscale" }),
    ).rejects.toMatchObject({ code: "unsupported_option" });
    const params = {
      model,
      prompt: "Edit",
      inputImages: ["data:image/png;base64,aW1hZ2U="],
    };
    const error = {
      code: "invalid_input",
      message: "当前协议不支持参考图输入。",
    };
    expect(() => provider.validateParams(params)).toThrowError(
      expect.objectContaining(error),
    );
    await expect(provider.generate(params)).rejects.toMatchObject(error);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each<[string, string, Partial<ImageGenerateParams>, string]>([
    ["gpt-image-1", "openai-image", {}, "unsupported_option"],
    ["nano-banana-2.1", "openai-image", {}, "unsupported_option"],
    ["gpt-image-2.6-flare", "responses", {}, "unsupported_option"],
    [
      "gpt-image-2.6-flare",
      "openai-image",
      { outputFormat: "gif" },
      "unsupported_format",
    ],
    [
      "gpt-image-2.6-flare",
      "openai-image",
      { outputFormat: "svg" },
      "unsupported_format",
    ],
    [
      "gpt-image-2.6-flare",
      "openai-image",
      { inputImages: [] },
      "invalid_input",
    ],
  ])(
    "rejects edit masks for %s on %s with %j",
    async (
      model,
      protocol,
      { inputImages = ["data:image/png;base64,aW1hZ2U="], ...options },
      code,
    ) => {
      const provider = openAIImageProviderFixture(fetchMock, {
        models: [{ id: model, protocol, displayName: model, description: "" }],
      });
      const params = {
        model,
        prompt: "Edit",
        ...(inputImages.length ? { inputImages } : {}),
        editMask: Buffer.from("mask"),
        ...options,
      };
      const error = {
        code,
        ...(options.outputFormat
          ? { message: "OpenAI mask editing requires static images." }
          : {}),
      };
      expect(() => provider.validateParams(params)).toThrowError(
        expect.objectContaining(error),
      );
      await expect(provider.generate(params)).rejects.toMatchObject(error);
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it("aborts the edit HTTP request when the caller cancels", async () => {
    const image = await sharp({
      create: { width: 2, height: 2, channels: 4, background: "#bbbbbb" },
    })
      .png()
      .toBuffer();
    const model = "gpt-image-2.6-flare";
    const provider = openAIImageProviderFixture(fetchMock, {
      models: [{ id: model, displayName: model, description: "" }],
    });
    const controller = new AbortController();
    let transportSignal: AbortSignal | null | undefined;
    fetchMock.mockImplementation((_url, options) => {
      transportSignal = options?.signal;
      return new Promise<Response>((_resolve, reject) => {
        transportSignal?.addEventListener(
          "abort",
          () => reject(transportSignal?.reason),
          { once: true },
        );
      });
    });
    const pending = provider.generate({
      model,
      prompt: "Edit",
      inputImages: [`data:image/png;base64,${image.toString("base64")}`],
      editMask: image,
      signal: controller.signal,
    });
    const canceled = expect(pending).rejects.toThrow("local test cancellation");
    await vi.waitFor(() => expect(transportSignal).toBeInstanceOf(AbortSignal));
    controller.abort(new Error("local test cancellation"));
    await canceled;
    expect(transportSignal?.aborted).toBe(true);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("uploads every reference with its real MIME type and preserves edit-only fields", async () => {
    const png = await sharp({
      create: { width: 2, height: 2, channels: 3, background: "red" },
    })
      .png()
      .toBuffer();
    const jpeg = await sharp(png).jpeg().toBuffer();
    let fields: FormData | undefined;
    fetchMock.mockImplementation(async (url, init) => {
      fields = await new Request(url, init).formData();
      return Response.json({ data: [{ b64_json: "aW1hZ2U=" }] });
    });
    await openAIImageProviderFixture(
      fetchMock,
      undefined,
      "https://relay.test/v1",
      "key",
    ).generate({
      model: "gpt-image-1.5",
      prompt: "Combine both",
      inputImages: [
        `data:image/png;base64,${png.toString("base64")}`,
        `data:image/png;base64,${jpeg.toString("base64")}`,
      ],
      moderation: "low",
      inputFidelity: "high",
    });
    const files = [...(fields?.values() ?? [])].filter(
      (value) => typeof value !== "string",
    );
    expect(files.map((file) => file.type)).toEqual(["image/png", "image/jpeg"]);
    expect(files.map((file) => file.name)).toEqual([
      "input-0.png",
      "input-1.jpg",
    ]);
    expect(fields?.get("input_fidelity")).toBe("high");
    expect(fields?.get("moderation")).toBe("low");
  });

  it("uses the reference model for rules while sending the original relay alias", async () => {
    fetchMock.mockResolvedValue(
      Response.json({ data: [{ url: "https://cdn.test/image.png" }] }),
    );
    const provider = openAIImageProviderFixture(
      fetchMock,
      {
        modelMap: { "relay/image:premium": "premium" },
        models: [
          {
            id: "relay/image:premium",
            capabilityModel: "gpt-image-2.6-flare",
            displayName: "premium",
            description: "",
          },
        ],
      },
      "https://relay.test/v1",
      "key",
    );
    await provider.generate({
      model: "relay/image:premium",
      prompt: "A cat",
      quality: "max",
      size: "1536x864",
      moderation: "low",
      outputFormat: "webp",
    });
    expect(
      JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)),
    ).toMatchObject({
      model: "premium",
      size: "1536x864",
      quality: "max",
      output_format: "webp",
      moderation: "low",
    });
  });

  it("sends Nano Banana generations through OpenAI with aspect_ratio and quality", async () => {
    fetchMock.mockResolvedValue(
      Response.json({ data: [{ url: "https://cdn.test/nano.png" }] }),
    );
    const modelId = "relay/image:nano-banana-pro";
    const provider = openAIImageProviderFixture(
      fetchMock,
      {
        modelMap: { [modelId]: "nano-banana-pro" },
        models: [
          {
            id: modelId,
            model: "nano-banana-pro",
            displayName: "Nano Banana Pro",
            description: "",
          },
        ],
      },
      "https://relay.test/v1",
      "key",
    );

    expect(provider.models[0]).toMatchObject({
      protocol: "openai-image",
      imageCapabilities: {
        requestFields: ["aspect_ratio", "image_size"],
        maxOutputs: 1,
      },
    });
    await provider.generate({
      model: modelId,
      prompt: "A cat",
      aspectRatio: "16:9",
      resolution: "auto",
      n: 1,
    });

    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(body).toMatchObject({
      model: "nano-banana-pro",
      prompt: "A cat",
      aspect_ratio: "16:9",
      n: 1,
    });
    expect(body).not.toHaveProperty("quality");
    expect(body).not.toHaveProperty("size");
    expect(body).not.toHaveProperty("image_size");
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "https://relay.test/v1/images/generations",
    );
  });

  it("routes Nano Banana reference images to OpenAI edits and keeps aspect_ratio", async () => {
    const png = await sharp({
      create: { width: 2, height: 2, channels: 3, background: "red" },
    })
      .png()
      .toBuffer();
    let fields: FormData | undefined;
    fetchMock.mockImplementation(async (url, init) => {
      fields = await new Request(url, init).formData();
      return Response.json({ data: [{ b64_json: "aW1hZ2U=" }] });
    });
    const provider = openAIImageProviderFixture(
      fetchMock,
      {
        modelMap: { "relay/image:nano-banana": "nano-banana" },
        models: [
          {
            id: "relay/image:nano-banana",
            model: "nano-banana",
            displayName: "Nano Banana",
            description: "",
          },
        ],
      },
      "https://relay.test/v1",
      "key",
    );

    await provider.generate({
      model: "relay/image:nano-banana",
      prompt: "Make the sky blue",
      aspectRatio: "2:3",
      inputImages: [
        `data:image/png;base64,${png.toString("base64")}`,
        `data:image/png;base64,${png.toString("base64")}`,
      ],
    });

    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "https://relay.test/v1/images/edits",
    );
    expect(fields?.get("aspect_ratio")).toBe("2:3");
    expect(fields?.get("quality")).toBeNull();
    expect(fields?.get("model")).toBe("nano-banana");
    expect(fields?.get("size")).toBeNull();
    expect(fields?.get("image_size")).toBeNull();
    expect(
      [...(fields?.values() ?? [])].filter(
        (value) => typeof value !== "string",
      ),
    ).toHaveLength(2);
  });

  const nanoSizes = [
    ["1k", "1K"],
    ["2k", "2K"],
    ["4k", "4K"],
    ["auto", undefined],
    [undefined, undefined],
  ] as const;

  it.each(
    ["gemini-nano-banana-2.1", "nano-banana-pro"].flatMap((native) =>
      nanoSizes.map(([resolution, imageSize]) => ({
        native,
        resolution,
        imageSize,
      })),
    ),
  )(
    "encodes $native resolution $resolution in JSON and multipart",
    async ({ native, resolution, imageSize }) => {
      const alias = "relay/image:vendor-nano";
      const png = await sharp({
        create: { width: 1, height: 1, channels: 3, background: "red" },
      })
        .png()
        .toBuffer();
      const source = `data:image/png;base64,${png.toString("base64")}`;
      fetchMock.mockImplementation(async () =>
        Response.json({ data: [{ b64_json: png.toString("base64") }] }),
      );
      const provider = openAIImageProviderFixture(
        fetchMock,
        {
          modelMap: { [alias]: "vendor-nano" },
          models: [
            {
              id: alias,
              model: "vendor-nano",
              capabilityModel: native,
              displayName: "Nano",
              description: "",
            },
          ],
        },
        "https://relay.test/v1",
      );
      const options = {
        prompt: "A cat",
        aspectRatio: "16:9",
        ...(resolution ? { resolution } : {}),
      };
      await provider.generate({ ...options, model: native });
      await provider.generate({
        ...options,
        model: alias,
        inputImages: [source],
      });

      expect(fetchMock).toHaveBeenCalledTimes(2);
      const [generation, edit] = fetchMock.mock.calls;
      if (!generation || !edit)
        throw new Error("Expected both OpenAI Images requests");
      const json = new Request(...generation);
      expect(json.url).toBe("https://relay.test/v1/images/generations");
      const body = await json.json();
      expect(body).toMatchObject({
        model: native,
        aspect_ratio: "16:9",
      });
      expect(body).not.toHaveProperty("quality");
      expect(body).not.toHaveProperty("size");
      if (imageSize) expect(body).toHaveProperty("image_size", imageSize);
      else expect(body).not.toHaveProperty("image_size");

      const multipart = new Request(...edit);
      expect(multipart.url).toBe("https://relay.test/v1/images/edits");
      const form = await multipart.formData();
      expect(form.get("model")).toBe("vendor-nano");
      expect(form.get("aspect_ratio")).toBe("16:9");
      expect(form.get("quality")).toBeNull();
      expect(form.get("size")).toBeNull();
      expect(form.get("image_size")).toBe(imageSize ?? null);
      expect(form.getAll("image[]")).toHaveLength(1);
    },
  );

  it.each([
    ["gemini-nano-banana-2.1", "minimal", "1k", "1K"],
    ["gemini-nano-banana-2.1", "medium", "2k", "2K"],
    ["gemini-nano-banana-2.1", "high", "4k", "4K"],
    ["gemini-3.1-flash-image", "minimal", "0.5k", "512"],
    ["gemini-3.1-flash-image", "high", "2k", "2K"],
    ["gemini-3.1-flash-image", "high", "auto", undefined],
  ] as const)(
    "serializes Nano controls for %s",
    async (model, thinkingLevel, resolution, expectedSize) => {
      const png = await sharp({
        create: { width: 1, height: 1, channels: 3, background: "red" },
      })
        .png()
        .toBuffer();
      fetchMock.mockImplementation(async () =>
        Response.json({ data: [{ b64_json: png.toString("base64") }] }),
      );
      const provider = openAIImageProviderFixture(
        fetchMock,
        undefined,
        "https://relay.test/v1",
      );
      for (const inputImages of [
        undefined,
        [`data:image/png;base64,${png.toString("base64")}`],
      ]) {
        await provider.generate({
          model,
          prompt: "test",
          resolution,
          thinkingLevel,
          outputFormat: "png",
          ...(inputImages ? { inputImages } : {}),
        });
        const call = fetchMock.mock.calls.at(-1);
        if (!call) throw new Error("Missing request");
        const request = new Request(...call);
        const fields: Record<string, unknown> = inputImages
          ? Object.fromEntries(await request.formData())
          : ((await request.json()) as Record<string, unknown>);
        expect(fields.thinking_level).toBe(thinkingLevel.toUpperCase());
        expect(fields.image_size).toBe(expectedSize);
        expect(fields).not.toHaveProperty("quality");
        expect(fields).not.toHaveProperty("output_format");
      }
    },
  );

  it("omits image size and format for Gemini 2.5 and rejects invalid Nano controls", async () => {
    fetchMock.mockImplementation(async () =>
      Response.json({ data: [{ b64_json: "aW1hZ2U=" }] }),
    );
    const provider = openAIImageProviderFixture(
      fetchMock,
      undefined,
      "https://relay.test/v1",
    );
    await provider.generate({
      model: "gemini-2.5-flash-image",
      prompt: "test",
      resolution: "1k",
      outputFormat: "png",
    });
    const call = fetchMock.mock.calls.at(-1);
    if (!call) throw new Error("Missing request");
    const body = await new Request(...call).json();
    for (const key of ["image_size", "quality", "output_format"])
      expect(body).not.toHaveProperty(key);
    for (const options of [
      { model: "gemini-3.1-flash-image", thinkingLevel: "medium" },
      { model: "nano-banana-pro", outputFormat: "webp" },
      { model: "gemini-nano-banana-2.1", outputFormat: "svg" },
    ] as const)
      await expect(
        provider.generate({ prompt: "test", ...options }),
      ).rejects.toMatchObject({ code: expect.stringMatching(/unsupported/) });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("rejects unsupported Nano size and quality options before transport", async () => {
    const provider = openAIImageProviderFixture(
      fetchMock,
      { modelMap: { "relay/image:nano-banana": "nano-banana" } },
      "https://relay.test/v1",
      "key",
    );
    await expect(
      provider.generate({
        model: "relay/image:nano-banana",
        prompt: "A cat",
        size: "1024x1024",
      }),
    ).rejects.toThrow("aspect_ratio, not size");
    await expect(
      provider.generate({
        model: "relay/image:nano-banana",
        prompt: "A cat",
        quality: "max",
      }),
    ).rejects.toThrow("does not support quality");
    await expect(
      provider.generate({
        model: "relay/image:nano-banana",
        prompt: "A cat",
        resolution: "8k",
      }),
    ).rejects.toThrow("does not support resolution");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not send unsupported fidelity or silently resize explicit dimensions", async () => {
    const provider = openAIImageProviderFixture(
      fetchMock,
      undefined,
      "https://relay.test/v1",
      "key",
    );
    await expect(
      provider.generate({
        model: "gpt-image-2",
        prompt: "edit",
        inputImages: ["data:image/png;base64,aW1hZ2U="],
        inputFidelity: "high",
      }),
    ).rejects.toThrow("input_fidelity");
    await expect(
      provider.generate({
        model: "gpt-image-2",
        prompt: "A cat",
        size: "4096x4096",
      }),
    ).rejects.toThrow("3840");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("never retries a failed generation inside the SDK", async () => {
    fetchMock.mockImplementation(async () =>
      Response.json(
        {
          error: { message: "provider unavailable" },
        },
        { status: 500 },
      ),
    );
    await expect(
      openAIImageProviderFixture(
        fetchMock,
        undefined,
        "https://example.test/v1",
        "key",
      ).generate({ model: "gpt-image-2", prompt: "A cat" }),
    ).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each(["auto", "low", "medium", "high"] as const)(
    "sends %s quality without changing the 1K size",
    async (quality) => {
      fetchMock.mockResolvedValue(
        Response.json({ data: [{ url: "https://cdn.example/image.png" }] }),
      );
      await openAIImageProviderFixture(
        fetchMock,
        undefined,
        "https://example.test/v1",
        "key",
      ).generate({
        model: "gpt-image-2",
        prompt: "A cat",
        aspectRatio: "16:9",
        resolution: "1k",
        quality,
      });
      expect(
        JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)),
      ).toMatchObject({ size: "1280x720", quality });
    },
  );

  it.each([
    {
      name: "sends automatic size to the provider",
      apiKey: "key",
      request: {
        model: "gpt-image-2",
        prompt: "A cat",
        resolution: "auto",
        quality: "low",
      },
      wire: { size: "auto", quality: "low" },
    },
    {
      name: "honors an explicit fixed ratio even when native OpenAI resolution is automatic",
      apiKey: "fixture",
      request: {
        model: "gpt-image-1.5",
        prompt: "Keep the subject",
        aspectRatio: "2:3",
        resolution: "auto",
      },
      wire: { size: "1024x1536" },
    },
  ])("$name", async ({ apiKey, request, wire }) => {
    fetchMock.mockResolvedValue(
      Response.json({ data: [{ url: "https://cdn.example/image.png" }] }),
    );
    await openAIImageProviderFixture(
      fetchMock,
      undefined,
      "https://example.test/v1",
      apiKey,
    ).generate(request);
    expect(
      JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)),
    ).toMatchObject(wire);
  });

  it("passes independent quality and resolution through the edit route", async () => {
    let fields: FormData | undefined;
    fetchMock.mockImplementation(async (url, init) => {
      if (!url || String(url).startsWith("data:")) return new Response("");
      fields = await new Request(url, init).formData();
      return Response.json({ data: [{ b64_json: "aW1hZ2U=" }] });
    });
    await openAIImageProviderFixture(
      fetchMock,
      undefined,
      "https://example.test/v1",
      "key",
    ).generate({
      model: "gpt-image-2",
      prompt: "A cat",
      resolution: "1k",
      quality: "high",
      inputImages: ["data:image/png;base64,aW1hZ2U="],
    });
    expect(fields?.get("size")).toBe("1024x1024");
    expect(fields?.get("quality")).toBe("high");
  });

  it.each([
    {
      baseUrl: "https://api.change2pro.com/v1",
      host: "api.change2pro.com",
      assertResult: true,
    },
    {
      baseUrl: "https://gateway.change2pro.com",
      host: "gateway.change2pro.com",
      assertResult: false,
    },
  ])(
    "uses /v1/images/generations for $baseUrl",
    async ({ baseUrl, host, assertResult }) => {
      const url = "https://cdn.example/image.png";
      fetchMock.mockResolvedValue(
        new Response(JSON.stringify({ data: [{ url }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
      const result = await openAIImageProviderFixture(
        fetchMock,
        undefined,
        baseUrl,
        "image-key",
      ).generate({ model: "gpt-image-2", prompt: "A cat" });
      if (assertResult) {
        expect(result.url).toBe(url);
        expect(result).toMatchObject({ width: 2048, height: 2048 });
        expect(
          JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)),
        ).toMatchObject({ size: "2048x2048" });
      }
      const request = fetchMock.mock.calls[0]?.[0];
      expect(request instanceof Request ? request.url : String(request)).toBe(
        `https://${host}/v1/images/generations`,
      );
    },
  );

  it("converts b64_json responses to a data URL", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ data: [{ b64_json: "aW1hZ2U=" }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    const provider = openAIImageProviderFixture(
      fetchMock,
      undefined,
      "https://api.change2pro.com/v1",
      "image-key",
    );
    const result = await provider.generate({
      model: "gpt-image-2",
      prompt: "A cat",
    });

    expect(result.url).toBe("data:image/png;base64,aW1hZ2U=");
    expect(result.mimeType).toBe("image/png");
  });

  it.each([
    ["png", "png", "image/png"],
    ["jpg", "jpeg", "image/jpeg"],
    ["webp", "webp", "image/webp"],
  ] as const)(
    "sends %s output for older GPT Image models",
    async (format, wireFormat, mimeType) => {
      fetchMock.mockResolvedValue(
        Response.json({ data: [{ b64_json: "aW1hZ2U=" }] }),
      );
      const provider = openAIImageProviderFixture(
        fetchMock,
        { modelMap: { "relay/image:gpt-image-1.5": "gpt-image-1.5" } },
        "https://relay.example/v1",
        "key",
      );
      const result = await provider.generate({
        model: "relay/image:gpt-image-1.5",
        prompt: "A cat",
        outputFormat: format,
        ...(format === "png"
          ? { background: "transparent" as const }
          : { outputCompression: 0 }),
      });
      const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
      expect(body).toMatchObject({
        model: "gpt-image-1.5",
        output_format: wireFormat,
      });
      expect(body).not.toHaveProperty("frame_count");
      expect(body).not.toHaveProperty("complexity");
      expect(body).toMatchObject(
        format === "png"
          ? { background: "transparent" }
          : { output_compression: 0 },
      );
      expect(result).toMatchObject({
        mimeType,
        url: `data:${mimeType};base64,aW1hZ2U=`,
      });
    },
  );

  it("passes transparency, compression and 2.6 complexity through multipart image edits", async () => {
    let fields: FormData | undefined;
    fetchMock.mockImplementation(async (url, init) => {
      if (!url || String(url).startsWith("data:")) return new Response("");
      fields = await new Request(url, init).formData();
      return Response.json({ data: [{ b64_json: "aW1hZ2U=" }] });
    });
    const provider = openAIImageProviderFixture(
      fetchMock,
      {
        models: [
          {
            id: "gpt-image-2.6-flare",
            displayName: "Flare",
            description: "",
          },
        ],
      },
      "https://relay.example/v1",
      "key",
    );
    const result = await provider.generate({
      model: "gpt-image-2.6-flare",
      prompt: "Remove the background",
      inputImages: ["data:image/png;base64,aW1hZ2U="],
      outputFormat: "webp",
      background: "transparent",
      outputCompression: 80,
      complexity: "medium",
    });
    expect(fields?.get("output_format")).toBe("webp");
    expect(fields?.get("background")).toBe("transparent");
    expect(fields?.get("output_compression")).toBe("80");
    expect(fields?.get("complexity")).toBe("medium");
    expect(result.mimeType).toBe("image/webp");
  });

  it.each([
    "gpt-image-2.6-sunburst",
    "zhenzhen-image-g-v2.6-sunburst",
    "zhenzhen-image-g-v2.6-flare",
    "zhenzhen-image-g-v2.6-lowprice",
    "ZHENZHEN-IMAGE-G-V2.6-FLARE",
  ])(
    "sends GIF parameters with the original relay model name %s",
    async (model) => {
      const modelId = `relay/images:${model}`;
      fetchMock.mockResolvedValue(
        Response.json({ data: [{ b64_json: "R0lGODlhAQABAA==" }] }),
      );
      const provider = openAIImageProviderFixture(
        fetchMock,
        {
          models: [
            {
              id: modelId,
              displayName: model,
              description: "GIF model",
            },
          ],
          modelMap: { [modelId]: model },
        },
        "https://relay.example/v1",
        "image-key",
      );

      expect(provider.models[0]).toMatchObject({
        protocol: "openai-image",
      });
      const result = await provider.generate({
        model: modelId,
        prompt: "A lantern gently swaying",
        outputFormat: "gif",
        frameCount: 7,
        frameDurationMs: 120,
      });

      expect(
        JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)),
      ).toMatchObject({
        model,
        output_format: "gif",
        frame_count: 7,
        frame_duration_ms: 120,
        size: "auto",
        quality: "high",
      });
      expect(
        JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)),
      ).not.toHaveProperty("response_format");
      expect(String(fetchMock.mock.calls[0]?.[0])).toContain(
        "relay.example/v1/images/generations",
      );
      expect(result).toEqual({
        url: "data:image/gif;base64,R0lGODlhAQABAA==",
        mimeType: "image/gif",
        width: 1024,
        height: 1024,
      });
    },
  );

  it.each(["gpt-image-2.6-flare", "zhenzhen-image-g-v2.6-lowprice"])(
    "rejects GIF edits with model %s",
    async (model) => {
      fetchMock.mockResolvedValue(
        Response.json({ data: [{ b64_json: "R0lGODlhAQABAA==" }] }),
      );
      const provider = new OpenAIImageProvider("image-key", undefined, {
        models: [
          {
            id: model,
            displayName: model,
            description: "GIF model",
          },
        ],
        fetch: fetchMock,
      });

      await expect(
        provider.generate({
          model,
          prompt: "Animate the reference",
          inputImages: ["data:image/png;base64,aW1hZ2U="],
          outputFormat: "gif",
          frameCount: 4,
          frameDurationMs: 250,
        }),
      ).rejects.toMatchObject({ code: "unsupported_format" });
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  describe("GIF generation responses", () => {
    const input = {
      model: "gpt-image-2.6-flare",
      prompt: "Animate this",
      outputFormat: "gif" as const,
    };

    it.each(["result.gif", "result.png"])(
      "accepts a relay URL ending in %s without inspecting the output",
      async (filename) => {
        const url = `https://cdn.example/${filename}`;
        fetchMock.mockResolvedValue(Response.json({ data: [{ url }] }));
        const provider = openAIImageProviderFixture(
          fetchMock,
          undefined,
          "https://relay.example/v1",
          "key",
        );

        await expect(provider.generate(input)).resolves.toMatchObject({ url });
        expect(fetchMock).toHaveBeenCalledTimes(1);
      },
    );

    it("reports an empty response when neither a URL nor base64 is returned", async () => {
      fetchMock.mockResolvedValue(Response.json({ data: [{}] }));
      const provider = openAIImageProviderFixture(
        fetchMock,
        undefined,
        "https://relay.example/v1",
        "key",
      );

      await expect(provider.generate(input)).rejects.toMatchObject({
        code: "no_output",
        message: "OpenAI returned no image URL or base64 image data",
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("reports provider errors without retrying the generation", async () => {
      fetchMock.mockResolvedValue(
        Response.json(
          { error: { message: "provider unavailable" } },
          { status: 500 },
        ),
      );
      const provider = openAIImageProviderFixture(
        fetchMock,
        undefined,
        "https://relay.example/v1",
        "key",
      );

      await expect(provider.generate(input)).rejects.toMatchObject({
        code: "api_error",
        message: expect.stringContaining("provider unavailable"),
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });

  it("rejects GIF for a model without animation support before making a request", async () => {
    const provider = openAIImageProviderFixture(
      fetchMock,
      undefined,
      "https://relay.example/v1",
      "image-key",
    );

    await expect(
      provider.generate({
        model: "gpt-image-1.5",
        prompt: "Animate this",
        outputFormat: "gif",
      }),
    ).rejects.toMatchObject({ code: "unsupported_format" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    { resolution: "1k", frameCount: 8 },
    { resolution: "2k", frameCount: 2 },
    { resolution: "4k", frameCount: 2 },
  ] as const)(
    "rejects incompatible fixed GIF sizes before transport: %j",
    async ({ resolution, frameCount }) => {
      const provider = openAIImageProviderFixture(
        fetchMock,
        undefined,
        "https://relay.example/v1",
        "key",
      );
      const params = {
        model: "gpt-image-2.6-flare",
        prompt: "Loop",
        outputFormat: "gif" as const,
        resolution,
        frameCount,
      };
      await expect(provider.generate(params)).rejects.toMatchObject({
        code: "invalid_gif_size",
      });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(params.resolution).toBe(resolution);
    },
  );

  it("preserves a compatible fixed GIF size and frame count", async () => {
    fetchMock.mockResolvedValue(
      Response.json({ data: [{ b64_json: "R0lGODlhAQABAA==" }] }),
    );
    await openAIImageProviderFixture(
      fetchMock,
      undefined,
      "https://relay.example/v1",
      "key",
    ).generate({
      model: "gpt-image-2.6-sunburst",
      prompt: "Loop",
      outputFormat: "gif",
      resolution: "1k",
      frameCount: 4,
    });
    expect(
      JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)),
    ).toMatchObject({ size: "1024x1024", frame_count: 4, quality: "high" });
  });

  it.each([
    ["1k", "1024x1024"],
    ["2k", "2048x2048"],
    ["4k", "2880x2880"],
  ])("maps %s resolution to size %s", async (resolution, size) => {
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({ data: [{ url: "https://cdn.example/image.png" }] }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    const provider = openAIImageProviderFixture(
      fetchMock,
      undefined,
      "https://api.change2pro.com/v1",
      "image-key",
    );
    await provider.generate({
      model: "gpt-image-2",
      prompt: "A cat",
      resolution: resolution as "1k" | "2k" | "4k",
    });

    const body = fetchMock.mock.calls[0]?.[1]?.body;
    expect(JSON.parse(String(body))).toMatchObject({ size });
  });

  it("returns a redacted diagnostic for upstream auth errors", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ error: { message: "invalid key" } }), {
        status: 401,
        headers: { "content-type": "application/json" },
      }),
    );

    const provider = openAIImageProviderFixture(
      fetchMock,
      undefined,
      "https://api.change2pro.com/v1",
      "super-secret-image-key",
    );

    await expect(
      provider.generate({ model: "gpt-image-2", prompt: "A cat" }),
    ).rejects.toMatchObject({
      code: "api_error",
      message: "OpenAI image API rejected the credentials (HTTP 401).",
    } satisfies Partial<GenerationError>);
  });

  it("sends Seedream references through JSON generations with provider sizing", async () => {
    fetchMock.mockResolvedValue(
      Response.json({ data: [{ url: "https://cdn.example/seedream.png" }] }),
    );
    const provider = openAIImageProviderFixture(
      fetchMock,
      {
        models: [
          {
            id: "ep-20261028",
            capabilityModel: "doubao-seedream-5-5",
            protocol: "openai-image",
            displayName: "Seedream",
            description: "",
          },
        ],
      },
      "https://ark.example/api/v3/",
      "image-key",
    );
    expect(provider.models[0]?.imageCapabilities).toMatchObject({
      inputModes: ["text-to-image", "image-to-image"],
      maxInputImages: 10,
      requestFields: ["size", "output_format", "background", "image"],
      providerAspectRatio: "size-auto-with-resolution",
    });
    await provider.generate({
      model: "ep-20261028",
      prompt: "A red kite",
      inputImages: ["data:IMAGE/JPG;base64,aW1hZ2U="],
      resolution: "1.5k",
      aspectRatioMode: "provider",
      outputFormat: "jpg",
      background: "opaque",
    });
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(url)).toBe("https://ark.example/api/v3/images/generations");
    expect(new Headers(init?.headers).get("content-type")).toContain(
      "application/json",
    );
    const body = JSON.parse(String(init?.body));
    expect(body).toMatchObject({
      model: "ep-20261028",
      prompt: "A red kite",
      image: ["data:image/jpeg;base64,aW1hZ2U="],
      size: "1.5K",
      output_format: "jpeg",
      background: "opaque",
    });
    expect(body).not.toHaveProperty("quality");
    expect(body).not.toHaveProperty("n");
    expect(body).not.toHaveProperty("moderation");
    expect(body).not.toHaveProperty("output_compression");
  });

  it("sends fitted region edits through the Seedream JSON wire payload", async () => {
    const png = await sharp({
      create: { width: 800, height: 600, channels: 3, background: "white" },
    })
      .png()
      .toBuffer();
    fetchMock.mockResolvedValue(
      Response.json({ data: [{ url: "https://cdn.example/seedream.png" }] }),
    );
    const provider = openAIImageProviderFixture(
      fetchMock,
      {
        models: [
          {
            id: "seedream-v5.5",
            protocol: "openai-image",
            displayName: "Seedream",
            description: "",
          },
        ],
      },
      "https://relay.example",
      "key",
    );
    const original = `data:image/png;base64,${png.toString("base64")}`;
    const params = await buildRegionEditGenerateParams(
      { model: "seedream-v5.5", prompt: "Remove the mark", resolution: "2k" },
      {
        width: 800,
        height: 600,
        original,
        marked: original,
        selection: new Uint8Array(800 * 600),
      },
      provider.models[0]?.imageCapabilities,
    );
    await provider.generate(params);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(url)).toBe("https://relay.example/v1/images/generations");
    expect(JSON.parse(String(init?.body))).toMatchObject({
      model: "seedream-v5.5",
      prompt: "Remove the mark",
      image: [original, original],
      size: params.size,
    });
  });

  it("uses provider-native auto sizing without sending size", async () => {
    fetchMock.mockResolvedValue(
      Response.json({ data: [{ url: "https://cdn.example/seedream.png" }] }),
    );
    const provider = openAIImageProviderFixture(
      fetchMock,
      {
        models: [
          {
            id: "seedream-v5.5",
            protocol: "openai-image",
            displayName: "Seedream",
            description: "",
          },
        ],
      },
      "https://relay.example",
      "key",
    );
    await provider.generate({
      model: "seedream-v5.5",
      prompt: "A landscape",
      resolution: "auto",
      aspectRatioMode: "provider",
    });
    expect(
      JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)),
    ).not.toHaveProperty("size");
  });

  it("normalizes Seedream image data using MIME hints and file signatures", async () => {
    const jpeg = await sharp({
      create: { width: 2, height: 2, channels: 3, background: "red" },
    })
      .jpeg()
      .toBuffer();
    const normalized = await normalizeSeedreamInputImage(
      `DATA:IMAGE/PNG;BASE64,${jpeg.toString("base64")}`,
      "seedream",
    );
    expect(normalized).toBe(
      `data:image/jpeg;base64,${jpeg.toString("base64")}`,
    );
    await expect(
      normalizeSeedreamInputImage(
        "data:image/png;base64,not-base64!",
        "seedream",
      ),
    ).rejects.toMatchObject({ code: "invalid_input" });
    await expect(
      normalizeSeedreamInputImage(
        `data:application/octet-stream;base64,${Buffer.from("plain text").toString("base64")}`,
        "seedream",
      ),
    ).rejects.toMatchObject({ code: "invalid_input" });
    await expect(
      normalizeSeedreamInputImage(
        `data:image/png;base64,${Buffer.from("%PDF-1.7\n").toString("base64")}`,
        "seedream",
      ),
    ).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("downloads loopback references as normalized image data URIs", async () => {
    const png = await sharp({
      create: { width: 2, height: 2, channels: 3, background: "blue" },
    })
      .png()
      .toBuffer();
    const originalFetch = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(png)),
    );
    try {
      await expect(
        normalizeSeedreamInputImage("http://127.0.0.1/image", "seedream"),
      ).resolves.toBe(`data:image/png;base64,${png.toString("base64")}`);
      await expect(
        normalizeSeedreamInputImage("http://localhost/image", "seedream"),
      ).resolves.toBe(`data:image/png;base64,${png.toString("base64")}`);
    } finally {
      vi.stubGlobal("fetch", originalFetch);
    }
  });

  it("accepts ten Seedream references, rejects eleven and unsupported options", async () => {
    const provider = openAIImageProviderFixture(
      fetchMock,
      {
        models: [
          {
            id: "seedream-v5.5",
            protocol: "openai-image",
            displayName: "Seedream",
            description: "",
          },
        ],
      },
      "https://relay.example",
      "key",
    );
    const image = "data:image/png;base64,aW1hZ2U=";
    expect(() =>
      provider.validateParams({
        model: "seedream-v5.5",
        prompt: "Edit",
        inputImages: Array(10).fill(image),
      }),
    ).not.toThrow();
    const unsupportedOptions: Partial<ImageGenerateParams>[] = [
      { inputImages: Array(11).fill(image) },
      { background: "transparent", outputFormat: "jpg" },
      { outputFormat: "webp" },
      { outputFormat: "gif" },
      { outputFormat: "svg" },
      { resolution: "4k" },
      { outputCompression: 80 },
      { complexity: "low" },
      { inputFidelity: "high" },
      { editMask: Buffer.from("mask"), inputImages: [image] },
    ];
    for (const options of unsupportedOptions) {
      expect(() =>
        provider.validateParams({
          model: "seedream-v5.5",
          prompt: "Edit",
          ...options,
        }),
      ).toThrow();
    }
  });

  it("uses PNG for transparent Seedream output and rejects unsupported options", async () => {
    fetchMock.mockResolvedValue(
      Response.json({ data: [{ url: "https://cdn.example/seedream.png" }] }),
    );
    const provider = openAIImageProviderFixture(
      fetchMock,
      {
        models: [
          {
            id: "seedream-v5.5",
            protocol: "openai-image",
            displayName: "Seedream",
            description: "",
          },
        ],
      },
      "https://relay.example",
      "key",
    );
    await provider.generate({
      model: "seedream-v5.5",
      prompt: "A transparent icon",
      background: "transparent",
      resolution: "auto",
    });
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual(
      expect.objectContaining({ output_format: "png" }),
    );
    expect(() =>
      provider.validateParams({
        model: "seedream-v5.5",
        prompt: "x",
        quality: "high",
      }),
    ).toThrowError(expect.objectContaining({ code: "unsupported_option" }));
    expect(() =>
      provider.validateParams({
        model: "seedream-v5.5",
        prompt: "x",
        moderation: "low",
      }),
    ).toThrowError(expect.objectContaining({ code: "unsupported_option" }));
  });

  it("removes image input capability from non-images protocols", () => {
    const provider = new OpenAIImageProvider("key", undefined, {
      fetch: fetchMock,
      models: [
        {
          id: "seedream-v5.5",
          protocol: "responses",
          displayName: "Seedream",
          description: "",
        },
      ],
    });
    expect(provider.models[0]?.imageCapabilities).toMatchObject({
      inputModes: ["text-to-image"],
      maxInputImages: 0,
    });
  });

  it.each(["responses", "chat-completions"] as const)(
    "rejects Seedream reference images on %s connections",
    async (protocol) => {
      const provider = new OpenAIImageProvider("key", undefined, {
        fetch: fetchMock,
        models: [
          {
            id: "seedream-v5.5",
            protocol,
            displayName: "Seedream",
            description: "",
          },
        ],
      });
      const params = {
        model: "seedream-v5.5",
        prompt: "Edit",
        inputImages: ["data:image/png;base64,aW1hZ2U="],
      };
      expect(() => provider.validateParams(params)).toThrowError(
        expect.objectContaining({ code: "invalid_input" }),
      );
      await expect(provider.generate(params)).rejects.toMatchObject({
        code: "invalid_input",
      });
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );
});

describe("OpenAI Images layer decomposition", () => {
  const modelId = "relay/images:alias";
  const original = async () => {
    const image = await sharp({
      create: { width: 2, height: 2, channels: 4, background: "red" },
    })
      .png()
      .toBuffer();
    return `data:image/png;base64,${image.toString("base64")}`;
  };
  function provider(
    capabilityModel: string,
    protocol: "openai-image" | "responses" | "chat-completions" | undefined,
    transport: typeof fetch,
  ) {
    return new OpenAIImageProvider(
      "relay-secret-key",
      "https://example.test/v1",
      {
        fetch: transport,
        modelMap: { [modelId]: "alias" },
        models: [
          {
            id: modelId,
            displayName: "Alias",
            description: "",
            model: "alias",
            capabilityModel,
            ...(protocol ? { protocol } : {}),
          },
        ],
      },
    );
  }

  it.each([
    {
      model: "nano-banana-3",
      aspectRatio: undefined,
      resolution: undefined,
      ratio: "auto",
      size: "2K",
    },
    {
      model: "nano-banana-3-8k",
      aspectRatio: "3:4",
      resolution: "4k",
      ratio: "3:4",
      size: "4K",
    },
  ])(
    "edits $model with multipart and parses all returned layers",
    async (fixture) => {
      const image = await original();
      const transport = vi.fn<typeof fetch>(async (url, init) => {
        if (url === "data:,") return new Response("");
        const request = new Request(url, init);
        expect(new URL(request.url).pathname).toBe("/v1/images/edits");
        expect(request.method).toBe("POST");
        const form = await request.formData();
        const file = form.get("image[]") as File;
        expect(file.type).toBe("image/png");
        expect(Buffer.from(await file.arrayBuffer()).toString("base64")).toBe(
          image.split(",")[1],
        );
        expect(form.get("model")).toBe("alias");
        expect(form.get("aspect_ratio")).toBe(fixture.ratio);
        expect(form.get("image_size")).toBe(fixture.size);
        expect(form.get("thinking_level")).toBe("HIGH");
        expect(form.get("prompt")).toEqual(
          expect.stringContaining("exactly 3 separate"),
        );
        expect(form.get("prompt")).toEqual(expect.stringContaining("(2) 人物"));
        expect(form.get("prompt")).toEqual(expect.stringContaining("保持阴影"));
        for (const name of ["size", "background", "output_format", "seed"])
          expect(form.has(name)).toBe(false);
        return Response.json({
          data: [
            { b64_json: " Zm9v\n", z_index: 1 },
            { b64_json: "YmFy", name: "Relay background", z_index: 0 },
            {
              url: "https://fixture.test/layer.png",
              description: "Relay detail",
              z_index: 2,
            },
          ],
        });
      });
      const instance = provider(fixture.model, "openai-image", transport);
      expect(instance.models[0]?.imageCapabilities).toMatchObject({
        layerDecomposition: "prompt-multi-image",
        layerDecompositionOptions: {
          defaultResolution: "2k",
          supportsSeed: false,
        },
      });
      await expect(
        instance.decomposeLayers({
          model: modelId,
          image,
          prompt: "保持阴影",
          layers: ["背景", "人物", "道具"],
          aspectRatio: fixture.aspectRatio,
          resolution: fixture.resolution,
        }),
      ).resolves.toMatchObject([
        {
          name: "Relay background",
          description: "背景",
          b64Json: "YmFy",
          zIndex: 0,
        },
        { name: "图层 1", description: "人物", b64Json: "Zm9v", zIndex: 1 },
        {
          name: "图层 2",
          description: "Relay detail",
          url: "https://fixture.test/layer.png",
          zIndex: 2,
        },
      ]);
      expect(
        transport.mock.calls.filter(([, init]) => init?.method === "POST"),
      ).toHaveLength(1);
    },
  );

  it.each(["responses", "chat-completions"] as const)(
    "strips both Nano Banana 3 decomposition fields from %s",
    async (protocol) => {
      const transport = vi.fn<typeof fetch>();
      const instance = provider("nano-banana-3", protocol, transport);
      expect(instance.models[0]?.imageCapabilities).not.toHaveProperty(
        "layerDecomposition",
      );
      expect(instance.models[0]?.imageCapabilities).not.toHaveProperty(
        "layerDecompositionOptions",
      );
      await expect(
        instance.decomposeLayers({ model: modelId, image: await original() }),
      ).rejects.toMatchObject({ code: "unsupported_option" });
      expect(transport).not.toHaveBeenCalled();
    },
  );

  it("rejects invalid NB3 parameters without contacting the relay", async () => {
    const transport = vi.fn<typeof fetch>();
    const instance = provider("nano-banana-3", "openai-image", transport);
    await expect(
      instance.decomposeLayers({
        model: modelId,
        image: await original(),
        resolution: "8k",
      }),
    ).rejects.toMatchObject({ code: "invalid_input" });
    expect(transport).not.toHaveBeenCalled();
  });

  it("rejects direct NB3 SVG input before contacting the relay", async () => {
    const transport = vi.fn<typeof fetch>();
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>');
    await expect(
      provider("nano-banana-3", "openai-image", transport).decomposeLayers({
        model: modelId,
        image: `data:image/svg+xml;base64,${svg.toString("base64")}`,
      }),
    ).rejects.toMatchObject({ code: "unsupported_input" });
    expect(transport).not.toHaveBeenCalled();
  });

  it("logs NB3 decomposition metadata without any payloads", async () => {
    const transport = vi.fn<typeof fetch>(async () =>
      Response.json({ data: [{ b64_json: "Zm9v" }, { b64_json: "YmFy" }] }),
    );
    const log = vi.spyOn(structuredLogger, "info");
    try {
      await provider(
        "nano-banana-3",
        "openai-image",
        transport,
      ).decomposeLayers({
        model: modelId,
        image: await original(),
        prompt: "private note",
      });
      expect(
        log.mock.calls.filter(([event]) =>
          event.startsWith("openai_layer_decomposition_"),
        ),
      ).toEqual([
        [
          "openai_layer_decomposition_request",
          {
            provider: "openai",
            apiModel: "alias",
            requestedLayers: 4,
            imageSize: "2K",
            aspectRatio: "auto",
            hasNamedLayers: false,
          },
        ],
        [
          "openai_layer_decomposition_response",
          { provider: "openai", apiModel: "alias", returnedLayers: 2 },
        ],
      ]);
    } finally {
      log.mockRestore();
    }
  });

  it("aborts the in-flight multipart request", async () => {
    const controller = new AbortController();
    const reason = new DOMException("fixture cancellation", "AbortError");
    const transport = vi.fn<typeof fetch>(async (url, init) => {
      if (url === "data:,") return new Response("");
      expect(init?.signal).toBeDefined();
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => reject(init.signal?.reason),
          { once: true },
        );
        controller.abort(reason);
      });
    });
    const instance = provider("nano-banana-3", "openai-image", transport);
    await expect(
      instance.decomposeLayers({
        model: modelId,
        image: await original(),
        signal: controller.signal,
      }),
    ).rejects.toBe(reason);
    expect(transport.mock.lastCall?.[1]?.signal?.aborted).toBe(true);
  });
  it.each([
    [
      "doubao-seedream-5-5",
      { layer_decomposition: true, output_format: "png" },
    ],
    [
      "seedream-v5.5/layer-decomposition",
      { size: "2k", response_format: "url", output_format: "png" },
    ],
  ])(
    "uses the decomposition wire contract and optional prompt for %s",
    async (capabilityModel, expected) => {
      const image = await original();
      const transport = vi.fn(
        async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
          const request = new Request(url, init);
          expect(new URL(request.url).pathname).toBe("/v1/images/generations");
          return Response.json({
            data: [
              { b64_json: " Zm\n9v\t", z_index: 2 },
              { b64_json: "YmFy", z_index: 0 },
            ],
          });
        },
      );
      const instance = provider(capabilityModel, "openai-image", transport);
      for (const [prompt, wirePrompt] of [
        [undefined, "Decompose the image into separate transparent layers."],
        ["  ", "Decompose the image into separate transparent layers."],
        ["  只拆出人物和背景  ", "只拆出人物和背景"],
      ] as const) {
        const layers = await instance.decomposeLayers({
          model: modelId,
          image,
          prompt,
        });
        expect(layers.map((layer) => layer.zIndex)).toEqual([0, 2]);
        expect(layers.map((layer) => layer.b64Json)).toEqual(["YmFy", "Zm9v"]);
        const [url, init] = transport.mock.lastCall ?? [];
        if (!url) throw new Error("Missing provider request");
        expect(await new Request(url, init).json()).toEqual({
          model: "alias",
          image,
          prompt: wirePrompt,
          ...expected,
        });
      }
      expect(transport).toHaveBeenCalledTimes(3);
    },
  );

  it.each(["responses", "chat-completions", undefined] as const)(
    "rejects protocol %s without a request",
    async (protocol) => {
      const transport = vi.fn<typeof fetch>();
      const instance = provider("doubao-seedream-5-5", protocol, transport);
      expect(
        instance.models[0]?.imageCapabilities?.layerDecomposition,
      ).toBeUndefined();
      await expect(
        instance.decomposeLayers({ model: modelId, image: await original() }),
      ).rejects.toMatchObject({ code: "unsupported_option" });
      expect(transport).not.toHaveBeenCalled();
    },
  );

  it("reports the deepest network cause with credentials and URLs redacted", async () => {
    const url = "https://example.test/private?token=signed";
    const transport = vi.fn(async () => {
      throw new TypeError("fetch failed", {
        cause: Object.assign(
          new Error(
            `Socket disconnected at ${url} (Authorization: Bearer private-token, credential relay-secret-key)`,
          ),
          { code: "ECONNRESET" },
        ),
      });
    });
    await expect(
      provider(
        "seedream-v5.5/layer-decomposition",
        "openai-image",
        transport,
      ).decomposeLayers({ model: modelId, image: await original() }),
    ).rejects.toMatchObject({
      code: "api_error",
      message:
        "OpenAI image API error: Connection error. (ECONNRESET: Socket disconnected at [redacted-url] (Authorization: [redacted], credential [redacted]))",
    });
  });

  it.each(["doubao-seedream-5-5", "nano-banana-3"])(
    "rejects a silent single-image response for %s",
    async (model) => {
      const transport = vi.fn(async () =>
        Response.json({ data: [{ b64_json: "Zm9v" }] }),
      );
      await expect(
        provider(model, "openai-image", transport).decomposeLayers({
          model: modelId,
          image: await original(),
        }),
      ).rejects.toMatchObject({
        code: "invalid_output",
        message: "模型仅返回 1 张图，请确认接口支持拆图层。",
      });
    },
  );

  it.each([
    "nano-banana-3",
    "doubao-seedream-5-5",
    "seedream-v5.5/layer-decomposition",
  ])("rejects a whitespace-only layer without a URL for %s", async (model) => {
    const transport = vi.fn<typeof fetch>(async () =>
      Response.json({ data: [{ b64_json: "Zm9v" }, { b64_json: " \t\n " }] }),
    );
    await expect(
      provider(model, "openai-image", transport).decomposeLayers({
        model: modelId,
        image: await original(),
      }),
    ).rejects.toMatchObject({
      code: "invalid_output",
      message: "模型返回的图层缺少有效图片。",
    });
  });

  it("redacts proxy and WebSocket URLs from aggregate connection errors", async () => {
    const transport = vi.fn(async () => {
      throw new TypeError("fetch failed", {
        cause: new AggregateError([
          new Error(
            "Connect via SOCKS://u:p@proxy.test socks5://u:p@proxy.test ws://socket.test wss://socket.test",
          ),
          new Error("Another connection failed"),
        ]),
      });
    });
    await expect(
      provider(
        "seedream-v5.5/layer-decomposition",
        "openai-image",
        transport,
      ).decomposeLayers({ model: modelId, image: await original() }),
    ).rejects.toMatchObject({
      code: "api_error",
      message:
        "OpenAI image API error: Connection error. (Connect via [redacted-url] [redacted-url] [redacted-url] [redacted-url])",
    });
  });
});
