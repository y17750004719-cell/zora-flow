import { zhenzhenServerPlugin } from "@zora/addon-zhenzhen/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  resolveImageRequestWithPreference,
  resolveVideoRequestWithPreference,
} from "../../../apps/server/src/agent/media-preference-merge.js";
import { createVideoSubAgent } from "../../../apps/server/src/agent/sub-agents.js";
import {
  createImageGenerateTool,
  runImageGenerate,
} from "../../../apps/server/src/agent/tools/image-generate.js";
import {
  createVideoGenerateTool,
  runVideoGenerate,
} from "../../../apps/server/src/agent/tools/video-generate.js";
import {
  prepareCanonicalImageRequest,
  toImageJobPayload,
} from "../../../apps/server/src/generation/image-request-service.js";
import {
  clearProviders,
  registerImageProvider,
  registerVideoProvider,
} from "../../../apps/server/src/generation/providers/registry.js";
import type { VideoModelInfo } from "../../../apps/server/src/generation/types.js";
import {
  fromVideoJobPayload,
  prepareCanonicalVideoRequest,
  toVideoJobPayload,
} from "../../../apps/server/src/generation/video-request-service.js";
import { ONE_PIXEL_PNG_URL } from "../helpers/provider-fixtures.js";

const image = { title: "Cloud", prompt: "A cloud" };
const video = { title: "Cloud", prompt: "A moving cloud" };
const imagePreference = {
  mode: "manual" as const,
  models: ["image/manual"],
  params: { aspectRatio: "16:9", resolution: "2k", quality: "high" },
};
const videoPreference = {
  mode: "manual" as const,
  models: ["video/manual"],
  params: {
    aspectRatio: "9:16",
    resolution: "1080p",
    duration: 8,
    enableAudio: false,
  },
};
const imageUrl = ONE_PIXEL_PNG_URL;
const genImage = vi.fn(async () => ({
  url: imageUrl,
  mimeType: "image/png",
  width: 1,
  height: 1,
}));
const genVideo = vi.fn(async () => ({
  url: "https://fixture/video.mp4",
  mimeType: "video/mp4",
  width: 200,
  height: 100,
  durationSeconds: 8,
}));
const imageModels = ["image/default", "image/manual"].map((id) => ({
  id,
  displayName: id,
  description: id,
  imageCapabilities: {
    aspectRatios: ["1:1", "16:9"],
    resolutions: ["1k", "2k"],
    defaultResolution: "1k",
    qualities: ["high"],
    inputModes: ["text-to-image" as const],
    outputFormats: ["png" as const],
    maxOutputs: 1,
  },
}));
const videoModels: VideoModelInfo[] = ["video/default", "video/manual"].map(
  (id) => ({
    id,
    displayName: id,
    description: id,
    capabilities: {
      textToVideo: true,
      imageToVideo: false,
      videoToVideo: false,
      audio: true,
    },
    limits: {
      maxDuration: 8,
      allowedDurations: [4, 8],
      defaultDuration: 4,
      allowedAspectRatios: ["16:9", "9:16"],
      maxResolution: "1080p",
      allowedResolutions: ["720p", "1080p"],
      maxInputImages: 0,
    },
  }),
);

beforeEach(() => {
  vi.clearAllMocks();
  registerImageProvider({
    name: "fixture-image",
    models: imageModels,
    generate: genImage,
  });
  registerVideoProvider({
    name: "fixture-video",
    models: videoModels,
    generate: genVideo,
  });
});
afterEach(clearProviders);

