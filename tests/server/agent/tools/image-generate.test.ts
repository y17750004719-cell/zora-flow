import { convertToOpenAIFunction } from "@langchain/core/utils/function_calling";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ImageVision } from "../../../../apps/server/src/agent/image-vision.js";
import {
  createImageGenerateTool,
  runImageGenerate,
} from "../../../../apps/server/src/agent/tools/image-generate.js";
import { generatePreparedImage } from "../../../../apps/server/src/generation/image-generation.js";
import {
  clearProviders,
  registerImageProvider,
} from "../../../../apps/server/src/generation/providers/registry.js";

vi.mock("../../../../apps/server/src/generation/image-generation.js", () => ({
  generatePreparedImage: vi.fn(),
  assertImageOutputFormatSupported: vi.fn(),
}));

describe("runImageGenerate direct persistence", () => {
  afterEach(() => clearProviders());

  it("returns the persisted asset id together with the signed URL", async () => {
    registerImageProvider({
      name: "test-image",
      models: [
        {
          id: "test-image:model",
          displayName: "Test image",
          description: "Test image provider",
        },
      ],
      generate: vi.fn(),
    });
    vi.mocked(generatePreparedImage).mockResolvedValue({
      url: "https://provider.example/image.png",
      mimeType: "image/png",
      width: 1024,
      height: 768,
    });

    const result = await runImageGenerate(
      {
        title: "Test image",
        prompt: "A test image",
        outputFormat: "webp",
        background: "transparent",
        outputCompression: 80,
      },
      async () => ({
        url: "https://signed.example/image.png?token=test",
        assetId: "asset-123",
      }),
    );

    expect(result).toMatchObject({
      assetId: "asset-123",
      imageUrl: "https://signed.example/image.png?token=test",
      mimeType: "image/png",
      width: 1024,
      height: 768,
    });
    expect(generatePreparedImage).toHaveBeenCalledWith(
      expect.objectContaining({
        providerName: "test-image",
        params: expect.objectContaining({
          outputFormat: "webp",
          background: "transparent",
          outputCompression: 80,
        }),
      }),
    );
  });
});

