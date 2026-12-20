import { setTimeout as delay } from "node:timers/promises";
import { ZhenzhenImageProvider } from "@zora/addon-zhenzhen/server/image-adapter";
import { getZhenzhenVideoModel } from "@zora/addon-zhenzhen/server/video-models";
import { ZhenzhenVideoProvider } from "@zora/addon-zhenzhen/server/video-provider";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { z } from "zod/v4";
import { createMediaTaskAdapterFactory } from "../../../apps/server/src/agent/media-task-adapter.js";
import {
  createImageGenerateTool,
  runImageGenerate,
} from "../../../apps/server/src/agent/tools/image-generate.js";
import {
  createVideoGenerateTool,
  runVideoGenerate,
} from "../../../apps/server/src/agent/tools/video-generate.js";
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
  registerImageProvider,
  registerVideoProvider,
} from "../../../apps/server/src/generation/providers/registry.js";
import { downloadImageBuffer } from "../../../apps/server/src/generation/utils.js";
import { fromVideoJobPayload } from "../../../apps/server/src/generation/video-request-service.js";
import {
  prepareCanonicalVideoRequest,
  toVideoJobPayload,
} from "../../../apps/server/src/generation/video-request-service.js";
import { ONE_PIXEL_PNG } from "../helpers/provider-fixtures.js";

vi.mock("node:timers/promises", () => ({ setTimeout: vi.fn() }));
vi.mock(
  "../../../apps/server/src/generation/utils.js",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../apps/server/src/generation/utils.js")
    >()),
    downloadImageBuffer: vi.fn(),
  }),
);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  vi.mocked(delay).mockImplementation(async (ms = 0) => {
    vi.setSystemTime(Date.now() + ms);
  });
});
afterEach(() => {
  clearProviders();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it("returns actionable GIF validation to the Agent before creating or polling a job", async () => {
  const model = "relay:gpt-image-2.6-flare";
  const preference = {
    mode: "manual" as const,
    models: [model],
    params: {
      outputFormat: "gif" as const,
      resolution: "1k",
      frameCount: 8,
    },
  };
  const f = fixture({ imageGenerationPreference: preference });
  const fetchMock = vi.fn<typeof fetch>();
  registerImageProvider(
    new OpenAIImageProvider("key", "https://relay.example/v1", {
      name: "relay",
      models: [{ id: model, displayName: "Flare", description: "GIF model" }],
      fetch: fetchMock,
    }),
  );
  const result = await runImageGenerate(
    {
      ...f.input,
      model,
      outputFormat: "gif",
      resolution: "1k",
      frameCount: 8,
    },
    undefined,
    f.tasks.submitImageJob,
    undefined,
    { configurable: { imageGenerationPreference: preference } },
  );
  expect(result).toMatchObject({
    generationDetails: { submission: "not_submitted", effective: {} },
    errorCode: "invalid_gif_size",
    error: expect.stringContaining("尚未向供应商发起生成"),
  });
  expect(result.error).toContain("先说明");
  expect(f.createJob).not.toHaveBeenCalled();
  expect(f.getJobAdmin).not.toHaveBeenCalled();
  expect(fetchMock).not.toHaveBeenCalled();
});

it("lets the Agent submit a GIF job with an inferred image 2.6 alias", async () => {
  const model = "relay/image:zhenzhen-image-g-v2.6-lowprice";
  const preference = {
    mode: "manual" as const,
    models: [model],
    params: {
      outputFormat: "gif" as const,
      frameCount: 6,
      frameDurationMs: 400,
    },
  };
  const f = fixture({ imageGenerationPreference: preference });
  registerImageProvider(
    new OpenAIImageProvider("key", "https://relay.example/v1", {
      name: "relay/image",
      models: [
        { id: model, displayName: "Lowprice", description: "Image model" },
      ],
      modelMap: { [model]: "zhenzhen-image-g-v2.6-lowprice" },
    }),
  );
  const submitImageJob = f.tasks.submitImageJob;
  if (!submitImageJob) throw new Error("Image job adapter unavailable");
  const tool = createImageGenerateTool({ submitImageJob, preference });
  await tool.invoke({ title: f.input.title, prompt: f.input.prompt });

  expect(f.createJob).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({
      payload: expect.objectContaining({
        model,
        output_format: "gif",
        resolution: "auto",
        frame_count: 6,
        frame_duration_ms: 400,
      }),
    }),
  );
});

function fixture(
  preferences: Pick<
    import("../../../apps/server/src/agent/media-task-adapter.js").MediaRun,
    | "imageGenerationPreference"
    | "videoGenerationPreference"
    | "mentionedImageModels"
    | "canvasVisibleBounds"
  > = {},
  registerFixtureVideo = true,
) {
  if (registerFixtureVideo)
    registerVideoProvider({
      name: "fixture-video",
      models: [
        {
          id: "video-model",
          displayName: "Video",
          description: "Fixture video",
        },
      ],
      generate: vi.fn(),
    });
  registerImageProvider({
    name: "fixture-image",
    models: [
      {
        id: "image-model",
        displayName: "Fixture image",
        description: "",
        imageCapabilities: {
          outputFormats: ["png", "jpg", "webp", "gif"],
          qualities: ["high"],
          resolutions: ["1k", "2k", "4k", "auto"],
          inputModes: ["text-to-image", "image-to-image"],
          maxInputImages: 16,
          maxOutputs: 1,
          backgrounds: ["auto", "opaque", "transparent"],
          supportsOutputCompression: true,
          complexityLevels: ["low", "medium", "high"],
        },
      },
    ],
    generate: vi.fn(),
  });
  const controller = new AbortController();
  const createJob = vi.fn().mockResolvedValue({ id: "job" });
  const cancelJob = vi.fn().mockResolvedValue(undefined);
  const getJobAdmin = vi.fn().mockResolvedValue({
    status: "succeeded",
    result: {
      asset_id: "asset",
      canvas_node_id: "agent-job",
      signed_url: "https://media.test/result",
      width: 1200,
      height: 800,
      mime_type: "image/webp",
    },
  });
  const uploadFile = vi.fn().mockResolvedValue({
    url: "http://localhost:4001/api/uploads/asset/file",
    asset: { id: "asset" },
  });
  const onCanvasSync = vi.fn();
  const query = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    single: vi.fn().mockResolvedValue({ data: { id: "workspace" } }),
    maybeSingle: vi
      .fn()
      .mockResolvedValue({ data: { projects: { workspace_id: "workspace" } } }),
  };
  const tasks = createMediaTaskAdapterFactory({
    createUserClient: () => ({ from: () => query }) as never,
    jobService: { createJob, cancelJob, getJobAdmin } as never,
    uploadService: { uploadFile } as never,
    onCanvasSync,
  })({
    runId: "run",
    userId: "user",
    accessToken: "local",
    canvasId: "canvas",
    sessionId: "session",
    signal: controller.signal,
    ...preferences,
  });
  const input = { prompt: "Generate", title: "Image", model: "image-model" };
  return {
    controller,
    tasks,
    createJob,
    cancelJob,
    getJobAdmin,
    uploadFile,
    onCanvasSync,
    input,
  };
}

