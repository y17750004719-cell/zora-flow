import { resolveImageCapabilitiesForProtocol } from "@zora/shared";
import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";

import { generateImage } from "../../../apps/server/src/generation/image-generation.js";
import {
  clearProviders,
  registerImageProvider,
} from "../../../apps/server/src/generation/providers/registry.js";
import type { ImageGenerateParams } from "../../../apps/server/src/generation/types.js";

afterEach(() => {
  clearProviders();
  vi.unstubAllGlobals();
});

describe("generateImage resolution", () => {
  it.each([
    [undefined, undefined, 2048, 1152],
    ["high", "high", 4096, 4096],
    ["low", "low", 1024, 1024],
    ["medium", "medium", 1024, 768],
  ] as const)(
    "passes %s quality and returns the native image dimensions",
    async (quality, expectedQuality, width, height) => {
      const buffer = await sharp({
        create: { width, height, channels: 3, background: "white" },
      })
        .png()
        .toBuffer();
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
        new Response(new Uint8Array(buffer), {
          headers: { "content-type": "image/png" },
        }),
      );
      vi.stubGlobal("fetch", fetchMock);
      const generate = vi.fn(async (_params: ImageGenerateParams) => ({
        url: "https://cdn.example/image.png",
        mimeType: "image/png",
        width: 1,
        height: 1,
      }));
      registerImageProvider({ name: "test", models: [], generate });

      const result = await generateImage("test", {
        model: "test-model",
        prompt: "A cat",
        ...(quality ? { quality } : {}),
      });

      expect(generate).toHaveBeenCalledWith(
        expect.objectContaining(
          expectedQuality
            ? { quality: expectedQuality }
            : { model: "test-model" },
        ),
      );
      expect(result).toMatchObject({ width, height });
      expect(result.url).toBe(
        `data:image/png;base64,${buffer.toString("base64")}`,
      );
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it("reads inline images without a network request or changing their bytes", async () => {
    const buffer = await sharp({
      create: { width: 2752, height: 1536, channels: 3, background: "white" },
    })
      .png()
      .toBuffer();
    const url = `data:image/png;base64,${buffer.toString("base64")}`;
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchMock);
    registerImageProvider({
      name: "test",
      models: [],
      generate: async () => ({
        url,
        mimeType: "image/png",
        width: 2048,
        height: 1152,
      }),
    });

    const result = await generateImage("test", {
      model: "test-model",
      prompt: "A cat",
    });

    expect(result).toEqual({
      url,
      mimeType: "image/png",
      width: 2752,
      height: 1536,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("preserves the original bytes and MIME type of generated GIF animations", async () => {
    const buffer = await sharp({
      create: { width: 16, height: 16, channels: 3, background: "red" },
    })
      .gif()
      .toBuffer();
    const url = `data:image/gif;base64,${buffer.toString("base64")}`;
    registerImageProvider({
      name: "official-openai",
      models: [
        {
          id: "gpt-image-2.6-sunburst",
          displayName: "GPT Image 2.6 Sunburst",
          description: "GIF capable",
          imageCapabilities: resolveImageCapabilitiesForProtocol(
            "gpt-image-2.6-sunburst",
            "openai",
          ),
        },
      ],
      generate: async () => ({
        url,
        mimeType: "image/gif",
        width: 16,
        height: 16,
      }),
    });

    const result = await generateImage("official-openai", {
      model: "gpt-image-2.6-sunburst",
      prompt: "A looping red square",
      outputFormat: "gif",
    });

    expect(result).toEqual({
      url,
      mimeType: "image/gif",
      width: 16,
      height: 16,
    });
  });

  it("rejects GIF before calling a provider without verified GIF capability", async () => {
    const generate = vi.fn();
    registerImageProvider({
      name: "relay",
      models: [
        {
          id: "gpt-image-2.6-sunburst",
          displayName: "Relay model",
          description: "",
        },
      ],
      generate,
    });

    await expect(
      generateImage("relay", {
        model: "gpt-image-2.6-sunburst",
        prompt: "A looping red square",
        outputFormat: "gif",
      }),
    ).rejects.toMatchObject({ code: "unsupported_format" });
    expect(generate).not.toHaveBeenCalled();
  });

  it("rejects a provider response that is not a valid image", async () => {
    registerImageProvider({
      name: "test",
      models: [],
      generate: async () => ({
        url: "data:image/png;base64,aW1hZ2U=",
        mimeType: "image/png",
        width: 2048,
        height: 2048,
      }),
    });

    await expect(
      generateImage("test", { model: "test-model", prompt: "A cat" }),
    ).rejects.toThrow();
  });

  it.each([
    { background: "transparent" },
    {
      outputFormat: "webp",
      outputCompression: 80,
    },
    { complexity: "low" },
  ] as const)(
    "rejects options the listed model does not declare before calling a provider: %j",
    async (options) => {
      const generate = vi.fn();
      registerImageProvider({
        name: "test",
        models: [
          {
            id: "test-model",
            displayName: "Test",
            description: "",
            imageCapabilities: {
              outputFormats: ["png"],
              qualities: [],
              resolutions: ["1k"],
              inputModes: ["text-to-image"],
              maxOutputs: 1,
            },
          },
        ],
        generate,
      });
      await expect(
        generateImage("test", {
          model: "test-model",
          prompt: "A cat",
          ...options,
        }),
      ).rejects.toMatchObject({ code: "unsupported_option" });
      expect(generate).not.toHaveBeenCalled();
    },
  );
});
