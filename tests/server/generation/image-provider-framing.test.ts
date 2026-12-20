import { ZhenzhenImageProvider } from "@zora/addon-zhenzhen/server/image-adapter";
import { createImageJobRequestSchema } from "@zora/shared";
import Fastify from "fastify";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadServerEnv } from "../../../apps/server/src/config/env.js";
import {
  fromImageJobPayload,
  prepareCanonicalImageRequest,
  toImageJobPayload,
} from "../../../apps/server/src/generation/image-request-service.js";
import { GoogleImageProvider } from "../../../apps/server/src/generation/providers/google-image.js";
import { OpenAIImageProvider } from "../../../apps/server/src/generation/providers/openai-image.js";
import { registerAllProviders } from "../../../apps/server/src/generation/providers/register-all.js";
import {
  clearProviders,
  type getAvailableImageModels,
  getImageProvider,
  registerImageProvider,
} from "../../../apps/server/src/generation/providers/registry.js";
import { registerImageModelRoutes } from "../../../apps/server/src/http/image-models.js";
import { structuredLogger } from "../../../apps/server/src/utils/structured-logger.js";

const geminiBaseUrl = "https://generativelanguage.googleapis.com";

beforeEach(() => {
  vi.stubEnv("GOOGLE_GEMINI_BASE_URL", undefined);
  vi.stubEnv("GOOGLE_GENAI_USE_VERTEXAI", undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  clearProviders();
  vi.restoreAllMocks();
});

it.each([
  {
    selection: "2:3",
    wireRatio: "2:3",
    data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGM4AQAAygDJ0ZNEpQAAAABJRU5ErkJggg==",
  },
  {
    selection: undefined,
    wireRatio: undefined,
    data: "iVBORw0KGgoAAAANSUhEUgAAABAAAAAJCAAAAABrqSTZAAAAD0lEQVR4nGM4gQcYKjQeACImcIGnclOWAAAAAElFTkSuQmCC",
  },
])(
  "sends the canvas job selection $selection through the canonical Gemini path",
  async ({ selection, wireRatio, data }) => {
    const native = "gemini-3.1-flash-image";
    const model = `canvas-gemini:${native}`;
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({
        candidates: [
          {
            content: {
              parts: [{ inlineData: { data, mimeType: "image/png" } }],
            },
          },
        ],
      }),
    );
    vi.stubEnv("GOOGLE_GEMINI_BASE_URL", "https://provider.test");
    const provider = new GoogleImageProvider("synthetic", {
      name: "canvas-gemini",
      baseUrl: `${geminiBaseUrl}/`,
      modelMap: { [model]: native },
      models: [
        { id: model, model: native, displayName: "Gemini", description: "" },
      ],
    });
    registerImageProvider(provider);
    const queued = canvasImageJob({
      model,
      prompt: "Keep the subject",
      resolution: "2k",
      input_images: [`data:image/png;base64,${data}`],
      ...(selection
        ? { aspect_ratio: selection }
        : { aspect_ratio_mode: "provider" }),
    });
    const prepared = fromImageJobPayload(queued);
    await provider.generate(prepared.params);
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(url)).toBe(
      `${geminiBaseUrl}/v1beta/models/${native}:generateContent`,
    );
    expect(JSON.parse(String(init?.body))).toMatchObject({
      contents: [
        {
          parts: [
            { text: "Keep the subject" },
            { inlineData: { data, mimeType: "image/png" } },
          ],
        },
      ],
      generationConfig: { imageConfig: { imageSize: "2K" } },
    });
    const config = JSON.parse(String(init?.body)).generationConfig.imageConfig;
    if (wireRatio) expect(config.aspectRatio).toBe(wireRatio);
    else expect(config).not.toHaveProperty("aspectRatio");
  },
);