describe("Agent media preferences", () => {
  it("treats agent-native as project auto when a canvas tool is used, including mentions", () => {
    const native = { mode: "agent-native" as const, models: [] };
    expect(resolveImageRequestWithPreference(image, native)).toEqual(
      resolveImageRequestWithPreference(image, { mode: "auto", models: [] }),
    );
    expect(
      resolveImageRequestWithPreference(image, native, ["image/manual"]).model,
    ).toBe("image/manual");
  });
  it("matches canvas payloads and provider args with manual image overrides", async () => {
    const savedImage = resolveImageRequestWithPreference(
      image,
      imagePreference,
    );
    const imageRequest = prepareCanonicalImageRequest(
      resolveImageRequestWithPreference(
        { ...image, aspectRatio: "1:1" },
        imagePreference,
      ),
    );
    const canvasImage = prepareCanonicalImageRequest({
      model: "image/manual",
      prompt: image.prompt,
      aspect_ratio: "1:1",
      resolution: "2k",
      quality: "high",
    });
    expect(savedImage).toMatchObject({
      model: "image/manual",
      ...imagePreference.params,
    });
    expect(toImageJobPayload(imageRequest)).toEqual(
      toImageJobPayload(canvasImage),
    );
    const result = await runImageGenerate(
      { ...image, aspectRatio: "1:1" },
      undefined,
      undefined,
      undefined,
      { configurable: { imageGenerationPreference: imagePreference } },
    );
    expect(result.error).toBeUndefined();
    expect(result).toMatchObject({ imageUrl, width: 1, height: 1 });
    expect(genImage).toHaveBeenCalledWith(canvasImage.params);

    const canvasVideo = prepareCanonicalVideoRequest(
      fromVideoJobPayload({
        model: "video/manual",
        prompt: video.prompt,
        aspect_ratio: "9:16",
        resolution: "1080p",
        duration: 8,
        enable_audio: false,
      }),
    );
    const agentVideo = prepareCanonicalVideoRequest(
      resolveVideoRequestWithPreference(
        { ...video, duration: 4 },
        videoPreference,
      ),
    );
    expect(toVideoJobPayload(agentVideo)).toEqual(
      toVideoJobPayload(canvasVideo),
    );
    expect(
      prepareCanonicalVideoRequest(
        fromVideoJobPayload(toVideoJobPayload(agentVideo)),
      ).params,
    ).toEqual(canvasVideo.params);
    await runVideoGenerate(
      { ...video, duration: 4 },
      undefined,
      undefined,
      videoPreference,
    );
    expect(genVideo).toHaveBeenCalledWith(canvasVideo.params);
    expect(videoPreference.params.duration).toBe(8);
  });

  it("only rejects the tool call for the unavailable medium", async () => {
    const unavailableVideo = { ...videoPreference, models: ["video/gone"] };
    const submitVideo = vi.fn();
    const imageTool = createImageGenerateTool({ preference: imagePreference });
    expect(
      await imageTool.invoke(image, {
        configurable: { videoGenerationPreference: unavailableVideo },
      }),
    ).toMatchObject({ imageUrl });
    expect(
      await runVideoGenerate(video, submitVideo, undefined, unavailableVideo),
    ).toMatchObject({ error: expect.stringContaining("设置偏好") });
    expect(submitVideo).not.toHaveBeenCalled();
    expect(genVideo).not.toHaveBeenCalled();
  });

  it.each(["ZHENZHEN", "custom-relay"])(
    "cleans saved ZHENZHEN video limits and preserves native metadata on %s",
    async (providerId) => {
      const nativeModel = "seedance-2.5-flash-t2v";
      const provider = zhenzhenServerPlugin.createVideoProvider({
        providerId,
        connectionId: "z-video",
        protocol: "openai-video",
        baseUrl: "https://fixture.test",
        capabilities: ["video"],
        models: [nativeModel],
        enabled: true,
      });
      if (!provider) throw new Error("Missing ZHENZHEN fixture provider");
      registerVideoProvider(provider);
      const model = `${provider.name}:${nativeModel}`;
      const stale = { duration: 31, resolution: "1080p", aspectRatio: "2:3" };
      const params = { duration: 8, resolution: "720p", aspectRatio: "9:16" };
      const providerOptions = { zhenzhen: { metadata: { seed: 42 } } };
      const preference = {
        mode: "manual" as const,
        models: [model],
        params: { ...stale, providerOptions },
      };
      const submit = vi.fn(async () => ({ jobId: "zhenzhen-video" }));
      const result = await runVideoGenerate(
        video,
        submit,
        undefined,
        preference,
      );
      expect(result.error).toBeUndefined();
      expect(result.jobId).toBe("zhenzhen-video");
      expect(submit).toHaveBeenLastCalledWith(
        {
          ...video,
          model,
          providerOptions,
        },
        "manual_preference",
      );
      expect(preference.params).toEqual({ ...stale, providerOptions });

      const savedResult = await runVideoGenerate(video, submit, undefined, {
        ...preference,
        params: { ...params, providerOptions },
      });
      expect(savedResult.error).toBeUndefined();
      expect(submit).toHaveBeenLastCalledWith(
        {
          ...video,
          ...params,
          model,
          providerOptions,
        },
        "manual_preference",
      );

      for (const [key, value] of Object.entries(stale)) {
        const rejected = await runVideoGenerate(
          { ...video, [key]: value },
          submit,
          undefined,
          preference,
        );
        expect(rejected.error).toBeUndefined();
      }
      expect(submit).toHaveBeenCalledTimes(2 + Object.keys(stale).length);
    },
  );

  it("ignores saved options in Auto and applies current model defaults and explicit overrides", () => {
    const autoImage = { ...imagePreference, mode: "auto" as const };
    const autoVideo = { ...videoPreference, mode: "auto" as const };
    expect(
      prepareCanonicalImageRequest(
        resolveImageRequestWithPreference(image, autoImage),
      ).params,
    ).toMatchObject({ model: "image/default", resolution: "1k" });
    expect(
      prepareCanonicalVideoRequest(
        resolveVideoRequestWithPreference(video, autoVideo),
      ).params,
    ).toMatchObject({
      model: "video/default",
      duration: 4,
      resolution: "720p",
      aspectRatio: "16:9",
      enableAudio: true,
    });
    expect(
      prepareCanonicalVideoRequest(
        resolveVideoRequestWithPreference(
          { ...video, enableAudio: false },
          autoVideo,
        ),
      ).params.enableAudio,
    ).toBe(false);
    expect(
      prepareCanonicalImageRequest(
        resolveImageRequestWithPreference(
          { ...image, resolution: "2k" },
          autoImage,
        ),
      ).params.resolution,
    ).toBe("2k");
  });

  it("resolves automatic model sources and rejects invalid or ambiguous choices without fallback", async () => {
    const auto = { ...imagePreference, mode: "auto" as const };
    const generate = (model?: string, mentions?: string[]) =>
      runImageGenerate(
        { ...image, model },
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        auto,
        mentions,
      );
    expect(
      await generate(undefined, ["image/manual", "image/manual"]),
    ).toHaveProperty("imageUrl", imageUrl);
    expect(genImage).toHaveBeenLastCalledWith(
      expect.objectContaining({ model: "image/manual", resolution: "1k" }),
    );
    expect(await generate("image/default", ["image/manual"])).toHaveProperty(
      "imageUrl",
      imageUrl,
    );
    expect(genImage).toHaveBeenLastCalledWith(
      expect.objectContaining({ model: "image/default" }),
    );
    expect(await generate("not-registered")).toHaveProperty(
      "error",
      "model_not_found",
    );
    expect(await generate("")).toHaveProperty("error", "model_not_found");
    expect(await generate(undefined, ["not-registered"])).toHaveProperty(
      "error",
      "model_not_found",
    );
    expect(
      await generate(undefined, ["image/default", "image/manual"]),
    ).toHaveProperty("error", "invalid_input");
    clearProviders();
    expect(await generate()).toHaveProperty("error", "model_not_found");
    expect(await runVideoGenerate(video)).toHaveProperty(
      "errorCode",
      "model_not_found",
    );
    expect(genImage).toHaveBeenCalledTimes(2);
    expect(genVideo).not.toHaveBeenCalled();
    expect(auto).toEqual({ ...imagePreference, mode: "auto" });
  });

  it("rejects injected models in queue, direct execution, and the video specialist", async () => {
    const submitImage = vi.fn();
    const submitVideo = vi.fn();
    const config = {
      configurable: { imageGenerationPreference: imagePreference },
    };
    const imageTool = createImageGenerateTool({
      submitImageJob: submitImage,
      preference: imagePreference,
    });
    await expect(
      imageTool.invoke({ ...image, model: "image/default" }, config),
    ).rejects.toThrow(/model/);
    for (const queue of [submitImage, undefined]) {
      expect(
        (
          await runImageGenerate(
            { ...image, model: "image/default" },
            undefined,
            queue,
            undefined,
            config,
          )
        ).summary,
      ).toContain("设置偏好");
    }
    for (const queue of [submitVideo, undefined]) {
      expect(
        (
          await runVideoGenerate(
            { ...video, model: "video/default" },
            queue,
            undefined,
            videoPreference,
          )
        ).summary,
      ).toContain("设置偏好");
    }
    expect(
      await runVideoGenerate(video, submitVideo, undefined, {
        mode: "manual",
        models: ["retired"],
      }),
    ).toMatchObject({
      errorCode: "model_not_found",
      summary: expect.stringContaining("设置偏好"),
    });
    const [subTool] =
      createVideoSubAgent(submitVideo, videoPreference).tools ?? [];
    if (!subTool || typeof subTool === "function" || !("invoke" in subTool))
      throw new Error("Missing specialist video tool");
    await expect(
      subTool.invoke({ ...video, model: "video/default" }),
    ).rejects.toThrow(/model/);
    expect(submitImage).not.toHaveBeenCalled();
    expect(submitVideo).not.toHaveBeenCalled();
    expect(genImage).not.toHaveBeenCalled();
    expect(genVideo).not.toHaveBeenCalled();
    submitVideo.mockResolvedValue({ jobId: "video-job" });
    await subTool.invoke({
      ...video,
      aspectRatio: "16:9",
      duration: 4,
      resolution: "720p",
      enableAudio: true,
    });
    expect(submitVideo).toHaveBeenCalledWith(
      expect.objectContaining({
        ...video,
        model: "video/manual",
        ...videoPreference.params,
      }),
      "manual_preference",
    );
  });

  it("directs a structured model mention to settings without enqueueing", async () => {
    const submitImageJob = vi.fn();
    const tool = createImageGenerateTool({
      submitImageJob,
      preference: imagePreference,
      mentionedModelIds: ["image/default"],
    });
    expect(await tool.invoke(image)).toMatchObject({
      summary: expect.stringContaining("设置偏好"),
    });
    expect(submitImageJob).not.toHaveBeenCalled();
  });

  it("rejects explicit unsupported auto options and unavailable manual models", () => {
    expect(() =>
      prepareCanonicalImageRequest(
        resolveImageRequestWithPreference(
          { ...image, resolution: "4k" },
          { ...imagePreference, mode: "auto" },
        ),
      ),
    ).toThrow(/resolution/);
    expect(() =>
      prepareCanonicalVideoRequest(
        resolveVideoRequestWithPreference(
          { ...video, model: "video/manual", duration: 7 },
          { ...videoPreference, mode: "auto" },
        ),
      ),
    ).toThrow(/4, 8/);
    expect(() =>
      resolveImageRequestWithPreference(image, {
        ...imagePreference,
        models: ["gone"],
      }),
    ).toThrow(/设置偏好/);
    expect(() =>
      resolveVideoRequestWithPreference(video, {
        ...videoPreference,
        models: ["gone"],
      }),
    ).toThrow(/设置偏好/);
  });
});