it("cancels a media job created while the Agent is being stopped", async () => {
  const f = fixture();
  f.createJob.mockImplementationOnce(async () => {
    f.controller.abort();
    return { id: "job" };
  });
  await expect(f.tasks.submitImageJob?.(f.input)).rejects.toThrow();
  expect(f.cancelJob).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ id: "user" }),
    "job",
  );
  expect(f.getJobAdmin).not.toHaveBeenCalled();
});

it("keeps placement metadata out of image idempotency and vendor params", async () => {
  const f = fixture({
    canvasVisibleBounds: { x: 0, y: 0, width: 800, height: 600 },
  });
  await f.tasks.submitImageJob?.({
    ...f.input,
    referenceAssetIds: ["asset-a"],
  });
  const first = f.createJob.mock.lastCall?.[1];
  f.createJob.mockClear();
  const moved = fixture({
    canvasVisibleBounds: { x: 1000, y: 500, width: 800, height: 600 },
  });
  await moved.tasks.submitImageJob?.({
    ...moved.input,
    referenceAssetIds: ["asset-b"],
  });
  const second = moved.createJob.mock.lastCall?.[1];
  expect(first?.idempotencyKey).toBe(second?.idempotencyKey);
  expect(first?.payload).toMatchObject({
    placement: {
      run_id: "run",
      reference_asset_ids: ["asset-a"],
      visible_bounds: { x: 0, y: 0, width: 800, height: 600 },
    },
  });
  expect(second?.payload).toMatchObject({
    placement: {
      reference_asset_ids: ["asset-b"],
      visible_bounds: { x: 1000, y: 500, width: 800, height: 600 },
    },
  });
  await moved.tasks.submitVideoJob?.({
    prompt: "Move",
    model: "video-model",
    referenceAssetIds: ["asset-b", "asset-b", ""],
  });
  const video = moved.createJob.mock.lastCall?.[1].payload;
  expect(video).toMatchObject({
    placement: {
      run_id: "run",
      reference_asset_ids: ["asset-b"],
      visible_bounds: { x: 1000, y: 500, width: 800, height: 600 },
    },
  });
  for (const params of [
    fromImageJobPayload(first?.payload).params,
    fromVideoJobPayload(video),
  ]) {
    for (const key of [
      "placement",
      "visible_bounds",
      "reference_asset_ids",
      "referenceAssetIds",
      "run_id",
    ]) {
      expect(params).not.toHaveProperty(key);
    }
  }
});

it("does not cancel a completed media job when the run stops", async () => {
  const f = fixture();
  await expect(f.tasks.submitImageJob?.(f.input)).resolves.toMatchObject({
    jobId: "job",
    assetId: "asset",
  });
  f.controller.abort();
  expect(f.cancelJob).not.toHaveBeenCalled();
});

it("blocks stale Agent submissions after the plugin is disabled", async () => {
  const f = fixture();
  await expect(
    f.tasks.submitImageJob?.({
      ...f.input,
      model: "ZHENZHEN/z-image:zhenzhen-image-g-v2.6-flare",
    }),
  ).rejects.toMatchObject({ code: "model_not_found" });
  await expect(
    f.tasks.submitVideoJob?.({
      prompt: "test",
      model: "ZHENZHEN/z-video:MiniMax-H3",
    }),
  ).rejects.toMatchObject({ code: "model_not_found" });
  expect(f.createJob).not.toHaveBeenCalled();
});