it("uses provider framing for a registered Gemini connection", async () => {
  const native = "gemini-3.1-flash-image";
  const providerName = "relay/images";
  const model = `${providerName}:${native}`;
  const baseUrl = "https://provider.test";
  registerAllProviders(
    loadServerEnv(
      {
        providerConnections: [
          {
            providerId: "relay",
            connectionId: "images",
            protocol: "gemini",
            baseUrl,
            apiKey: "synthetic",
            models: [native],
            capabilities: ["image"],
            enabled: true,
          },
        ],
      },
      {},
    ),
  );
  const app = Fastify();
  await app.register(registerImageModelRoutes);
  try {
    const response = await app.inject("/api/image-models");
    expect(response.statusCode).toBe(200);
    const { models } = response.json<{
      models: ReturnType<typeof getAvailableImageModels>;
    }>();
    const entry = models.find((item) => item.id === model);
    expect(entry?.imageCapabilities?.aspectRatios).toContain("2:3");
    expect(entry?.imageCapabilities?.providerAspectRatio).toBe("omit");
  } finally {
    await app.close();
  }

  const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
    Response.json({
      candidates: [
        {
          content: {
            parts: [
              {
                inlineData: {
                  data: canvasReference.split(",")[1],
                  mimeType: "image/png",
                },
              },
            ],
          },
        },
      ],
    }),
  );
  const prompt = "Keep the subject";
  const provider = getImageProvider(providerName);
  const queued = canvasImageJob({
    model,
    prompt,
    aspect_ratio_mode: "provider",
    resolution: "2k",
  });
  await provider.generate(fromImageJobPayload(queued).params);
  expect(fetchMock).toHaveBeenCalledOnce();
  const [url, init] = fetchMock.mock.calls[0] ?? [];
  expect(String(url)).toBe(
    `${baseUrl}/v1beta/models/${native}:generateContent`,
  );
  expect(JSON.parse(String(init?.body)).generationConfig.imageConfig).toEqual({
    imageSize: "2K",
  });
});

it("omits empty Gemini relay framing and rejects unsupported MIME types", async () => {
  const data = canvasReference.split(",")[1];
  const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
    Response.json({
      candidates: [
        {
          content: { parts: [{ inlineData: { data, mimeType: "image/png" } }] },
        },
      ],
    }),
  );
  const logs = vi.spyOn(structuredLogger, "debug");
  const params = {
    model: "gemini-2.5-flash-image",
    prompt: "private prompt",
    aspectRatioMode: "provider" as const,
    resolution: "auto" as const,
    inputImages: [canvasReference],
  };
  const provider = new GoogleImageProvider("private-credential", {
    name: "relay/gemini",
    baseUrl: "https://relay.test",
    models: [{ id: params.model, displayName: params.model, description: "" }],
  });
  await provider.generate(params);
  expect(fetchMock).toHaveBeenCalledOnce();
  const [url, init] = fetchMock.mock.calls[0] ?? [];
  expect(String(url)).toContain(":generateContent");
  const body = JSON.parse(String(init?.body));
  expect(body.generationConfig).not.toHaveProperty("imageConfig");
  expect(body.contents[0].parts[1]).toEqual({
    inlineData: { data, mimeType: "image/png" },
  });
  expect(logs).toHaveBeenCalledExactlyOnceWith("gemini_image_request", {
    provider: "relay/gemini",
    apiModel: "gemini-2.5-flash-image",
    apiMode: "generateContent",
    aspectRatioMode: "provider",
    hasAspectRatio: false,
    imageSize: null,
    inputImageCount: 1,
  });
  await expect(
    provider.generate({
      ...params,
      inputImages: [`data:image/avif;base64,${data}`],
    }),
  ).rejects.toMatchObject({ code: "unsupported_input" });
  expect(fetchMock).toHaveBeenCalledOnce();
});

function canvasImageJob(body: Record<string, unknown>) {
  const queued = toImageJobPayload(
    prepareCanonicalImageRequest(createImageJobRequestSchema.parse(body)),
  );
  if (body.aspect_ratio_mode) {
    expect(queued).toMatchObject({
      aspect_ratio_mode: "provider",
      resolution: body.resolution,
    });
    expect(queued).not.toHaveProperty("aspect_ratio");
    expect(queued).not.toHaveProperty("size");
    const { params } = fromImageJobPayload(queued);
    expect(params.aspectRatioMode).toBe("provider");
    expect(params).not.toHaveProperty("aspectRatio");
    expect(params).not.toHaveProperty("ratio");
  }
  return queued;
}

const canvasReference =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAJCAAAAAAeQfPuAAAAD0lEQVR4nGM4gQYYBokAAKDIcIGJzF8gAAAAAElFTkSuQmCC";

