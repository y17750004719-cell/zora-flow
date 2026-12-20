import { convertToOpenAIFunction } from "@langchain/core/utils/function_calling";
import { afterEach, describe, expect, it, vi } from "vitest";

import { getZhenzhenVideoModel } from "@zora/addon-zhenzhen/server/video-models";
import {
  type SubmitVideoJobFn,
  createVideoGenerateTool,
  runVideoGenerate,
} from "../../../../apps/server/src/agent/tools/video-generate.js";
import {
  type AvailableVideoModel,
  clearProviders,
  registerVideoProvider,
} from "../../../../apps/server/src/generation/providers/registry.js";
import { prepareCanonicalVideoRequest } from "../../../../apps/server/src/generation/video-request-service.js";

afterEach(clearProviders);

const testVideoModel = {
  id: "fixture/video-model",
  displayName: "Fixture video model",
  description: "Fixture video",
  provider: "fixture",
  capabilities: {
    textToVideo: true,
    imageToVideo: true,
    videoToVideo: false,
    audio: false,
  },
  limits: {
    maxDuration: 15,
    allowedDurations: [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
    maxResolution: "1080p",
    maxInputImages: 2,
  },
} satisfies AvailableVideoModel;

function input(
  overrides: Partial<Parameters<typeof runVideoGenerate>[0]> = {},
): Parameters<typeof runVideoGenerate>[0] {
  return {
    title: "Test video",
    prompt: "A paper crane takes flight",
    model: testVideoModel.id,
    duration: 5,
    resolution: "720p",
    aspectRatio: "16:9",
    ...overrides,
  };
}

describe("runVideoGenerate capability enforcement", () => {
  it("keeps the image, sorted keyframe and video reference IDs in request order", async () => {
    const submit = vi
      .fn<SubmitVideoJobFn>()
      .mockResolvedValue({ jobId: "job", pending: true });
    const model = {
      ...testVideoModel,
      capabilities: { ...testVideoModel.capabilities, videoToVideo: true },
      limits: { ...testVideoModel.limits, maxInputImages: 5 },
    };
    registerVideoProvider({
      name: model.provider,
      models: [model],
      generate: vi.fn(),
    });
    const attachment = "data:image/png;base64,YQ==";
    await runVideoGenerate(
      input({
        inputImages: ["https://local.test/api/uploads/first/file", attachment],
        keyframes: [
          { frame: 20, image: "https://local.test/api/assets/last" },
          { frame: 10, image: "https://local.test/api/assets/middle" },
        ],
        inputVideo: "https://local.test/api/assets/source-video",
      }),
      submit,
      [model],
      undefined,
      {
        configurable: {
          user_attachments: [{ assetId: "attachment", dataUri: attachment }],
        },
      },
    );
    expect(submit.mock.calls[0]?.[0].referenceAssetIds).toEqual([
      "first",
      "attachment",
      "middle",
      "last",
      "source-video",
    ]);
  });
  it("does not send the schema's audio default to a model without audio capability", async () => {
    const submit = vi.fn<SubmitVideoJobFn>().mockResolvedValue({
      jobId: "job-1",
      videoUrl: "https://cdn.example/video.mp4",
      width: 1365,
      height: 768,
      durationSeconds: 5,
      mimeType: "video/mp4",
    });

    registerVideoProvider({
      name: testVideoModel.provider,
      models: [testVideoModel],
      generate: vi.fn(),
    });
    await runVideoGenerate(input(), submit, [testVideoModel]);
    expect(
      (
        await runVideoGenerate(input({ enableAudio: true }), undefined, [
          testVideoModel,
        ])
      ).error,
    ).toContain("does not support audio");

    expect(submit).toHaveBeenCalledOnce();
    expect(submit.mock.calls[0]?.[0]).not.toHaveProperty("enableAudio");
    expect(submit.mock.calls[0]?.[0]).not.toHaveProperty("referenceAssetIds");
  });

  it("rejects unsupported reference video and excess images before calling the provider", async () => {
    const generate = vi.fn();
    registerVideoProvider({
      name: testVideoModel.provider,
      models: [testVideoModel],
      generate,
    });

    const videoResult = await runVideoGenerate(
      input({ inputVideo: "https://cdn.example/source.mp4" }),
      undefined,
      [testVideoModel],
    );
    const imageResult = await runVideoGenerate(
      input({
        inputImages: [
          "https://cdn.example/1.png",
          "https://cdn.example/2.png",
          "https://cdn.example/3.png",
        ],
      }),
      undefined,
      [testVideoModel],
    );

    expect(videoResult.error).toContain("reference-video");
    expect(imageResult.error).toContain("at most 2");
    expect(generate).not.toHaveBeenCalled();
  });
});

describe("generate_video schema", () => {
  it.each([
    ["zhenzhen-video-gk-v15", 6],
    ["zhenzhen-video-v31-fast", 8],
    ["zhenzhen-video-g-omni-flash", undefined],
    ["minimax-h3-ow-i2v-fast", 5],
    ["minimax-h3-ow-t2v", 5],
  ])(
    "uses the selected %s default and reports pending jobs without failure",
    async (model, duration) => {
      const profile = getZhenzhenVideoModel(model);
      if (!profile) throw new Error("Missing test model");
      const available = [
        {
          ...profile,
          id: `ZHENZHEN/z-video:${model}`,
          provider: "ZHENZHEN/z-video",
        },
      ];
      registerVideoProvider({
        name: "ZHENZHEN/z-video",
        models: available,
        generate: vi.fn(),
      });
      const tool = createVideoGenerateTool({ availableModels: available });
      const parsed = tool.schema.parse({
        title: "A cat",
        prompt: "A cat walks",
      });
      const submit = vi.fn<SubmitVideoJobFn>().mockResolvedValue({
        jobId: "job-video",
        pending: true,
        error: "Job timed out after 600s",
      });
      const result = await runVideoGenerate(
        {
          ...parsed,
          ...(profile.capabilities.textToVideo
            ? {}
            : { inputImages: ["https://cdn.example/ref.png"] }),
        },
        submit,
        available,
      );
      const queued = submit.mock.calls[0]?.[0];
      if (!queued) throw new Error("Expected a queued video request");
      expect(
        prepareCanonicalVideoRequest(queued, available).params.duration,
      ).toBe(duration);
      expect(result).toMatchObject({
        jobId: "job-video",
        jobType: "video_generation",
        jobPending: true,
      });
      expect(result.error).toBeUndefined();
    },
  );

  it("declares only task inputs and still rejects invalid manual calls", async () => {
    const submitVideoJob = vi.fn();
    const tool = createVideoGenerateTool({
      preference: { mode: "manual", models: ["test"] },
      submitVideoJob,
    });
    const { parameters } = convertToOpenAIFunction(tool);
    expect(parameters).toMatchObject({
      type: "object",
      required: ["title", "prompt"],
      additionalProperties: false,
    });
    const properties = "properties" in parameters ? parameters.properties : {};
    expect(Object.keys(properties ?? {}).sort()).toEqual([
      "inputImages",
      "inputVideo",
      "prompt",
      "title",
    ]);

    for (const input of [
      { title: "Video" },
      { title: "", prompt: "Test" },
      { title: "Video", prompt: "Test", inputVideo: 42 },
      { title: "Video", prompt: "Test", inputImages: Array(51).fill("ref") },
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
    expect(submitVideoJob).not.toHaveBeenCalled();
  });
});