it("queues two capability-driven Auto choices per medium with canvas-equivalent payloads", async () => {
  const still = {
    prompt: "Generate",
    title: "Image",
    model: "image-model",
    resolution: "1k",
  };
  const gif = {
    ...still,
    model: "relay/image:gpt-image-2.6-flare",
    outputFormat: "gif" as const,
    resolution: "auto",
    frameCount: 6,
    frameDurationMs: 400,
  };
  const profile = getZhenzhenVideoModel("seedance-2.0-standard-multi");
  if (!profile) throw new Error("Missing video fixture profile");
  const richVideo = "ZHENZHEN/z-video:seedance-2.0-standard-multi";
  const modes = {
    imageGenerationPreference: {
      mode: "auto" as const,
      models: ["offline-image"],
      params: { quality: "low", resolution: "4k" },
    },
    videoGenerationPreference: {
      mode: "auto" as const,
      models: ["offline-video"],
      params: { duration: 20, aspectRatio: "9:16" },
    },
  };
  const original = structuredClone(modes);
  const f = fixture(modes, false);
  const fetchMock = vi.fn<typeof fetch>();
  registerImageProvider(
    new OpenAIImageProvider("mock", "https://fixture.invalid/v1", {
      name: "relay/image",
      models: [
        { id: gif.model, displayName: "Flare", description: "Animated output" },
      ],
      modelMap: { [gif.model]: "gpt-image-2.6-flare" },
      fetch: fetchMock,
    }),
  );
  const upscaler = "ZHENZHEN/z-video:zhenzhen-upscaler";
  const finalize = "fixture-finalize";
  const providerVideo = vi.fn(async (_params: unknown) => ({
    url: "https://fixture.invalid/file.mp4",
    mimeType: "video/mp4",
    width: 1280,
    height: 720,
    durationSeconds: 5,
  }));
  registerVideoProvider({
    name: "fixture-video",
    models: [
      {
        id: "video-text",
        displayName: "Video text",
        description: "Text only",
        capabilities: {
          textToVideo: true,
          imageToVideo: false,
          audio: false,
          videoToVideo: false,
        },
        limits: {
          maxDuration: 4,
          maxResolution: "720p",
          maxInputImages: 0,
          allowedDurations: [4],
          allowedResolutions: ["720p"],
          allowedAspectRatios: ["16:9"],
        },
      },
      {
        id: richVideo,
        displayName: "Video reference",
        description: "Image and audio",
      },
      { id: upscaler, displayName: "Upscale", description: "Not a generator" },
      { id: finalize, displayName: "Finalize", description: "Not a generator" },
    ] as (
      | import("../../../apps/server/src/generation/types.js").ModelInfo
      | import("../../../apps/server/src/generation/types.js").VideoModelInfo
    )[],
    getModelDetails: (id) =>
      id === richVideo
        ? profile
        : id === upscaler
          ? getZhenzhenVideoModel("zhenzhen-upscaler")
          : id === finalize
            ? { rules: { operation: "finalize" } }
            : undefined,
    generate: providerVideo,
  });
  const { submitImageJob, submitVideoJob } = f.tasks;
  if (!submitImageJob || !submitVideoJob)
    throw new Error("Missing mock queue adapters");
  const imageTool = createImageGenerateTool({
    submitImageJob,
    preference: modes.imageGenerationPreference,
  });
  const videoTool = createVideoGenerateTool({
    submitVideoJob,
    preference: modes.videoGenerationPreference,
  });
  const imageSchema = z.toJSONSchema(imageTool.schema);
  expect(imageSchema.properties?.model).toMatchObject({
    description: expect.stringContaining("GIF"),
    enum: [still.model, gif.model],
  });
  expect(imageSchema.required).not.toContain("model");
  const videoSchema = z.toJSONSchema(videoTool.schema);
  const modelField = videoSchema.properties?.model;
  expect(videoSchema.required).not.toContain("model");
  expect(modelField).toMatchObject({ enum: ["video-text", richVideo] });
  for (const capability of [
    "video-text; text-to-video",
    "image-to-video",
    "enableAudio",
    "providerOptions.zhenzhen.metadata",
  ]) {
    expect(modelField).toMatchObject({
      description: expect.stringContaining(capability),
    });
  }
  expect(JSON.stringify(modelField)).not.toContain(upscaler);
  expect(JSON.stringify(modelField)).not.toContain(finalize);
  for (const input of [still, gif]) await imageTool.invoke(input);
  const clip = {
    title: "Clip",
    prompt: "Move",
    model: "video-text",
    duration: 4,
    aspectRatio: "16:9",
  };
  const reference = {
    ...clip,
    model: richVideo,
    duration: 5,
    resolution: "720p",
    inputImages: ["https://fixture.invalid/ref.png"],
    enableAudio: true,
  };
  for (const input of [clip, reference]) {
    await videoTool.invoke(input);
    expect(await runVideoGenerate(input)).toHaveProperty("videoUrl");
    expect(providerVideo).toHaveBeenLastCalledWith(
      prepareCanonicalVideoRequest(input).params,
    );
  }
  const payloads = f.createJob.mock.calls.map(([, job]) => job.payload);
  expect(payloads).toEqual([
    ...[still, { ...gif, aspectRatioMode: "provider" }].map((input) =>
      toImageJobPayload(prepareCanonicalImageRequest(input), {
        title: input.title,
        placement: { run_id: "run" },
      }),
    ),
    ...[clip, reference].map((input) =>
      toVideoJobPayload(prepareCanonicalVideoRequest(input), {
        title: input.title,
        placement: { run_id: "run" },
      }),
    ),
  ]);
  expect(f.createJob.mock.calls[0]?.[1].idempotencyKey).not.toBe(
    f.createJob.mock.calls[1]?.[1].idempotencyKey,
  );
  expect(
    await imageTool.invoke({ ...still, resolution: "unsupported" }),
  ).toHaveProperty("errorCode", "unsupported_option");
  for (const invalid of [
    { duration: 8 },
    { aspectRatio: "9:16" },
    { resolution: "1080p" },
    { enableAudio: true },
  ]) {
    expect(await videoTool.invoke({ ...clip, ...invalid })).toHaveProperty(
      "errorCode",
      "invalid_input",
    );
  }
  await expect(videoTool.invoke({ ...clip, model: upscaler })).rejects.toThrow(
    /model/,
  );
  await expect(
    f.tasks.submitVideoJob?.({ ...clip, model: finalize }),
  ).rejects.toMatchObject({ code: "model_not_found" });
  expect(f.createJob).toHaveBeenCalledTimes(4);
  expect(fetchMock).not.toHaveBeenCalled();
  expect(modes).toEqual(original);
});

it("preserves image idempotency, payload mapping and result metadata", async () => {
  const f = fixture();
  expect(
    await f.tasks.submitImageJob?.({
      ...f.input,
      inputImages: ["reference"],
      outputFormat: "png",
      background: "transparent",
      complexity: "medium",
    }),
  ).toMatchObject({
    generationDetails: { submission: "queued" },
    jobId: "job",
    assetId: "asset",
    canvasNodeId: "agent-job",
    imageUrl: "https://media.test/result",
    width: 1200,
    height: 800,
    mimeType: "image/webp",
  });
  await f.tasks.submitImageJob?.({
    ...f.input,
    title: "Different display title",
    inputImages: ["reference"],
    outputFormat: "png",
    background: "transparent",
    complexity: "medium",
  });
  expect(f.createJob.mock.calls[0]?.[1].idempotencyKey).toBe(
    f.createJob.mock.calls[1]?.[1].idempotencyKey,
  );
  expect(f.createJob.mock.calls[0]?.[1]).toMatchObject({
    workspaceId: "workspace",
    canvasId: "canvas",
    payload: {
      input_images: ["reference"],
      output_format: "png",
      background: "transparent",
      complexity: "medium",
    },
  });
});