it("rejects forced provider framing on non-Images OpenAI connections", async () => {
  const model = "gemini-nano-banana-2.1";
  const fetchMock = vi.fn<typeof fetch>();
  const provider = new OpenAIImageProvider(
    "synthetic",
    "https://relay.test/v1",
    {
      models: [
        {
          id: model,
          displayName: model,
          description: "",
          protocol: "responses",
        },
      ],
      fetch: fetchMock,
    },
  );
  registerImageProvider(provider);
  const prompt = "A landscape";
  const input = { model, prompt, aspect_ratio_mode: "provider" };
  expect(provider.models[0]?.imageCapabilities).not.toHaveProperty(
    "providerAspectRatio",
  );
  expect(() => canvasImageJob(input)).toThrow("供应商");
  expect(() => fromImageJobPayload(input)).toThrow("供应商");
  await expect(
    provider.generate({ model, prompt, aspectRatioMode: "provider" }),
  ).rejects.toMatchObject({ code: "unsupported_option" });
  expect(fetchMock).not.toHaveBeenCalled();
});

it.each([false, true])(
  "uses OpenAI Images size=auto through the queue (edit=%s)",
  async (edit) => {
    const native = "gpt-image-1.5";
    let outbound: unknown;
    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      if (String(url).startsWith("data:")) return new Response("");
      const request = new Request(url, init);
      expect(request.url).toContain(
        edit ? "/images/edits" : "/images/generations",
      );
      outbound = edit ? await request.formData() : await request.json();
      return Response.json({
        data: [{ b64_json: canvasReference.split(",")[1] }],
      });
    });
    const provider = new OpenAIImageProvider(
      "synthetic",
      edit ? "https://relay.test/v1" : "https://api.openai.com/v1",
      {
        models: [
          {
            id: native,
            displayName: "GPT",
            description: "",
            protocol: "openai-image",
          },
        ],
        fetch: fetchMock,
      },
    );
    registerImageProvider(provider);
    const { params } = fromImageJobPayload(
      canvasImageJob({
        model: native,
        prompt: "Keep the subject",
        aspect_ratio_mode: "provider",
        resolution: "1k",
        ...(edit ? { input_images: [canvasReference] } : {}),
      }),
    );
    await provider.generate(params);
    expect(
      fetchMock.mock.calls.filter(([url]) => String(url).startsWith("https:")),
    ).toHaveLength(1);
    if (edit) {
      expect(outbound).toBeInstanceOf(FormData);
      if (!(outbound instanceof FormData))
        throw new Error("Expected multipart");
      expect(outbound.get("size")).toBe("auto");
      expect(outbound.get("prompt")).toBe("Keep the subject");
      expect(outbound.has("image[]")).toBe(true);
      expect(outbound.has("aspect_ratio")).toBe(false);
    } else {
      expect(outbound).toMatchObject({
        size: "auto",
        prompt: "Keep the subject",
      });
      expect(outbound).not.toHaveProperty("aspect_ratio");
    }
  },
);

it("uses ZHENZHEN's native size=auto and separate resolution on edit", async () => {
  const native = "zhenzhen-image-nb-2.1";
  const model = `ZHENZHEN/z-image:${native}`;
  const referenceUrl = "https://assets.test/source.png";
  const fetchMock = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ url: referenceUrl }))
    .mockResolvedValueOnce(Response.json({ task_id: "fixture" }));
  const provider = new ZhenzhenImageProvider("synthetic", {
    name: "ZHENZHEN/z-image",
    models: [
      { id: model, model: native, displayName: "Nano Banana", description: "" },
    ],
    fetch: fetchMock,
  });
  registerImageProvider(provider);
  await provider.createPrediction(
    fromImageJobPayload(
      canvasImageJob({
        model,
        prompt: "Keep the subject",
        aspect_ratio_mode: "provider",
        resolution: "2k",
        input_images: [canvasReference],
      }),
    ).params,
  );
  expect(fetchMock).toHaveBeenCalledTimes(2);
  const [url, init] = fetchMock.mock.calls[1] ?? [];
  expect(String(url)).toContain("/v1/image/generations");
  const body = JSON.parse(String(init?.body));
  expect(body).toMatchObject({
    images: [referenceUrl],
    prompt: "Keep the subject",
    size: "auto",
    metadata: { resolution: "2k" },
  });
  expect(body).not.toHaveProperty("aspect_ratio");
});