describe("generate_image schema", () => {
  afterEach(clearProviders);
  it("accepts canonical Agent options and rejects provider-owned fields", async () => {
    const model = {
      id: "ZHENZHEN/z-image:zhenzhen-image-g-v2.6-flare",
      provider: "ZHENZHEN/z-image",
      displayName: "Flare",
      description: "editing",
    };
    const submit = vi.fn(async () => ({ jobId: "job-native", pending: true }));
    const generate = createImageGenerateTool({
      submitImageJob: submit,
    });
    registerImageProvider({
      name: model.provider,
      models: [model],
      generate: vi.fn(),
    });
    const references = Array(16).fill("https://cdn.test/ref.png");
    await generate.invoke({
      title: "Cat",
      prompt: "A cat",
      quality: "max",
      aspectRatio: "5:4",
      inputImages: references,
    });
    expect(submit).toHaveBeenCalledWith(
      expect.objectContaining({
        quality: "max",
        aspectRatio: "5:4",
        inputImages: references,
      }),
      expect.any(String),
    );
    expect(submit.mock.calls[0]).not.toContainEqual(
      expect.objectContaining({ referenceAssetIds: expect.anything() }),
    );
  });

  it("keeps asset IDs before vision and attachment resolution", async () => {
    const model = { id: "image:model", displayName: "Image", description: "" };
    registerImageProvider({
      name: "image",
      models: [model],
      generate: vi.fn(),
    });
    const dataUri = "data:image/png;base64,YQ==";
    const uuid = "550e8400-e29b-41d4-a716-446655440000";
    const upload = "https://local.test/api/uploads/upload-id/file";
    const resolveReference = vi.fn(async () => dataUri);
    const submit = vi.fn(async () => ({ jobId: "job", pending: true }));
    const generate = createImageGenerateTool({
      imageVision: { resolveReference } as unknown as ImageVision,
      submitImageJob: submit,
    });
    await generate.invoke(
      {
        title: "Image",
        prompt: "Use these",
        inputImages: ["asset:media-1", uuid, "attachment", upload],
      },
      {
        configurable: {
          user_attachment_map: { [uuid]: dataUri, attachment: dataUri },
        },
      },
    );
    expect(resolveReference).toHaveBeenCalledExactlyOnceWith(
      "asset:media-1",
      expect.anything(),
    );
    expect(submit).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        inputImages: [dataUri, dataUri, dataUri, upload],
        referenceAssetIds: ["media-1", uuid, "attachment", "upload-id"],
      }),
      expect.any(String),
    );
  });
  it("forwards ZHENZHEN-owned settings through Agent job submission", async () => {
    const submit = vi.fn(async () => ({ jobId: "job-1", pending: true }));
    const model = {
      id: "ZHENZHEN/z-image:zhenzhen-image-g-v2.6-sunburst",
      provider: "ZHENZHEN/z-image",
      displayName: "Sunburst",
      description: "ZHENZHEN",
      protocol: "openai-image",
    };
    const tool = createImageGenerateTool({
      submitImageJob: submit,
    });
    registerImageProvider({
      name: model.provider,
      models: [model],
      generate: vi.fn(),
    });
    await tool.invoke({
      title: "Cat",
      prompt: "A cat",
      quality: "max",
      complexity: "low",
      moderation: "auto",
    });
    expect(submit).toHaveBeenCalledWith(
      expect.objectContaining({
        quality: "max",
        complexity: "low",
        moderation: "auto",
      }),
      expect.any(String),
    );
  });
  it.each([undefined, "1k", "auto"] as const)(
    "uses the GIF default unless resolution=%s is supplied",
    async (resolution) => {
      const submit = vi.fn(async () => ({ jobId: "job-1", pending: true }));
      const model = {
        id: "relay:gpt-image-2.6-flare",
        provider: "relay",
        displayName: "Flare",
        description: "GIF model",
      };
      registerImageProvider({
        name: model.provider,
        models: [model],
        generate: vi.fn(),
      });
      const tool = createImageGenerateTool({
        submitImageJob: submit,
      });
      await tool.invoke({
        title: "Loop",
        prompt: "A cat blinking",
        outputFormat: "gif",
        ...(resolution ? { resolution } : {}),
      });
      expect(submit).toHaveBeenCalledWith(
        expect.objectContaining({
          ...(resolution ? { resolution } : {}),
          outputFormat: "gif",
        }),
        expect.any(String),
      );
    },
  );
  it("returns a background pending state without reporting a failure", async () => {
    registerImageProvider({
      name: "image",
      models: [
        { id: "image:model", displayName: "Image", description: "Image" },
      ],
      generate: vi.fn(),
    });
    const result = await runImageGenerate(
      {
        title: "Cat",
        prompt: "A cat",
        model: "image:model",
      },
      undefined,
      async () => ({ jobId: "job-1", pending: true }),
    );
    expect(result).toMatchObject({
      jobId: "job-1",
      jobType: "image_generation",
      jobPending: true,
    });
    expect(result.error).toBeUndefined();
    expect(result.imageUrl).toBeUndefined();
  });

  it.each([undefined, "auto", "low", "medium"] as const)(
    "defaults Agent jobs to high and preserves explicit %s quality",
    async (quality) => {
      const submit = vi.fn(async () => ({ jobId: "job-1" }));
      registerImageProvider({
        name: "image",
        models: [
          { id: "image:model", displayName: "Image", description: "Image" },
        ],
        generate: vi.fn(),
      });
      const tool = createImageGenerateTool({
        submitImageJob: submit,
      });
      await tool.invoke({
        title: "Cat",
        prompt: "A cat",
        ...(quality ? { quality } : {}),
      });
      expect(submit).toHaveBeenCalledWith(
        expect.objectContaining({ ...(quality ? { quality } : {}) }),
        expect.any(String),
      );
    },
  );

  it("preserves new image options when submitting a background job", async () => {
    const submit = vi.fn(async () => ({
      jobId: "job-1",
      width: 1024,
      height: 1024,
    }));
    registerImageProvider({
      name: "image",
      models: [
        { id: "image:model", displayName: "Image", description: "Image" },
      ],
      generate: vi.fn(),
    });
    await runImageGenerate(
      {
        title: "Cat",
        prompt: "A cat",
        model: "image:model",
        aspectRatio: "3:2",
        resolution: "1k",
        quality: "high",
        outputFormat: "webp",
        background: "transparent",
        outputCompression: 0,
        complexity: "low",
      },
      undefined,
      submit,
    );
    expect(submit).toHaveBeenCalledWith(
      expect.objectContaining({
        aspectRatio: "3:2",
        resolution: "1k",
        quality: "high",
        outputFormat: "webp",
        background: "transparent",
        outputCompression: 0,
        complexity: "low",
      }),
      expect.any(String),
    );
  });

  it("declares canonical manual overrides and rejects model injection", async () => {
    const submitImageJob = vi.fn();
    const locked = {
      id: "openai/locked:gpt-image-1",
      provider: "openai/locked",
      displayName: "Locked GPT Image",
      description: "Fixture",
      imageCapabilities: {
        inputModes: ["text-to-image"] as const,
        maxOutputs: 1,
        qualities: ["medium"],
        resolutions: [],
        outputFormats: ["png", "jpg"] as const,
        backgrounds: ["transparent"] as const,
      },
    };
    const tool = createImageGenerateTool({
      preference: { mode: "manual", models: [locked.id] },
      availableModels: [locked],
      submitImageJob,
    });
    const { parameters } = convertToOpenAIFunction(tool);
    expect(parameters).toMatchObject({
      type: "object",
      required: ["title", "prompt"],
      additionalProperties: false,
    });
    const properties = "properties" in parameters ? parameters.properties : {};
    expect(properties).toHaveProperty("background");
    expect(properties).toHaveProperty("outputFormat");
    expect(properties).toHaveProperty("aspectRatio");
    expect(properties).toHaveProperty("resolution");
    expect(properties).toHaveProperty("quality");
    expect(properties).toHaveProperty("size");
    expect(properties).not.toHaveProperty("model");
    expect(properties).not.toHaveProperty("n");
    expect(tool.description).toContain(locked.id);
    expect(tool.description).toContain("backgrounds=transparent");

    for (const input of [
      { title: "Image", inputImages: [] },
      { title: "Image", prompt: "" },
      { title: "Image", prompt: "Test", inputImages: [42] },
      { title: "Fixture", prompt: "Test", placementX: 0 },
      { title: "Fixture", prompt: "Test", model: "forged" },
    ]) {
      await expect(
        tool.invoke({
          type: "tool_call",
          name: tool.name,
          id: "invalid-manual-input",
          args: { ...input, aspectRatio: "1:1" },
        }),
      ).rejects.toThrow(/did not match expected schema/);
    }
    expect(submitImageJob).not.toHaveBeenCalled();
  });
});