it("submits each requested image as an independent single-image job", async () => {
  const f = fixture();
  const submit = f.tasks.submitImageJob;
  if (!submit) throw new Error("Image job adapter unavailable");

  await submit({ ...f.input, prompt: "A red cat" });
  await submit({ ...f.input, prompt: "A blue cat" });

  expect(f.createJob).toHaveBeenCalledTimes(2);
  expect(f.createJob.mock.calls.map(([, job]) => job.payload)).toEqual([
    expect.objectContaining({ prompt: "A red cat" }),
    expect.objectContaining({ prompt: "A blue cat" }),
  ]);
  expect(f.createJob.mock.calls.every(([, job]) => !("n" in job.payload))).toBe(
    true,
  );
});

it("hands slow images back to the background worker after the existing wait budget", async () => {
  const f = fixture();
  f.getJobAdmin.mockResolvedValue({ status: "running" });
  expect(await f.tasks.submitImageJob?.(f.input)).toMatchObject({
    generationDetails: { submission: "queued" },
    jobId: "job",
    pending: true,
  });
  expect(Date.now()).toBe(60_000);
});

it.each(["timeout", "status unavailable"])(
  "keeps the handed-off image job running when the text reply is stopped after %s",
  async (reason) => {
    const f = fixture();
    if (reason === "timeout")
      f.getJobAdmin.mockResolvedValue({ status: "running" });
    else
      f.getJobAdmin.mockRejectedValue(
        new Error("Status temporarily unavailable"),
      );
    expect(await f.tasks.submitImageJob?.(f.input)).toMatchObject({
      pending: true,
    });
    f.controller.abort();
    expect(f.cancelJob).not.toHaveBeenCalled();
  },
);

it("waits through retriable video failures and retains the ten-minute timeout", async () => {
  const f = fixture();
  f.getJobAdmin.mockResolvedValue({
    status: "failed",
    attempt_count: 1,
    max_attempts: 3,
  });
  expect(
    await f.tasks.submitVideoJob?.({ prompt: "Video", model: "video-model" }),
  ).toMatchObject({
    jobId: "job",
    error: "Job timed out after 600s",
    generationDetails: { submission: "queued" },
  });
  expect(Date.now()).toBe(600_000);
});

it("hands both queued jobs back to background polling after a status read fails", async () => {
  const f = fixture();
  f.getJobAdmin.mockRejectedValue(new Error("Status temporarily unavailable"));
  const image = await f.tasks.submitImageJob?.(f.input);
  const video = await f.tasks.submitVideoJob?.({
    prompt: "Video",
    model: "video-model",
  });
  for (const result of [image, video]) {
    expect(result).toMatchObject({
      jobId: "job",
      pending: true,
      generationDetails: { submission: "queued" },
    });
    expect(result?.error).toBeUndefined();
  }
});

it.each(["canceled", "dead_letter", "failed"])(
  "returns terminal %s job failures",
  async (status) => {
    const f = fixture();
    f.getJobAdmin.mockResolvedValue({
      status,
      job_type: "image_generation",
      attempt_count: 3,
      max_attempts: 3,
      error_message: "Failed generation",
    });
    expect(await f.tasks.submitImageJob?.(f.input)).toMatchObject({
      generationDetails: { submission: "queued" },
      jobId: "job",
      error: "Failed generation",
    });
  },
);

it("returns a worker-created workflow video and refreshes the canvas", async () => {
  const f = fixture();
  f.getJobAdmin.mockResolvedValue({
    status: "succeeded",
    result: {
      canvas_node_id: "agent-video-job",
      asset_id: "video-asset",
      signed_url: "https://media.test/result",
      width: 1200,
      height: 800,
      mime_type: "video/mp4",
    },
  });
  const result = await f.tasks.submitVideoJob?.({
    prompt: "Video",
    model: "video-model",
    title: "Title",
    inputImages: ["source"],
    enableAudio: true,
  });
  expect(result).toMatchObject({
    canvasNodeId: "agent-video-job",
    assetId: "video-asset",
    videoUrl: "https://media.test/result",
  });
  expect(f.onCanvasSync).toHaveBeenCalledWith("canvas", "run");
});

it("still returns generated video when canvas insertion fails", async () => {
  const f = fixture();
  f.getJobAdmin.mockResolvedValue({
    status: "succeeded",
    result: {
      canvas_insert_error: "素材已保存，画布不可用",
      signed_url: "https://media.test/result",
      width: 1200,
      height: 800,
      mime_type: "video/mp4",
    },
  });
  expect(
    await f.tasks.submitVideoJob?.({ prompt: "Video", model: "video-model" }),
  ).toMatchObject({
    videoUrl: "https://media.test/result",
    canvasInsertError: "素材已保存，画布不可用",
  });
  expect(f.onCanvasSync).not.toHaveBeenCalled();
});

it("reuses a video already inserted by the worker and only refreshes the canvas", async () => {
  registerAllProviders(
    loadServerEnv(
      {
        providerConnections: [
          {
            providerId: "ZHENZHEN",
            connectionId: "z-video",
            protocol: "openai-video",
            baseUrl: "https://api.seedance.nz/v1",
            apiKey: "test-key",
            capabilities: ["video"],
            models: ["zhenzhen-video-v31-fast"],
            enabled: true,
          },
        ],
      },
      {},
    ),
  );
  const model = "ZHENZHEN/z-video:zhenzhen-video-v31-fast";
  const f = fixture(
    { videoGenerationPreference: { mode: "manual", models: [model] } },
    false,
  );
  const result = await f.tasks.submitVideoJob?.({
    prompt: "Video",
    model,
    title: "A cat",
  });
  expect(result).toMatchObject({
    canvasNodeId: "agent-job",
    videoUrl: "https://media.test/result",
  });
  expect(f.onCanvasSync).toHaveBeenCalledWith("canvas", "run");
  expect(f.createJob).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({
      payload: expect.objectContaining({ title: "A cat" }),
    }),
  );
});