it("lists every registered ZHENZHEN image-g model and submits native Auto", async () => {
  const providerName = "ZHENZHEN/z-image";
  const models = ["2.5", "2.6"].flatMap((version) =>
    ["flare", "sunburst", "lowprice"].map(
      (variant) => `zhenzhen-image-g-v${version}-${variant}`,
    ),
  );
  const fetchMock = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async () => Response.json({ task_id: "fixture" }));
  registerAllProviders(
    loadServerEnv(
      {
        providerConnections: [
          {
            providerId: "ZHENZHEN",
            connectionId: "z-image",
            protocol: "openai-image",
            baseUrl: "https://api.seedance.nz/v1",
            apiKey: "synthetic",
            models,
            capabilities: ["image"],
            enabled: true,
          },
        ],
      },
      {},
    ),
  );
  const provider = getImageProvider(providerName);
  if (!(provider instanceof ZhenzhenImageProvider))
    throw new Error("Expected the ZHENZHEN image plugin");
  const app = Fastify();
  await app.register(registerImageModelRoutes);
  try {
    const response = await app.inject("/api/image-models");
    expect(response.statusCode).toBe(200);
    const catalog = response.json<{
      models: ReturnType<typeof getAvailableImageModels>;
    }>().models;
    for (const native of models) {
      const model = `${providerName}:${native}`;
      const lowprice = native.endsWith("-lowprice");
      expect(
        catalog.find(({ id }) => id === model)?.imageCapabilities
          ?.providerAspectRatio,
        model,
      ).toBe(lowprice ? "size-auto-with-resolution" : "size-auto");

      const prompt = "Keep the subject";
      const queued = canvasImageJob({
        model,
        prompt,
        aspect_ratio_mode: "provider",
        resolution: "2k",
      });
      await provider.createPrediction(fromImageJobPayload(queued).params);
      const [url, init] = fetchMock.mock.lastCall ?? [];
      expect(String(url)).toBe("https://api.seedance.nz/v1/image/generations");
      const body = JSON.parse(String(init?.body));
      expect(body).toMatchObject({ model: native, prompt, size: "auto", n: 1 });
      expect(body).not.toHaveProperty("aspect_ratio");
      expect(body).not.toHaveProperty("metadata");
      if (lowprice) expect(body).toHaveProperty("resolution", "2k");
      else expect(body).not.toHaveProperty("resolution");
    }
    expect(fetchMock).toHaveBeenCalledTimes(models.length);
  } finally {
    await app.close();
  }
});

it.each([
  {
    variant: "flare",
    options: { aspect_ratio: "2:3", resolution: "auto" },
    outbound: { size: "1024x1536" },
  },
  {
    variant: "lowprice",
    options: { aspect_ratio: "2:3", resolution: "2k" },
    outbound: { size: "2:3", resolution: "2k" },
  },
  {
    variant: "sunburst",
    options: { size: "1600x1200", resolution: "auto" },
    outbound: { size: "1600x1200" },
  },
  {
    variant: "flare",
    options: {
      aspect_ratio_mode: "provider",
      resolution: "2k",
      output_format: "gif",
      frame_count: 4,
      frame_duration_ms: 120,
    },
    outbound: {
      size: "auto",
      output_format: "gif",
      frame_count: 4,
      frame_duration_ms: 120,
    },
  },
  {
    variant: "lowprice",
    options: {
      aspect_ratio_mode: "provider",
      resolution: "auto",
      output_format: "gif",
    },
    outbound: { size: "auto", output_format: "gif" },
  },
  {
    variant: "sunburst",
    options: {
      aspect_ratio_mode: "provider",
      resolution: "2k",
      output_format: "svg",
      svg: { model: "gpt-5.4-mini" },
    },
    outbound: {
      size: "auto",
      output_format: "svg",
      svg: { model: "gpt-5.4-mini" },
    },
  },
])(
  "keeps the ZHENZHEN $variant canvas options $options",
  async ({ variant, options, outbound }) => {
    const native = `zhenzhen-image-g-v2.6-${variant}`;
    const model = `ZHENZHEN/z-image:${native}`;
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ task_id: "fixture" }));
    const provider = new ZhenzhenImageProvider("synthetic", {
      name: "ZHENZHEN/z-image",
      models: [
        { id: model, model: native, displayName: "GPT", description: "" },
      ],
      fetch: fetchMock,
    });
    registerImageProvider(provider);
    await provider.createPrediction(
      fromImageJobPayload(
        canvasImageJob({ model, prompt: "Keep the subject", ...options }),
      ).params,
    );
    const body = JSON.parse(String(fetchMock.mock.lastCall?.[1]?.body));
    expect(body).toMatchObject(outbound);
    if (!("resolution" in outbound))
      expect(body).not.toHaveProperty("resolution");
  },
);