it("uses canonical model defaults for omitted manual settings", async () => {
  const imageResult = await createImageGenerateTool({
    preference: { mode: "manual", models: ["image/default"] },
  }).invoke(image);
  expect(imageResult.error).toBeUndefined();
  expect(imageResult.generationDetails).toMatchObject({
    selected: {},
    effective: { resolution: "1k" },
    submission: "submitted",
  });
  const videoResult = await createVideoGenerateTool({
    preference: { mode: "manual", models: ["video/default"] },
  }).invoke({ ...video, duration: "8" });
  expect(videoResult.generationDetails).toMatchObject({
    selected: {},
    effective: { duration: 4 },
    submission: "submitted",
  });
});

it("preserves supported saved output settings and discards unavailable edit formats", () => {
  const id = "fixture:format-model";
  const formatModel = {
    ...imageModels[0],
    id,
    displayName: "Format fixture",
    description: "Format fixture",

    imageCapabilities: {
      outputFormats: ["webp", "gif", "svg"] as const,
      qualities: ["auto", "high"],
      resolutions: ["auto", "1k"],
      inputModes: ["text-to-image", "image-to-image"] as const,
      maxOutputs: 1,
      maxInputImages: 1,
      backgrounds: ["auto", "transparent"] as const,
      supportsOutputCompression: true,
      complexityLevels: ["medium"] as const,
      moderationLevels: ["auto", "low"] as const,
      thinkingLevels: ["minimal", "high"] as const,
      gif: {
        modes: ["text-to-image"] as const,
        frameCountRange: [2, 16] as const,
        minFrameDurationMs: 20,
      },
      svg: {
        modes: ["text-to-image"] as const,
        reasoningEfforts: ["medium", "high"] as const,
      },
    },
  };
  registerImageProvider({
    name: "fixture-formats",
    models: [formatModel],
    generate: genImage,
  });
  const edit = { ...image, inputImages: [imageUrl] };
  const base = { mode: "manual" as const, models: [id] };
  const webp = {
    outputFormat: "webp" as const,
    resolution: "auto",
    quality: "auto",
    background: "transparent" as const,
    outputCompression: 83,
    complexity: "medium" as const,
    moderation: "auto" as const,
    thinkingLevel: "minimal" as const,
  };
  expect(
    resolveImageRequestWithPreference(edit, { ...base, params: webp }),
  ).toEqual({ ...image, model: id, inputImages: [imageUrl], ...webp });
  const gif = {
    outputFormat: "gif" as const,
    frameCount: 6,
    frameDurationMs: 400,
  };
  const svg = {
    outputFormat: "svg" as const,
    svg: { reasoning: { effort: "medium" as const } },
  };
  for (const params of [gif, svg]) {
    expect(
      resolveImageRequestWithPreference(image, { ...base, params }),
    ).toEqual({ ...image, model: id, ...params });
    expect(
      resolveImageRequestWithPreference(edit, { ...base, params }),
    ).toEqual({ ...image, model: id, inputImages: [imageUrl] });
  }
});