it("aborts polling promptly without canceling the worker's independent job", async () => {
  const f = fixture();
  vi.mocked(delay).mockImplementation(
    (_ms, _value, options) =>
      new Promise((_resolve, reject) => {
        options?.signal?.addEventListener(
          "abort",
          () => reject(new Error("aborted")),
          { once: true },
        );
      }),
  );
  const pending = f.tasks.submitImageJob?.(f.input);
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  f.controller.abort();
  await expect(pending).rejects.toThrow("aborted");
  expect(f.getJobAdmin).not.toHaveBeenCalled();
});

it("passes cancellation into image downloads and avoids upload after cancellation", async () => {
  const f = fixture();
  vi.mocked(downloadImageBuffer).mockImplementation(async () => {
    f.controller.abort(new Error("Canceled download"));
    return Buffer.from("image");
  });
  await expect(
    f.tasks.persistImage?.(
      "https://image.test/generated",
      "image/png",
      "Prompt",
    ),
  ).rejects.toThrow("Canceled download");
  expect(downloadImageBuffer).toHaveBeenCalledWith(
    "https://image.test/generated",
    expect.any(String),
    f.controller.signal,
  );
  expect(f.uploadFile).not.toHaveBeenCalled();
});

it("does not insert a completed video after cancellation during a status query", async () => {
  const f = fixture();
  f.getJobAdmin.mockImplementation(async () => {
    f.controller.abort(new Error("Canceled status query"));
    return {
      status: "succeeded",
      result: { signed_url: "https://media.test/video" },
    };
  });
  await expect(
    f.tasks.submitVideoJob?.({ prompt: "Video", model: "video-model" }),
  ).rejects.toThrow("Canceled status query");
  expect(f.onCanvasSync).not.toHaveBeenCalled();
});

it("retries a failed result download without submitting a new generation", async () => {
  const f = fixture();
  vi.mocked(downloadImageBuffer)
    .mockReset()
    .mockRejectedValueOnce(new TypeError("Network failure"))
    .mockResolvedValue(Buffer.from("image"));
  expect(
    await f.tasks.persistImage?.(
      "https://image.test/generated",
      "image/png",
      "Prompt",
    ),
  ).toEqual({
    url: "http://localhost:4001/api/uploads/asset/file",
    assetId: "asset",
  });
  expect(downloadImageBuffer).toHaveBeenCalledTimes(2);
  expect(f.createJob).not.toHaveBeenCalled();
  expect(f.uploadFile).toHaveBeenCalledOnce();
  expect(delay).toHaveBeenCalledWith(1000, undefined, {
    signal: f.controller.signal,
  });
});

it("stops download retries after three attempts", async () => {
  const f = fixture();
  vi.mocked(downloadImageBuffer)
    .mockReset()
    .mockRejectedValue(new TypeError("Network failure"));
  await expect(
    f.tasks.persistImage?.(
      "https://image.test/generated",
      "image/png",
      "Prompt",
    ),
  ).rejects.toThrow("Network failure");
  expect(downloadImageBuffer).toHaveBeenCalledTimes(3);
  expect(f.uploadFile).not.toHaveBeenCalled();
  expect(Date.now()).toBe(3000);
});

it("does not retry malformed inline image data", async () => {
  const f = fixture();
  vi.mocked(downloadImageBuffer)
    .mockReset()
    .mockRejectedValue(new Error("Invalid image data"));
  await expect(
    f.tasks.persistImage?.(
      "data:image/png;base64,invalid",
      "image/png",
      "Prompt",
    ),
  ).rejects.toThrow("Invalid image data");
  expect(downloadImageBuffer).toHaveBeenCalledOnce();
  expect(delay).not.toHaveBeenCalled();
});

it("cancels during download retry backoff", async () => {
  const f = fixture();
  vi.mocked(downloadImageBuffer)
    .mockReset()
    .mockRejectedValue(new TypeError("Network failure"));
  vi.mocked(delay).mockImplementation(async (_ms, _value, options) => {
    f.controller.abort(new Error("Canceled retry"));
    options?.signal?.throwIfAborted();
  });
  await expect(
    f.tasks.persistImage?.(
      "https://image.test/generated",
      "image/png",
      "Prompt",
    ),
  ).rejects.toThrow("Canceled retry");
  expect(downloadImageBuffer).toHaveBeenCalledOnce();
  expect(f.uploadFile).not.toHaveBeenCalled();
});

it("creates canonical queue payloads from both manual preferences", async () => {
  const f = fixture({
    imageGenerationPreference: {
      mode: "manual",
      models: ["image-model"],
      params: { resolution: "2k", aspectRatio: "16:9" },
    },
    videoGenerationPreference: {
      mode: "manual",
      models: ["video-model"],
      params: { duration: 8, resolution: "1080p", aspectRatio: "9:16" },
    },
  });
  await f.tasks.submitImageJob?.({ ...f.input, aspectRatio: "1:1" });
  await f.tasks.submitVideoJob?.({
    prompt: "Test video",
    model: "video-model",
  });
  expect(f.createJob.mock.calls.map(([, job]) => job)).toEqual([
    expect.objectContaining({
      jobType: "image_generation",
      payload: expect.objectContaining({
        model: "image-model",
        resolution: "2k",
        aspect_ratio: "16:9",
      }),
    }),
    expect.objectContaining({
      jobType: "video_generation",
      payload: expect.objectContaining({
        model: "video-model",
        duration: 8,
        resolution: "1080p",
        aspect_ratio: "9:16",
      }),
    }),
  ]);
});

