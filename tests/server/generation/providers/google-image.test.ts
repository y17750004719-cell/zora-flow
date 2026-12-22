import type { Part } from "@google/genai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { buildRegionEditGenerateParams } from "../../../../apps/server/src/features/jobs/region-edit-request.js";
import { GoogleImageProvider } from "../../../../apps/server/src/generation/providers/google-image.js";

const referencePng =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGM4AQAAygDJmcpdfgAAAABJRU5ErkJggg==";
const markedPng =
  "iVBORw0KGgoAAAANSUhEUgAAABAAAAAJCAAAAAAeQfPuAAAAD0lEQVR4nGM4gQYYBokAAKDIcIGJzF8gAAAAAElFTkSuQmCC";

describe("GoogleImageProvider", () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ["nano-banana-2.1", "4:1", "4K"],
    ["gemini-3.1-flash-image-preview", "4:1", "4K"],
    ["gemini-3-pro-image-preview", "21:9", "4K"],
    ["gemini-2.5-flash-image", "21:9", undefined],
  ])(
    "sends two references with model-specific sizing for %s",
    async (model, aspectRatio, imageSize) => {
      const id = `change2pro/image-gemini:${model}`;
      fetchMock.mockResolvedValue(
        Response.json({
          candidates: [
            {
              content: {
                parts: [
                  { inlineData: { data: "aW1hZ2U=", mimeType: "image/png" } },
                ],
              },
            },
          ],
        }),
      );
      const provider = new GoogleImageProvider("fixture", {
        name: "change2pro/image-gemini",
        baseUrl: "https://relay.test",
        models: [
          {
            id,
            model,
            protocol: "gemini",
            displayName: model,
            description: "",
          },
        ],
        modelMap: { [id]: model },
      });
      const caps = provider.models[0]?.imageCapabilities;
      expect(caps?.inputModes).toContain("image-to-image");
      expect(caps?.requestFields).toContain("contents");
      await provider.generate(
        await buildRegionEditGenerateParams(
          { model: id, prompt: "Remove the circle" },
          {
            width: 2560,
            height: 640,
            original: `data:image/png;base64,${referencePng}`,
            marked: `data:image/png;base64,${markedPng}`,
            selection: Buffer.alloc(4),
          },
          caps,
        ),
      );
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls.at(0) ?? [];
      expect(String(url)).toContain(`/v1beta/models/${model}:generateContent`);
      const body = JSON.parse(String(init?.body));
      expect(body.generationConfig.imageConfig.aspectRatio).toBe(aspectRatio);
      expect(body.generationConfig.imageConfig.imageSize).toBe(imageSize);
      expect(body.contents[0].parts).toEqual([
        { text: "Remove the circle" },
        { inlineData: { data: referencePng, mimeType: "image/png" } },
        { inlineData: { data: markedPng, mimeType: "image/png" } },
      ]);
    },
  );

  it.each([
    [
      undefined,
      undefined,
      undefined,
      { aspectRatio: "1:8", imageSize: "1K" },
      "MEDIUM",
    ],
    ["8k", undefined, "high", { aspectRatio: "1:8", imageSize: "8K" }, "HIGH"],
    ["8k", "provider", undefined, { imageSize: "8K" }, "MEDIUM"],
    ["auto", "provider", "minimal", undefined, "MINIMAL"],
  ] as const)(
    "sends Nano Banana 3 resolution %s and framing %s through generateContent",
    async (resolution, aspectRatioMode, thinkingLevel, imageConfig, level) => {
      const model = "change2pro/gemini:vendor-nano";
      const provider = new GoogleImageProvider("fixture", {
        name: "change2pro/gemini",
        baseUrl: "https://relay.test",
        modelMap: { [model]: "vendor-nano" },
        models: [
          {
            id: model,
            capabilityModel: "nano-banana-3",
            protocol: "gemini",
            displayName: model,
            description: "",
          },
        ],
      });
      expect(provider.models[0]?.imageCapabilities).toMatchObject({
        providerAspectRatio: "omit",
        requestFields: [
          "contents",
          "aspectRatio",
          "imageSize",
          "thinkingLevel",
          "background",
          "task",
        ],
        outputFormats: ["png", "svg"],
        backgrounds: ["auto", "opaque", "transparent"],
        svg: {
          modes: ["text-to-image", "image-to-image"],
          reasoningEfforts: [],
        },
        nativeUpscale: true,
        maxInputImages: 14,
      });
      fetchMock.mockResolvedValue(
        Response.json({
          candidates: [
            {
              content: {
                parts: [
                  { inlineData: { data: "aW1hZ2U=", mimeType: "image/png" } },
                ],
              },
            },
          ],
        }),
      );
      const parts = Array.from({ length: 14 }, (_, index) => ({
        inlineData: {
          data: index === 0 ? referencePng : markedPng,
          mimeType: "image/png",
        },
      }));
      const params = {
        model,
        resolution,
        aspectRatioMode,
        thinkingLevel,
        prompt: "A landscape",
        ...(aspectRatioMode ? {} : { aspectRatio: "1:8" }),
        inputImages: parts.map(
          ({ inlineData: { data } }) => `data:image/png;base64,${data}`,
        ),
      };
      const output = await provider.generate(params);
      if (resolution === "8k" && !aspectRatioMode)
        expect(output).toMatchObject({ width: 2816, height: 22528 });
      const [url, init] = fetchMock.mock.calls[0] ?? [];
      expect(String(url)).toBe(
        "https://relay.test/v1beta/models/vendor-nano:generateContent",
      );
      const body = JSON.parse(String(init?.body));
      expect(body.contents).toEqual([
        { role: "user", parts: [{ text: params.prompt }, ...parts] },
      ]);
      expect(body.generationConfig).toEqual({
        responseModalities: ["IMAGE"],
        thinkingConfig: { thinkingLevel: level },
        ...(imageConfig ? { imageConfig } : {}),
      });
      await expect(
        provider.generate({ ...params, quality: "high" }),
      ).rejects.toMatchObject({
        code: "unsupported_option",
      });
      await expect(
        provider.generate({
          ...params,
          inputImages: [...params.inputImages, "data:image/png;base64,bmV3"],
        }),
      ).rejects.toMatchObject({
        code: "unsupported_option",
        message: expect.stringContaining("at most 14 reference image(s)"),
      });
      expect(fetchMock).toHaveBeenCalledOnce();
    },
  );

  const relay = "relay/image-gemini";
  const model = `${relay}:vendor-nano`;
  const relayProvider = (
    capabilityModel = "nano-banana-3",
    name = relay,
    baseUrl = "https://relay.test",
  ) =>
    new GoogleImageProvider("fixture", {
      name,
      baseUrl,
      modelMap: { [model]: "vendor-nano" },
      models: [
        { id: model, capabilityModel, displayName: model, description: "" },
      ],
    });
  const png = { inlineData: { data: "aW1hZ2U=", mimeType: "image/png" } };
  const svgSource =
    '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0"/></svg>';
  const svg = {
    inlineData: {
      data: Buffer.from(svgSource).toString("base64"),
      mimeType: "image/svg+xml",
    },
  };
  const reply = (...parts: Part[]) =>
    fetchMock.mockResolvedValueOnce(
      Response.json({ candidates: [{ content: { parts } }] }),
    );

  describe("prompt-based layer decomposition", () => {
    const input = { model, image: `data:image/png;base64,${referencePng}` };
    const layer = { inlineData: { data: referencePng, mimeType: "image/png" } };

    it.each([
      ["/v1", ""],
      ["/v1beta", ""],
      ["/proxy/v1beta/", "/proxy"],
    ])(
      "normalizes the Gemini image endpoint %s and preserves 404 on decomposition",
      async (suffix, prefix) => {
        fetchMock.mockImplementation(async () =>
          Response.json(
            { error: { code: 404, message: "fixture", status: "NOT_FOUND" } },
            { status: 404 },
          ),
        );
        const provider = relayProvider(
          "nano-banana-3",
          relay,
          `https://relay.test${suffix}`,
        );
        await expect(
          provider.generate({ model, prompt: "fixture" }),
        ).rejects.toMatchObject({ statusCode: 404 });
        await expect(provider.decomposeLayers(input)).rejects.toMatchObject({
          statusCode: 404,
          cause: expect.any(Error),
          message: expect.stringContaining("不会扣费"),
        });
        expect(fetchMock).toHaveBeenCalledTimes(2);
        for (const [url] of fetchMock.mock.calls)
          expect(String(url)).toContain(
            `https://relay.test${prefix}/v1beta/models/`,
          );
      },
    );

    it("omits the default aspect ratio, requests 4 layers at 2K and keeps all final raster parts", async () => {
      reply(
        { ...layer, thought: true },
        { text: "summary" },
        svg,
        { inlineData: { data: "YXVk", mimeType: "audio/wav" } },
        layer,
        { inlineData: { data: `\n${markedPng}\n`, mimeType: "image/png" } },
        layer,
        layer,
      );
      const actual = await relayProvider().decomposeLayers(input);
      expect(actual).toEqual(
        [referencePng, markedPng, referencePng, referencePng].map(
          (b64Json, zIndex) => ({
            b64Json,
            zIndex,
            name: zIndex === 0 ? "背景层" : `图层 ${zIndex}`,
            description: undefined,
          }),
        ),
      );
      const [url, init] = fetchMock.mock.lastCall ?? [];
      expect(String(url)).toBe(
        "https://relay.test/v1beta/models/vendor-nano:generateContent",
      );
      expect(JSON.parse(String(init?.body))).toEqual({
        contents: [
          {
            role: "user",
            parts: [
              layer,
              { text: expect.stringContaining("exactly 4 separate") },
            ],
          },
        ],
        generationConfig: {
          responseModalities: ["IMAGE"],
          imageConfig: { imageSize: "2K" },
          thinkingConfig: { thinkingLevel: "HIGH" },
        },
      });
    });

    it("uses named layers, fixed framing and additional instructions", async () => {
      reply(layer, layer, layer);
      const descriptions = ["背景", "主体", "标题"];
      const actual = await relayProvider().decomposeLayers({
        ...input,
        numLayers: 3,
        layers: descriptions,
        resolution: "4k",
        aspectRatio: "3:4",
        prompt: "保留阴影",
      });
      expect(actual.map(({ description }) => description)).toEqual(
        descriptions,
      );
      const body = JSON.parse(String(fetchMock.mock.lastCall?.[1]?.body));
      expect(body.generationConfig.imageConfig).toEqual({
        aspectRatio: "3:4",
        imageSize: "4K",
      });
      const prompt = body.contents[0].parts[1].text;
      expect(prompt).toContain("EXACT original pixel coordinates and scale");
      expect(prompt).toContain(
        "(1) 背景 (clean, fully inpainted opaque background)",
      );
      expect(prompt).toContain("(2) 主体");
      expect(prompt).toContain("(3) 标题");
      expect(prompt).toContain(
        "Additional decomposition instructions: 保留阴影",
      );
    });

    it.each([
      [0, "no_output", "拆图层未返回任何图层数据。"],
      [1, "invalid_output", "模型仅返回 1 张图，请确认接口支持拆图层。"],
      [51, "invalid_output", "模型返回的图层数量超过上限。"],
    ])(
      "rejects a response containing %s images",
      async (count, code, message) => {
        reply(...Array.from({ length: count }, () => layer));
        await expect(
          relayProvider().decomposeLayers(input),
        ).rejects.toMatchObject({ code, message });
      },
    );

    it("rejects a safety-blocked result", async () => {
      fetchMock.mockResolvedValueOnce(
        Response.json({
          candidates: [
            {
              finishReason: "IMAGE_SAFETY",
              content: { parts: [layer, layer] },
            },
          ],
        }),
      );
      await expect(
        relayProvider().decomposeLayers(input),
      ).rejects.toMatchObject({ code: "safety_filter" });
    });

    it.each([
      { seed: 0 },
      { resolution: "8k" },
      { layers: ["x".repeat(501), "人物", "道具"] },
      { numLayers: 4, layers: ["背景", "人物", "道具"] },
      { image: "" },
    ])(
      "rejects invalid decomposition parameters before the request",
      async (options) => {
        await expect(
          relayProvider().decomposeLayers({ ...input, ...options }),
        ).rejects.toMatchObject({ code: "invalid_input" });
        expect(fetchMock).not.toHaveBeenCalled();
      },
    );

    it("rejects unsupported source media and models without making a request", async () => {
      await expect(
        relayProvider().decomposeLayers({
          ...input,
          image: `data:image/svg+xml;base64,${svg.inlineData.data}`,
        }),
      ).rejects.toMatchObject({ code: "unsupported_input" });
      await expect(
        relayProvider("nano-banana-2.1").decomposeLayers(input),
      ).rejects.toMatchObject({ code: "unsupported_option" });
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("cancels generateContent and preserves the caller's abort reason", async () => {
      const controller = new AbortController();
      const reason = new DOMException("fixture cancellation", "AbortError");
      fetchMock.mockImplementationOnce(async (_url, init) => {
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
      await expect(
        relayProvider().decomposeLayers({
          ...input,
          signal: controller.signal,
        }),
      ).rejects.toBe(reason);
      expect(fetchMock.mock.lastCall?.[1]?.signal?.aborted).toBe(true);
    });
  });
  const requestBody = () =>
    JSON.parse(String(fetchMock.mock.lastCall?.[1]?.body));

  it.each([
    "gemini-nano-banana-3-2k",
    "gemini-nano-banana-3-4k",
    "gemini-nano-banana-3-8k",
  ])(
    "publishes and uses the full Nano Banana 3 Gemini profile for %s",
    async (native) => {
      const id = `${relay}:${native}`;
      const provider = new GoogleImageProvider("fixture", {
        name: relay,
        baseUrl: "https://relay.test",
        modelMap: { [id]: native },
        models: [{ id, protocol: "gemini", displayName: id, description: "" }],
      });
      const caps = provider.models[0]?.imageCapabilities;
      expect(caps).toMatchObject({
        resolutions: ["1k", "2k", "4k", "8k", "auto"],
        thinkingLevels: ["minimal", "medium", "high"],
        defaultThinkingLevel: "medium",
        backgrounds: ["auto", "opaque", "transparent"],
        outputFormats: ["png", "svg"],
        svg: { modes: ["text-to-image", "image-to-image"] },
        nativeUpscale: true,
        maxInputImages: 14,
      });
      expect(caps?.aspectRatios).toHaveLength(14);
      reply(png);
      await provider.generate({
        model: id,
        prompt: "An icon",
        aspectRatio: "1:8",
        resolution: "8k",
        thinkingLevel: "high",
        background: "transparent",
      });
      expect(String(fetchMock.mock.lastCall?.[0])).toBe(
        `https://relay.test/v1beta/models/${native}:generateContent`,
      );
      expect(requestBody().generationConfig).toEqual({
        responseModalities: ["IMAGE"],
        imageConfig: {
          aspectRatio: "1:8",
          imageSize: "8K",
          background: "TRANSPARENT",
        },
        thinkingConfig: { thinkingLevel: "HIGH" },
      });
    },
  );

  it.each(["auto", "opaque", "transparent"] as const)(
    "deep-merges background=%s into the serialized Gemini imageConfig",
    async (background) => {
      reply({ ...png, thought: true }, svg, png);
      const result = await relayProvider().generate({
        model,
        prompt: "A landscape",
        aspectRatio: "16:9",
        resolution: "2k",
        thinkingLevel: "high",
        background,
      });
      expect(result.url).toBe("data:image/png;base64,aW1hZ2U=");
      expect(requestBody().generationConfig).toEqual({
        responseModalities: ["IMAGE"],
        imageConfig: {
          aspectRatio: "16:9",
          imageSize: "2K",
          background: background.toUpperCase(),
        },
        thinkingConfig: { thinkingLevel: "HIGH" },
      });
    },
  );

  it.each(["opaque", "auto"] as const)(
    "selects the SVG after the raster preview and omits %s background",
    async (background) => {
      reply({ ...svg, thought: true }, png, svg);
      const result = await relayProvider().generate({
        model,
        prompt: "A landscape",
        outputFormat: "svg",
        background,
        aspectRatio: "3:2",
        resolution: "2k",
      });
      expect(result.url).toBe(
        `data:image/svg+xml;base64,${svg.inlineData.data}`,
      );
      expect(requestBody().generationConfig).toEqual({
        responseModalities: ["TEXT", "IMAGE"],
        imageConfig: {
          aspectRatio: "3:2",
          imageSize: "2K",
          task: "SVG_LAYERING",
        },
        thinkingConfig: { thinkingLevel: "MEDIUM" },
      });
    },
  );

  it("cleans fenced SVG text and omits the SDK image size for auto", async () => {
    reply(png, {
      text: '```xml\n<?xml version="1.0"?>\n<svg><script/><rect width="2"/></svg>\n```',
    });
    const result = await relayProvider().generate({
      model,
      prompt: "A rectangle",
      outputFormat: "svg",
      resolution: "auto",
      aspectRatioMode: "provider",
    });
    expect(
      Buffer.from(result.url.split(",")[1] ?? "", "base64").toString(),
    ).toBe('<svg xmlns="http://www.w3.org/2000/svg"><rect width="2"/></svg>');
    expect(requestBody().generationConfig.imageConfig).toEqual({
      task: "SVG_LAYERING",
    });
  });

  it.each(
    [
      [png],
      [png, { ...svg, thought: true }],
      [png, { text: "SVG example: <svg><rect/></svg>" }],
    ].map((parts) => ({ parts })),
  )("rejects SVG responses without a usable SVG part", async ({ parts }) => {
    reply(...parts);
    await expect(
      relayProvider().generate({
        model,
        prompt: "An icon",
        outputFormat: "svg",
      }),
    ).rejects.toMatchObject({ code: "invalid_output" });
  });

  it("rejects SVG combined with transparent background before requesting", async () => {
    await expect(
      relayProvider().generate({
        model,
        prompt: "An icon",
        outputFormat: "svg",
        background: "transparent",
      }),
    ).rejects.toMatchObject({ code: "unsupported_option" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends a pure-image UPSCALE request and cleans MIME parameters", async () => {
    reply({
      inlineData: { data: referencePng, mimeType: "IMAGE/PNG; charset=utf-8" },
    });
    const result = await relayProvider().generate({
      model,
      prompt: "Upscale",
      task: "upscale",
      aspectRatio: "16:9",
      thinkingLevel: "high",
      resolution: "4k",
      inputImages: [`data:image/png;charset=utf-8;base64,${referencePng}`],
    });
    expect(result).toMatchObject({
      mimeType: "image/png",
      url: `data:image/png;base64,${referencePng}`,
    });
    expect(requestBody()).toEqual({
      contents: [
        {
          role: "user",
          parts: [
            { inlineData: { data: referencePng, mimeType: "image/png" } },
          ],
        },
      ],
      generationConfig: {
        responseModalities: ["IMAGE"],
        imageConfig: { imageSize: "4K", task: "UPSCALE" },
      },
    });
  });

  it.each([
    ["text/xml", Buffer.from("<svg/>").toString("base64")],
    ["application/octet-stream", referencePng],
    [
      "image/png",
      Buffer.from('<?xml version="1.0"?><svg/>').toString("base64"),
    ],
    ["image/jpeg", referencePng],
  ])(
    "rejects unsupported or mismatched reference MIME %s before requesting",
    async (mime, data) => {
      await expect(
        relayProvider().generate({
          model,
          prompt: "Edit",
          inputImages: [`data:${mime};base64,${data}`],
        }),
      ).rejects.toMatchObject({ code: "unsupported_input" });
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it("forwards cancellation to the reference download before Gemini is called", async () => {
    const controller = new AbortController();
    const reason = new Error("cancel reference");
    fetchMock.mockImplementationOnce((_url, init) => {
      expect(init?.signal).toBe(controller.signal);
      return new Promise((_resolve, reject) => {
        controller.signal.addEventListener(
          "abort",
          () => reject(controller.signal.reason),
          { once: true },
        );
        controller.abort(reason);
      });
    });
    await expect(
      relayProvider().generate({
        model,
        prompt: "Edit",
        inputImages: ["https://assets.test/reference.png"],
        signal: controller.signal,
      }),
    ).rejects.toBe(reason);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("validates native UPSCALE count and refuses parameterized SVG reference images", async () => {
    const provider = relayProvider();
    for (const count of [0, 15]) {
      await expect(
        provider.generate({
          model,
          prompt: "Upscale",
          task: "upscale",
          resolution: "4k",
          inputImages: Array.from(
            { length: count },
            () => "data:image/png;base64,aW1hZ2U=",
          ),
        }),
      ).rejects.toMatchObject({ code: "invalid_input" });
    }
    fetchMock.mockResolvedValueOnce(
      new Response("<svg/>", {
        headers: { "Content-Type": "image/svg+xml; charset=utf-8" },
      }),
    );
    await expect(
      provider.generate({
        model,
        prompt: "Edit",
        inputImages: ["https://assets.test/reference"],
      }),
    ).rejects.toMatchObject({ code: "unsupported_input" });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("cancels the serialized fetch and retains the caller's abort reason", async () => {
    const controller = new AbortController();
    const reason = new DOMException("fixture cancellation", "AbortError");
    fetchMock.mockImplementationOnce(async (_url, init) => {
      const signal = init?.signal;
      expect(signal).toBeDefined();
      return new Promise((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        });
        controller.abort(reason);
      });
    });
    await expect(
      relayProvider().generate({
        model,
        prompt: "A landscape",
        signal: controller.signal,
      }),
    ).rejects.toBe(reason);
    expect(fetchMock.mock.lastCall?.[1]?.signal?.aborted).toBe(true);
  });

  it.each([
    ["gemini-2.5-flash-image", relay],
    ["gemini-3.1-flash-image-preview", relay],
    ["gemini-nano-banana-2.1", relay],
  ])("keeps extensions disabled on %s via %s", async (native, name) => {
    const provider = relayProvider(native, name);
    expect(provider.models[0]?.imageCapabilities).toMatchObject({
      outputFormats: ["png"],
    });
    expect(
      provider.models[0]?.imageCapabilities?.nativeUpscale,
    ).toBeUndefined();
    for (const options of [
      { background: "transparent" },
      { outputFormat: "svg" },
      { task: "upscale" },
    ] as const) {
      await expect(
        provider.generate({ model, prompt: "An icon", ...options }),
      ).rejects.toMatchObject({ code: "unsupported_option" });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("publishes native Gemini image capabilities for configured models", () => {
    const provider = new GoogleImageProvider("key", {
      name: "relay",
      models: [
        {
          id: "relay:nano-banana-2.1",
          model: "nano-banana-2.1",
          displayName: "Nano Banana 2.1",
          description: "",
        },
        {
          id: "relay:nano-banana-2",
          model: "gemini-3.1-flash-image",
          displayName: "Nano Banana 2",
          description: "",
        },
      ],
      modelMap: {
        "relay:nano-banana-2.1": "nano-banana-2.1",
        "relay:nano-banana-2": "gemini-3.1-flash-image",
      },
    });

    expect(provider.models[0]).toMatchObject({
      protocol: "gemini",
      imageCapabilities: {
        outputFormats: ["png"],
        qualities: [],
        resolutions: ["1k", "2k", "4k", "auto"],
        defaultResolution: "1k",
        requestFields: ["aspectRatio", "imageSize", "thinkingLevel"],
        inputModes: ["text-to-image", "image-to-image"],
        maxInputImages: 14,
        maxOutputs: 1,
        thinkingLevels: ["minimal", "medium", "high"],
        defaultThinkingLevel: "medium",
      },
    });
    expect(provider.models[1]).toMatchObject({
      imageCapabilities: {
        resolutions: ["0.5k", "1k", "2k", "4k", "auto"],
        requestFields: ["aspectRatio", "imageSize", "thinkingLevel"],
        thinkingLevels: ["minimal", "high"],
        defaultThinkingLevel: "minimal",
      },
    });
  });

  const nanoSizes = [
    ["1k", "1K"],
    ["2k", "2K"],
    ["4k", "4K"],
    ["auto", undefined],
    [undefined, undefined],
  ] as const;
  const nanoModels = [
    {
      capabilityModel: "nano-banana-2.1",
      defaultSize: "1K",
      thinkingLevel: "medium",
    },
    {
      capabilityModel: "nano-banana-pro",
      defaultSize: "2K",
      thinkingLevel: undefined,
    },
  ] as const;
  const nanoCases = nanoModels.flatMap((model) =>
    nanoSizes.map(([resolution, imageSize]) => ({
      ...model,
      resolution,
      imageSize: resolution === undefined ? model.defaultSize : imageSize,
    })),
  );

  it.each(nanoCases)(
    "sends $capabilityModel resolution $resolution through Gemini generateContent",
    async ({ capabilityModel, resolution, imageSize, thinkingLevel }) => {
      fetchMock.mockResolvedValue(
        Response.json({
          candidates: [
            {
              content: {
                parts: [
                  { inlineData: { mimeType: "image/png", data: "aW1hZ2U=" } },
                ],
              },
            },
          ],
        }),
      );

      const provider = new GoogleImageProvider("key", {
        name: "change2pro/image-gemini",
        baseUrl: "https://relay.test",
        models: [
          {
            id: "change2pro/image-gemini:vendor-nano",
            model: "vendor-nano",
            capabilityModel,
            displayName: capabilityModel,
            description: "",
          },
        ],
        modelMap: {
          "change2pro/image-gemini:vendor-nano": "vendor-nano",
        },
      });
      const result = await provider.generate({
        model: "change2pro/image-gemini:vendor-nano",
        prompt: "A paper-cut landscape",
        aspectRatio: "3:2",
        ...(resolution ? { resolution } : {}),
        ...(thinkingLevel ? { thinkingLevel } : {}),
      });

      const call = fetchMock.mock.calls[0];
      if (!call) throw new Error("Expected a Gemini generateContent request");
      const [url, init] = call;
      const body = await new Request(url, init).json();
      expect(String(url)).toContain(
        "/v1beta/models/vendor-nano:generateContent",
      );
      expect(String(url)).not.toContain("/interactions");
      expect(body).toMatchObject({
        contents: [{ role: "user" }],
        generationConfig: {
          responseModalities: ["IMAGE"],
          imageConfig: { aspectRatio: "3:2" },
        },
      });
      if (thinkingLevel)
        expect(body).toHaveProperty(
          "generationConfig.thinkingConfig.thinkingLevel",
          "MEDIUM",
        );
      else expect(body).not.toHaveProperty("generationConfig.thinkingConfig");
      const sizePath = "generationConfig.imageConfig.imageSize";
      if (imageSize) expect(body).toHaveProperty(sizePath, imageSize);
      else expect(body).not.toHaveProperty(sizePath);
      expect(result.url).toBe("data:image/png;base64,aW1hZ2U=");
    },
  );

  it("sends Gemini 3.1 small images and native extreme ratios exactly", async () => {
    fetchMock.mockResolvedValue(
      Response.json({
        candidates: [
          {
            content: {
              parts: [
                { inlineData: { mimeType: "image/png", data: "aW1hZ2U=" } },
              ],
            },
          },
        ],
      }),
    );
    const result = await new GoogleImageProvider("key", {
      name: "relay",
      models: [],
      modelMap: { alias: "gemini-3.1-flash-image" },
    }).generate({
      model: "alias",
      prompt: "A banner",
      aspectRatio: "1:8",
      resolution: "0.5k",
      thinkingLevel: "high",
    });
    const call = fetchMock.mock.calls[0];
    if (!call) throw new Error("Expected a generation request");
    const [url, init] = call;
    const body = await new Request(url, init).json();
    expect(body).toMatchObject({
      generationConfig: {
        imageConfig: {
          aspectRatio: "1:8",
          imageSize: "512",
        },
        thinkingConfig: { thinkingLevel: "HIGH" },
      },
    });
    expect(result).toMatchObject({ width: 192, height: 1536 });
  });

  it("does not send imageSize to Gemini 2.5 and rejects incompatible explicit parameters before requesting", async () => {
    fetchMock.mockResolvedValue(
      Response.json({
        candidates: [
          {
            content: {
              parts: [
                { inlineData: { mimeType: "image/png", data: "aW1hZ2U=" } },
              ],
            },
          },
        ],
      }),
    );
    const provider = new GoogleImageProvider("key", {
      name: "relay",
      models: [],
      modelMap: { alias: "gemini-2.5-flash-image" },
    });
    await provider.generate({
      model: "alias",
      prompt: "A cat",
      aspectRatio: "16:9",
    });
    const call = fetchMock.mock.calls[0];
    if (!call) throw new Error("Expected a generation request");
    const [url, init] = call;
    const body = await new Request(url, init).json();
    expect(body).toMatchObject({
      generationConfig: { imageConfig: { aspectRatio: "16:9" } },
    });
    await expect(
      provider.generate({ model: "alias", prompt: "A cat", resolution: "2k" }),
    ).rejects.toThrow("分辨率");
    await expect(
      provider.generate({
        model: "alias",
        prompt: "A cat",
        aspectRatio: "9:21",
      }),
    ).rejects.toThrow("不支持比例");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("uses the configured Gemini gateway with the v1beta API version", async () => {
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  { inlineData: { mimeType: "image/png", data: "aW1hZ2U=" } },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    const provider = new GoogleImageProvider("gemini-image-key", {
      name: "change2pro/image-gemini",
      baseUrl: "https://api.change2pro.com",
      modelMap: { "change2pro/image-gemini:gemini-image": "gemini-image" },
      models: [],
    });
    const result = await provider.generate({
      model: "change2pro/image-gemini:gemini-image",
      prompt: "A cat",
    });

    expect(result.url).toBe("data:image/png;base64,aW1hZ2U=");
    const request = fetchMock.mock.calls[0]?.[0];
    const requestUrl =
      request instanceof Request ? request.url : String(request ?? "");
    expect(requestUrl).toContain(
      "https://api.change2pro.com/v1beta/models/gemini-image:generateContent",
    );
    expect(requestUrl).not.toContain("generativelanguage.googleapis.com");
  });
});