it("applies only compatible one-off overrides on the locked connection", () => {
  const id = "openai/locked:gpt-image-1";
  const other = "openai/other:gpt-image-1";
  const fixture = {
    ...imageModels[0],
    id,
    displayName: "GPT Image fixture",
    description: "GPT Image fixture",
    imageCapabilities: {
      ...imageModels[0]?.imageCapabilities,
      inputModes: ["text-to-image"] as const,
      outputFormats: ["jpg", "png"] as const,
      backgrounds: ["opaque", "transparent"] as const,
      qualities: ["medium"],
      resolutions: ["1k", "2k"],
      maxOutputs: 1,
      supportsOutputCompression: true,
      supportsExactSize: true,
    },
  };
  registerImageProvider({
    name: "openai/locked",
    models: [fixture],
    generate: genImage,
  });
  registerImageProvider({
    name: "openai/other",
    models: [{ ...fixture, id: other }],
    generate: genImage,
  });
  const params = Object.freeze({
    outputFormat: "jpg" as const,
    outputCompression: 80,
    aspectRatio: "16:9",
    quality: "medium",
    resolution: "1k",
  });
  const preference = { mode: "manual" as const, models: [id], params };
  const merge = (
    options: Parameters<typeof resolveImageRequestWithPreference>[0],
  ) => resolveImageRequestWithPreference(options, preference);
  expect(merge({ ...image, background: "transparent" })).toEqual({
    ...image,
    model: id,
    background: "transparent",
    outputFormat: "png",
    aspectRatio: "16:9",
    quality: "medium",
    resolution: "1k",
  });
  expect(merge(image)).toEqual({ ...image, model: id, ...params });
  expect(
    merge({ ...image, aspectRatio: "1:1", resolution: "2k" }),
  ).toMatchObject({
    model: id,
    aspectRatio: "1:1",
    resolution: "2k",
    quality: "medium",
  });
  const sized = merge({ ...image, size: "1024x1024" });
  expect(sized).toMatchObject({ model: id, size: "1024x1024" });
  expect(sized).not.toHaveProperty("aspectRatio");
  for (const overrides of [
    { background: "transparent", outputFormat: "jpg" },
    { outputFormat: "png", outputCompression: 80 },
    { size: "1024x1024", aspectRatio: "1:1" },
  ] as const) {
    expect(() => merge({ ...image, ...overrides })).toThrow(
      expect.objectContaining({ code: "unsupported_option" }),
    );
  }
  expect(() => merge({ ...image, model: other })).toThrow(/无法切换生成模型/);
  expect(() =>
    resolveImageRequestWithPreference(image, preference, [other]),
  ).toThrow(/选择提及的生图模型/);
  expect(() =>
    resolveImageRequestWithPreference(
      { ...image, background: "transparent" },
      imagePreference,
    ),
  ).toThrow(
    expect.objectContaining({
      code: "unsupported_option",
      message: expect.stringMatching(
        /锁定模型 image\/manual.*不会自动切换模型.*设置偏好.*自动模式/,
      ),
    }),
  );
});