it.each([
  { edit: false, selectedRatio: "2:3", candidate: "1:1", wireRatio: "2:3" },
  { edit: true, selectedRatio: "2:3", candidate: "1:1", wireRatio: "2:3" },
  { edit: true, selectedRatio: "auto", candidate: "1:1", wireRatio: "1:1" },
  { edit: true, selectedRatio: "auto", candidate: "16:9", wireRatio: "16:9" },
  {
    edit: false,
    selectedRatio: "auto",
    candidate: undefined,
    wireRatio: "auto",
  },
  {
    edit: true,
    selectedRatio: "auto",
    candidate: undefined,
    wireRatio: "auto",
  },
  {
    edit: false,
    selectedRatio: undefined,
    candidate: "16:9",
    wireRatio: "1:1",
  },
])(
  "matches JSON/multipart and snapshots: edit=$edit selected=$selectedRatio candidate=$candidate wire=$wireRatio",
  async ({ edit, selectedRatio, candidate, wireRatio }) => {
    const native = "gemini-nano-banana-2.1";
    const model = `comfyui/conn-private-fixture:${native}`;
    const selected = {
      ...(selectedRatio !== undefined ? { aspectRatio: selectedRatio } : {}),
      resolution: "auto",
      quality: "high",
    };
    const preference = {
      mode: "manual" as const,
      models: [model],
      params: selected,
    };
    const { tasks, input, createJob } = fixture({
      imageGenerationPreference: preference,
    });
    const png = Buffer.from(ONE_PIXEL_PNG, "base64");
    vi.mocked(downloadImageBuffer).mockResolvedValue(png);
    const reference = `data:image/png;base64,${png.toString("base64")}`;
    let posts = 0;
    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      if (String(url) === "data:,") return new Response("");
      const request = new Request(url, init);
      posts++;
      expect(request.method).toBe("POST");
      expect(new URL(request.url).pathname).toBe(
        edit ? "/v1/images/edits" : "/v1/images/generations",
      );
      const form = edit ? await request.formData() : undefined;
      const fields = form ? Object.fromEntries(form) : await request.json();
      expect(fields).toMatchObject({
        model: native,
        prompt: input.prompt,
        aspect_ratio: wireRatio,
        thinking_level: "MEDIUM",
      });
      expect(fields).not.toHaveProperty("quality");
      expect(fields).not.toHaveProperty("image_size");
      expect(fields).not.toHaveProperty("size");
      if (form) {
        const upload = form.get("image[]");
        if (!(upload instanceof File))
          throw new Error("Missing multipart reference image");
        expect(Buffer.from(await upload.arrayBuffer())).toEqual(png);
      }
      return Response.json({ data: [{ b64_json: png.toString("base64") }] });
    });
    const provider = new OpenAIImageProvider(
      "synthetic",
      "https://provider.test/v1",
      {
        name: "comfyui/conn-private-fixture",
        models: [
          {
            id: model,
            model: native,
            protocol: "openai-image",
            displayName: native,
            description: "Fixture model",
          },
        ],
        modelMap: { [model]: native },
        fetch: fetchMock,
      },
    );
    const listed = provider.models[0];
    if (!listed?.imageCapabilities)
      throw new Error("Missing Nano capabilities");
    registerImageProvider({
      name: provider.name,
      models: [
        {
          ...listed,
          imageCapabilities: {
            ...listed.imageCapabilities,
            aspectRatios: ["1:1", "2:3", "16:9"],
          },
        },
      ],
      generate: provider.generate.bind(provider),
    });
    const contradictory = {
      title: input.title,
      prompt: input.prompt,
      ...(candidate !== undefined ? { aspectRatio: candidate } : {}),
      resolution: "4k",
      quality: "low",
      ...(edit ? { inputImages: [reference] } : {}),
    };
    const directTool = createImageGenerateTool({ preference });
    const properties =
      z.toJSONSchema(directTool.schema, { io: "input" }).properties ?? {};
    expect(Object.keys(properties).sort()).toEqual(
      selectedRatio === "auto"
        ? ["aspectRatio", "inputImages", "prompt", "title"]
        : ["inputImages", "prompt", "title"],
    );
    if (selectedRatio === "auto") {
      await expect(
        directTool.invoke({ ...contradictory, model: "forged" }),
      ).rejects.toThrow();
      expect(posts).toBe(0);
    }
    const message = await directTool.invoke({
      type: "tool_call",
      name: directTool.name,
      id: "fixture-image-call",
      args: contradictory,
    });
    const direct = JSON.parse(String(message.content));
    const { submitImageJob } = tasks;
    if (!submitImageJob) throw new Error("Image job adapter unavailable");
    const queued = await createImageGenerateTool({
      preference,
      submitImageJob,
    }).invoke(contradictory);
    const prepared = fromImageJobPayload(createJob.mock.calls[0]?.[1].payload);
    await provider.generate(prepared.params);
    expect(posts).toBe(2);
    expect(prepared.params).toMatchObject({ prompt: input.prompt });
    if (edit) expect(prepared.params.inputImages).toEqual([reference]);
    for (const result of [direct, queued]) {
      expect(result.error).toBeUndefined();
      expect(result.generationDetails).toMatchObject({
        model: native,
        preferenceMode: "manual",
        modelSource: "manual_preference",
        selected,
        effective: { resolution: selected.resolution, aspectRatio: wireRatio },
        task: { inputImageCount: edit ? 1 : 0 },
      });
      expect(JSON.stringify(result.generationDetails)).not.toMatch(
        /conn-private-fixture|data:image|https:\/\//,
      );
    }
    expect(direct.generationDetails?.effective).toEqual(
      queued.generationDetails?.effective,
    );
    if (selectedRatio === "auto" && candidate === "1:1") {
      const queuedTool = createImageGenerateTool({
        preference,
        submitImageJob,
      });
      for (const invalid of ["21:9", "auto"]) {
        for (const tool of [directTool, queuedTool]) {
          expect(
            await tool.invoke({ ...contradictory, aspectRatio: invalid }),
          ).toMatchObject({
            error: expect.any(String),
            generationDetails: {
              submission: "not_submitted",
              selected: { aspectRatio: "auto" },
              effective: {},
            },
          });
        }
      }
      expect(posts).toBe(2);
      expect(createJob).toHaveBeenCalledTimes(1);
    }
  },
);