it.each([
  { options: { aspectRatio: "2:3" }, message: /combined.*fixed/ },
  { options: { size: "512x512" }, message: /combined.*fixed/ },
  {
    options: { outputFormat: "gif" as const, resolution: "1k" as const },
    message: /This model requires automatic size for GIF output/,
    adapterMessage: /Lowprice GIF requires resolution=auto/,
  },
  {
    options: { outputFormat: "svg" as const },
    message: /SVG output requires.*gpt-5\.4-mini/,
  },
])(
  "rejects invalid ZHENZHEN Auto options $options before fetch",
  async ({ options, message, adapterMessage }) => {
    const native = "zhenzhen-image-g-v2.6-lowprice";
    const model = `ZHENZHEN/z-image:${native}`;
    const fetchMock = vi.fn<typeof fetch>();
    const provider = new ZhenzhenImageProvider("synthetic", {
      name: "ZHENZHEN/z-image",
      models: [
        { id: model, model: native, displayName: "GPT", description: "" },
      ],
      fetch: fetchMock,
    });
    registerImageProvider(provider);
    const input = {
      model,
      prompt: "Keep the subject",
      aspectRatioMode: "provider" as const,
      ...options,
    };
    expect(() => prepareCanonicalImageRequest(input)).toThrow(message);
    await expect(provider.createPrediction(input)).rejects.toThrow(
      adapterMessage ?? message,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  },
);

it.each([
  {
    native: "gemini-nano-banana-2.1",
    baseUrl: "https://ai.comfly.org/v1",
    edit: false,
    resolution: "2k",
    ratio: "auto",
  },
  {
    native: "nano-banana-pro",
    baseUrl: "https://relay.test/v1",
    edit: true,
    resolution: "2k",
    ratio: "auto",
  },
  {
    native: "gemini-nano-banana-2.1",
    baseUrl: "https://ai.comfly.org/v1",
    edit: true,
    resolution: "auto",
    ratio: "2:3",
  },
  {
    native: "gemini-nano-banana-2.1",
    baseUrl: "https://ai.comfly.org/v1",
    edit: false,
    resolution: "auto",
    ratio: "auto",
  },
])(
  "sends $native ratio $ratio through OpenAI Images (edit=$edit, resolution=$resolution)",
  async ({ native, baseUrl, edit, resolution, ratio }) => {
    const model = `relay/images:${native}`;
    let outbound: unknown;
    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      if (String(url).startsWith("data:")) return new Response("");
      const request = new Request(url, init);
      expect(request.url).toBe(
        `${baseUrl}/images/${edit ? "edits" : "generations"}`,
      );
      outbound = edit ? await request.formData() : await request.json();
      return Response.json({
        data: [{ b64_json: canvasReference.split(",")[1] }],
      });
    });
    const provider = new OpenAIImageProvider("synthetic", baseUrl, {
      name: "relay/images",
      models: [
        {
          id: model,
          model: native,
          protocol: "openai-image",
          displayName: native,
          description: "",
        },
      ],
      modelMap: { [model]: native },
      fetch: fetchMock,
    });
    registerImageProvider(provider);
    expect(provider.models[0]?.imageCapabilities?.providerAspectRatio).toBe(
      "aspect-ratio-auto",
    );
    const { params } = fromImageJobPayload(
      canvasImageJob({
        model,
        prompt: "Keep the subject",
        resolution,
        ...(ratio === "auto"
          ? { aspect_ratio_mode: "provider" }
          : { aspect_ratio: ratio }),
        ...(edit
          ? {
              input_images: [
                "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGM4AQAAygDJ0ZNEpQAAAABJRU5ErkJggg==",
              ],
            }
          : {}),
      }),
    );
    await provider.generate(params);
    expect(
      fetchMock.mock.calls.filter(([url]) => String(url).startsWith("https:")),
    ).toHaveLength(1);
    if (outbound instanceof FormData) {
      expect(outbound.get("model")).toBe(native);
      expect(outbound.get("aspect_ratio")).toBe(ratio);
      expect(outbound.get("image_size")).toBe(
        resolution === "2k" ? "2K" : null,
      );
      expect(outbound.get("prompt")).toBe("Keep the subject");
      expect(outbound.has("image[]")).toBe(true);
      expect(outbound.has("size")).toBe(false);
    } else {
      expect(outbound).toMatchObject({
        model: native,
        aspect_ratio: ratio,
        prompt: "Keep the subject",
      });
      if (resolution === "2k")
        expect(outbound).toHaveProperty("image_size", "2K");
      else expect(outbound).not.toHaveProperty("image_size");
      expect(outbound).not.toHaveProperty("size");
    }
  },
);
