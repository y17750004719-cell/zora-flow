import { ZhenzhenImageProvider } from "@zora/addon-zhenzhen/server/image-adapter";
import { calculateImageModelSize } from "@zora/shared";
import { afterEach, describe, expect, it } from "vitest";
import {
  fromImageJobPayload,
  prepareCanonicalImageRequest,
  toImageJobPayload,
} from "../../../apps/server/src/generation/image-request-service.js";
import {
  imageRequestFields,
  parseImageRequestOptions,
} from "../../../apps/server/src/generation/image-request.js";
import { GoogleImageProvider } from "../../../apps/server/src/generation/providers/google-image.js";
import { OpenAIImageProvider } from "../../../apps/server/src/generation/providers/openai-image.js";
import {
  clearProviders,
  registerImageProvider,
} from "../../../apps/server/src/generation/providers/registry.js";

const model = "fixture/image:gpt-image-2";

describe("canonical image request preparation", () => {
  afterEach(() => clearProviders());

  function registerModel() {
    registerImageProvider(
      new OpenAIImageProvider("fixture", undefined, {
        name: "fixture/image",
        models: [
          {
            id: model,
            model: "gpt-image-2",
            displayName: "GPT Image 2",
            description: "Fixture model",
          },
        ],
      }),
    );
  }

  it("applies supported defaults and maps preset ratios to the shared pixel preset", () => {
    registerModel();

    const prepared = prepareCanonicalImageRequest({
      prompt: "A landscape",
      model,
      aspectRatio: "16:9",
      resolution: "1k",
    });

    expect(prepared.params).toMatchObject({
      aspectRatio: "16:9",
      resolution: "1k",
      quality: "high",
    });
    expect(calculateImageModelSize(prepared.params, "openai")).toMatchObject({
      width: 1280,
      height: 720,
      size: "1280x720",
    });
  });

  it("keeps ZHENZHEN option validation scoped to addon models", () => {
    expect(
      parseImageRequestOptions({
        model: "ZHENZHEN/z-image:zhenzhen-image-g-v2.6-sunburst",
        outputFormat: "gif",
        quality: "max",
        frameCount: 4,
        frameDurationMs: 3000,
      }),
    ).toMatchObject({ quality: "max", frameCount: 4, frameDurationMs: 3000 });
    expect(() =>
      parseImageRequestOptions({
        model: "custom:gpt-image-2",
        resolution: "0.5k",
      }),
    ).toThrow();
    expect(() =>
      parseImageRequestOptions({ model: "custom:gpt-image-2", quality: "max" }),
    ).toThrow();
  });

  it("round-trips Gemini relay output options through canonical requests and job payloads", () => {
    const name = "fixture/gemini";
    const id = `${name}:nano-banana-3`;
    registerImageProvider(
      new GoogleImageProvider("fixture", {
        name,
        models: [
          {
            id,
            capabilityModel: "nano-banana-3",
            displayName: id,
            description: "",
          },
        ],
      }),
    );
    for (const options of [
      { background: "transparent", outputFormat: "png" },
      { background: "opaque", outputFormat: "svg" },
    ] as const) {
      const request = prepareCanonicalImageRequest({
        model: id,
        prompt: "Drawing",
        ...options,
      });
      expect(request.params).toMatchObject(options);
      const payload = toImageJobPayload(request);
      expect(payload).toMatchObject({
        background: options.background,
        output_format: options.outputFormat,
      });
      expect(fromImageJobPayload(payload).params).toEqual(request.params);
    }
    expect(imageRequestFields).not.toHaveProperty("task");
    expect(() =>
      prepareCanonicalImageRequest({
        model: id,
        prompt: "Upscale",
        task: "upscale",
      }),
    ).toThrow();
    expect(() =>
      prepareCanonicalImageRequest({
        model: id,
        prompt: "Drawing",
        background: "transparent",
        outputFormat: "svg",
      }),
    ).toThrow();
  });

  it("preserves Nano 3 Images thinking, background, and manual framing through canonical jobs", () => {
    const native = "gemini-nano-banana-3-8k";
    const id = "fixture/images:vendor-nano";
    registerImageProvider(
      new OpenAIImageProvider("fixture", undefined, {
        name: "fixture/images",
        models: [
          {
            id,
            protocol: "openai-image",
            capabilityModel: native,
            displayName: id,
            description: "",
          },
        ],
      }),
    );
    const options = {
      resolution: "auto",
      aspectRatio: "16:9",
      thinkingLevel: "high",
      background: "transparent",
      outputFormat: "png",
    } as const;
    expect(parseImageRequestOptions({ model: id, ...options })).toMatchObject(
      options,
    );
    const request = prepareCanonicalImageRequest({
      model: id,
      prompt: "Draw a landscape",
      ...options,
    });
    expect(request.params).toMatchObject(options);
    const payload = toImageJobPayload(request);
    expect(payload).toMatchObject({
      aspect_ratio: "16:9",
      thinking_level: "high",
      background: "transparent",
      output_format: "png",
    });
    expect(fromImageJobPayload(payload).params).toEqual(request.params);
    expect(
      prepareCanonicalImageRequest({
        model: id,
        prompt: "Drawing",
        outputFormat: "svg",
      }).params,
    ).toMatchObject({ outputFormat: "svg", thinkingLevel: "medium" });
    expect(() =>
      parseImageRequestOptions({ model: id, ...options, outputFormat: "svg" }),
    ).toThrow("background");
    expect(() =>
      parseImageRequestOptions({ model: id, ...options, aspectRatio: "7:19" }),
    ).toThrow("aspectRatio");
  });

  it("keeps the requested resolution in canonical params across provider framing", () => {
    for (const [native, resolution, expected] of [
      ["gpt-image-1.5", "1k", "1k"],
      ["seedream-v5.5", "1k", "1k"],
      ["seedream-v5.5", "2k", "2k"],
      ["seedream-v5.5", "auto", "auto"],
    ] as const) {
      const provider = new OpenAIImageProvider("fixture", undefined, {
        name: `fixture/${native}`,
        models: [
          {
            id: native,
            model: native,
            protocol: "openai-image",
            displayName: native,
            description: "Fixture model",
          },
        ],
      });
      registerImageProvider(provider);
      const prepared = prepareCanonicalImageRequest({
        prompt: "A landscape",
        model: native,
        resolution,
        aspectRatioMode: "provider",
      });
      expect(prepared.params).toMatchObject({
        resolution: expected,
        aspectRatioMode: "provider",
      });
      expect(
        calculateImageModelSize(
          native === "gpt-image-1.5"
            ? { ...prepared.params, resolution: "auto" }
            : prepared.params,
          "openai",
        ).size,
      ).toBe(
        native === "gpt-image-1.5" || expected === "auto"
          ? "auto"
          : expected.toUpperCase(),
      );
      clearProviders();
    }
  });

  it.each([
    "gpt-image-1",
    "gpt-image-1-mini",
    "gpt-image-1.5",
    "chatgpt-image-latest",
  ])("accepts the native exact sizes and moderation of %s", (native) => {
    const provider = new OpenAIImageProvider("fixture", undefined, {
      name: "fixture",
      models: [
        { id: native, model: native, displayName: native, description: "" },
      ],
    });
    registerImageProvider(provider);
    const input = {
      model: native,
      prompt: "A landscape",
      size: "1536x1024",
      moderation: "low",
    };
    expect(prepareCanonicalImageRequest(input).params).toMatchObject({
      size: "1536x1024",
      moderation: "low",
    });
    expect(() =>
      prepareCanonicalImageRequest({ ...input, size: "1280x720" }),
    ).toThrow("exact image size");
  });

  it("normalizes both transports to the same ZHENZHEN request without a legacy namespace", () => {
    const native = "zhenzhen-image-g-v2.6-sunburst";
    const model = `ZHENZHEN/z-image:${native}`;
    const provider = new ZhenzhenImageProvider("fixture", {
      name: "ZHENZHEN/z-image",
      models: [
        { id: model, model: native, displayName: native, description: "" },
      ],
    });
    registerImageProvider(provider);
    const image = {
      model,
      prompt: "A landscape",
      outputFormat: "webp",
      background: "transparent",
      outputCompression: 0,
      moderation: "low",
      aspectRatio: "3:2",
      resolution: "1k",
    };
    const agent = prepareCanonicalImageRequest(image);
    const queue = fromImageJobPayload({
      model,
      prompt: image.prompt,
      output_format: "webp",
      resolution: "1k",
      aspect_ratio: "3:2",
      background: "transparent",
      output_compression: 0,
      moderation: "low",
    });
    expect(queue.params).toEqual(agent.params);
    expect(toImageJobPayload(queue)).toMatchObject({
      aspect_ratio: "3:2",
      background: "transparent",
      output_compression: 0,
      moderation: "low",
    });
    expect(toImageJobPayload(queue)).not.toHaveProperty("provider_options");
  });

  it("rejects an explicitly unsupported model option", () => {
    registerModel();

    expect(() =>
      prepareCanonicalImageRequest({
        prompt: "A landscape",
        model,
        complexity: "low",
      }),
    ).toThrow("does not support complexity");
  });

  it.each([
    { ratio: "wide" },
    { custom_ratio: "16:9" },
    { api_version: "v2" },
    { provider_options: { openai: {} } },
  ])("rejects retired image job fields %j", (fields) => {
    registerModel();
    expect(() =>
      fromImageJobPayload({ prompt: "A landscape", model, ...fields }),
    ).toThrow();
  });
});