it.each([
  { route: "nano", native: "gemini-nano-banana-2.1", resolution: "2k" },
  { route: "openai", native: "gpt-image-1", resolution: "1k" },
  { route: "gemini", native: "gemini-3.1-flash-image", resolution: "2k" },
  {
    route: "zhenzhen",
    native: "zhenzhen-image-g-v2.6-lowprice",
    resolution: "2k",
  },
])(
  "matches canvas Auto on $route for both chat preferences",
  async ({ route, native, resolution }) => {
    const name = route === "zhenzhen" ? "ZHENZHEN/z-image" : "fixture/images";
    const model = `${name}:${native}`;
    const png = Buffer.from(ONE_PIXEL_PNG, "base64");
    const data = png.toString("base64");
    const calls: unknown[] = [];
    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      if (String(url).startsWith("data:")) return new Response("");
      calls.push(await new Request(url, init).json());
      if (route === "zhenzhen") return Response.json({ task_id: "fixture" });
      if (route === "gemini")
        return Response.json({
          candidates: [
            {
              content: {
                parts: [{ inlineData: { data, mimeType: "image/png" } }],
              },
            },
          ],
        });
      return Response.json({ data: [{ b64_json: data }] });
    });
    vi.spyOn(globalThis, "fetch").mockImplementation(fetchMock);
    vi.mocked(downloadImageBuffer).mockResolvedValue(png);
    const models = [
      {
        id: model,
        model: native,
        displayName: native,
        description: "Fixture image",
      },
    ];
    const modelMap = { [model]: native };
    const provider =
      route === "gemini"
        ? new GoogleImageProvider("synthetic", {
            name,
            baseUrl: "https://generativelanguage.googleapis.com",
            models,
            modelMap,
          })
        : route === "zhenzhen"
          ? new ZhenzhenImageProvider("synthetic", {
              name,
              models,
              fetch: fetchMock,
            })
          : new OpenAIImageProvider("synthetic", "https://fixture.invalid/v1", {
              name,
              models,
              modelMap,
              fetch: fetchMock,
            });
    registerImageProvider(provider);
    const task = { prompt: "Keep the subject", title: "Fixture image" };
    const canvas = toImageJobPayload(
      prepareCanonicalImageRequest({
        ...task,
        model,
        resolution,
        aspect_ratio_mode: "provider",
      }),
    );
    const submit = async (payload: unknown) => {
      const { params } = fromImageJobPayload(payload);
      if (provider instanceof ZhenzhenImageProvider)
        await provider.createPrediction(params);
      else await provider.generate(params);
    };
    await submit(canvas);
    const [canvasWire] = calls;
    if (route === "gemini") {
      expect(canvasWire).toHaveProperty("generationConfig.imageConfig", {
        imageSize: "2K",
      });
    } else if (route === "nano") {
      expect(canvasWire).toMatchObject({
        aspect_ratio: "auto",
        image_size: "2K",
      });
      expect(canvasWire).not.toHaveProperty("size");
    } else {
      expect(canvasWire).toHaveProperty("size", "auto");
      expect(canvasWire).not.toHaveProperty("aspect_ratio");
      if (route === "zhenzhen")
        expect(canvasWire).toHaveProperty("resolution", "2k");
    }
    for (const mode of ["auto", "manual"] as const) {
      const preference = {
        mode,
        models: [model],
        params: { aspectRatio: "auto", resolution },
      };
      const { tasks, createJob } = fixture({
        imageGenerationPreference: preference,
      });
      const submitImageJob = tasks.submitImageJob;
      if (!submitImageJob) throw new Error("Image job adapter unavailable");
      const args = mode === "auto" ? { ...task, model, resolution } : task;
      const result = await createImageGenerateTool({
        preference,
        submitImageJob,
      }).invoke(args);
      expect(result.error).toBeUndefined();
      expect(result.generationDetails).toMatchObject({
        submission: "queued",
        effective: { aspectRatio: "auto", resolution },
      });
      const payload = createJob.mock.lastCall?.[1].payload;
      expect(payload).toEqual({
        ...canvas,
        title: task.title,
        placement: { run_id: "run" },
      });
      expect(payload).not.toHaveProperty("aspect_ratio");
      expect(payload).not.toHaveProperty("size");
      await submit(payload);
      expect(calls.at(-1)).toEqual(canvasWire);
      if (!(provider instanceof ZhenzhenImageProvider)) {
        const direct = await createImageGenerateTool({ preference }).invoke(
          args,
        );
        expect(direct.error).toBeUndefined();
        expect(direct.generationDetails).toMatchObject({
          submission: "submitted",
          effective: { aspectRatio: "auto", resolution },
        });
        expect(calls.at(-1)).toEqual(canvasWire);
      }
    }
    if (route === "zhenzhen") {
      const { tasks, createJob } = fixture();
      const submitImageJob = tasks.submitImageJob;
      if (!submitImageJob) throw new Error("Image job adapter unavailable");
      const tool = createImageGenerateTool({ submitImageJob });
      const properties = z.toJSONSchema(tool.schema, {
        io: "input",
      }).properties;
      expect(properties).toHaveProperty("size");
      expect(properties).not.toHaveProperty("aspectRatioMode");
      const args = { ...task, model, resolution, size: "1600x1200" };
      const result = await tool.invoke(args);
      expect(result.error).toBeUndefined();
      expect(result.generationDetails?.effective).toHaveProperty(
        "size",
        args.size,
      );
      expect(result.generationDetails?.effective).not.toHaveProperty(
        "aspectRatio",
      );
      const payload = createJob.mock.lastCall?.[1].payload;
      expect(payload).toHaveProperty("size", args.size);
      expect(payload).not.toHaveProperty("aspect_ratio_mode");
      await submit(payload);
      expect(calls.at(-1)).toHaveProperty("size", args.size);
      expect(await tool.invoke({ ...args, size: "1601x1200" })).toMatchObject({
        error: expect.stringContaining("multiples of 16"),
      });
      expect(createJob).toHaveBeenCalledOnce();
    }
  },
);

it.each(["auto", "manual"] as const)(
  "keeps fixed and default framing for models without provider Auto in %s mode",
  async (mode) => {
    const preference = {
      mode,
      models: ["image-model"],
      params: { aspectRatio: "auto" },
    };
    const { input, tasks, createJob } = fixture({
      imageGenerationPreference: preference,
    });
    const submitImageJob = tasks.submitImageJob;
    if (!submitImageJob) throw new Error("Image job adapter unavailable");
    const tool = createImageGenerateTool({ preference, submitImageJob });
    const task = { title: input.title, prompt: input.prompt };
    for (const ratio of [undefined, "16:9"]) {
      const result = await tool.invoke({
        ...task,
        ...(ratio ? { aspectRatio: ratio } : {}),
      });
      expect(result.error).toBeUndefined();
      expect(result.generationDetails?.effective.aspectRatio).toBe(ratio);
      const payload = createJob.mock.lastCall?.[1].payload;
      expect(payload).not.toHaveProperty("aspect_ratio_mode");
      expect(fromImageJobPayload(payload).params.aspectRatio).toBe(ratio);
    }
  },
);

it("does not expose, queue, forward or display a ratio for a no-ratio model", async () => {
  const model = "no-ratio:fixture";
  const preference = {
    mode: "manual" as const,
    models: [model],
    params: { aspectRatio: "auto" },
  };
  const f = fixture({ imageGenerationPreference: preference });
  const generate = vi.fn();
  registerImageProvider({
    name: "no-ratio",
    models: [
      {
        id: model,
        displayName: model,
        description: "",
        protocol: "gemini",
        model: "nano-banana-2.1",
        imageCapabilities: {
          aspectRatios: [],
          resolutions: ["1k"],
          qualities: [],
          outputFormats: ["png"],
          inputModes: ["text-to-image"],
          maxOutputs: 1,
        },
      },
    ],
    generate,
  });
  const { submitImageJob } = f.tasks;
  if (!submitImageJob) throw new Error("Image job adapter unavailable");
  const tool = createImageGenerateTool({ preference, submitImageJob });
  expect(
    z.toJSONSchema(tool.schema, { io: "input" }).properties,
  ).not.toHaveProperty("aspectRatio");
  const result = await tool.invoke({
    title: f.input.title,
    prompt: f.input.prompt,
    aspectRatio: "16:9",
  });
  expect(result.generationDetails).toMatchObject({
    selected: { aspectRatio: "auto" },
    effective: { resolution: "1k" },
  });
  expect(result.generationDetails?.effective).not.toHaveProperty("aspectRatio");
  const payload = f.createJob.mock.calls[0]?.[1].payload;
  expect(payload).not.toHaveProperty("aspect_ratio");
  expect(fromImageJobPayload(payload).params).not.toHaveProperty("aspectRatio");
  expect(generate).not.toHaveBeenCalled();
});

it("sends locked native video settings in the actual ZHENZHEN request body", async () => {
  const native = "seedance-2.5-standard-t2v";
  const profile = getZhenzhenVideoModel(native);
  if (!profile) throw new Error(`Missing fixture profile ${native}`);
  const model = `ZHENZHEN/z-video:${native}`;
  const metadata = {
    seed: 42,
    generate_audio: false,
    draft: true,
    return_last_frame: true,
  };
  const preference = {
    mode: "manual" as const,
    models: [model],
    params: {
      duration: 8,
      aspectRatio: "9:16",
      resolution: "480p",
      providerOptions: { zhenzhen: { metadata } },
    },
  };
  const { tasks, createJob } = fixture(
    { videoGenerationPreference: preference },
    false,
  );
  const fetchMock = vi.fn<typeof fetch>(async (_url, init) => {
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toMatchObject({
      model: native,
      seconds: "8",
      metadata: { ...metadata, ratio: "9:16", resolution: "480p" },
    });
    return Response.json({ id: "fixture-upstream", status: "queued" });
  });
  const provider = new ZhenzhenVideoProvider("synthetic", {
    name: "ZHENZHEN/z-video",
    models: [{ ...profile, id: model }],
    fetch: fetchMock,
  });
  registerVideoProvider(provider);
  const { submitVideoJob } = tasks;
  if (!submitVideoJob) throw new Error("Video job adapter unavailable");
  const result = await createVideoGenerateTool({
    preference,
    submitVideoJob,
  }).invoke({
    title: "Cloud",
    prompt: "A moving cloud",
    duration: 4,
    resolution: "720p",
    aspectRatio: "16:9",
    enableAudio: true,
    providerOptions: {
      zhenzhen: {
        metadata: {
          seed: 9,
          generate_audio: true,
          draft: false,
          return_last_frame: false,
        },
      },
    },
  });
  expect(result.error).toBeUndefined();
  expect(result.generationDetails).toMatchObject({
    model: native,
    modelSource: "manual_preference",
    submission: "queued",
    effective: {
      duration: 8,
      aspectRatio: "9:16",
      resolution: "480p",
      pluginOptions: { zhenzhen: metadata },
    },
  });
  const payload = createJob.mock.calls[0]?.[1].payload;
  const prepared = prepareCanonicalVideoRequest(
    fromVideoJobPayload(payload as Parameters<typeof fromVideoJobPayload>[0]),
  );
  if (!prepared.provider.createPrediction)
    throw new Error("Missing video prediction provider");
  await prepared.provider.createPrediction(prepared.params);
  expect(fetchMock).toHaveBeenCalledOnce();
});
