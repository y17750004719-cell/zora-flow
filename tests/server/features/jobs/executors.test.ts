import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeSqlite } from "../../../../apps/server/src/database/sqlite-connection.js";
import {
  executorHeartbeat,
  restoreExecutorMedia,
  writeGeneratedBuffer,
} from "../../../../apps/server/src/features/jobs/executors/executor-shared.js";
import type * as regionEditRequestModule from "../../../../apps/server/src/features/jobs/region-edit-request.js";
import { RemoteDownloadError } from "../../../../apps/server/src/features/jobs/safe-image-download.js";
import { mockDbChain } from "../../helpers/mock-db.js";
import { ONE_PIXEL_PNG } from "../../helpers/provider-fixtures.js";

const mocks = vi.hoisted(() => ({
  applyWatermark: vi.fn(async (buffer: Buffer) => buffer),
  downloadImageBuffer: vi.fn(async () => Buffer.from("image")),
  imageProviderGenerate: vi.fn(async (_params: unknown) => ({
    height: 20,
    mimeType: "image/png",
    url: "https://provider/image.png",
    width: 10,
  })),
  imageMetadataFormat: "png" as string,
  imageMetadataWidth: 10,
  imageMetadataHeight: 20,
  openRemoteAsset: vi.fn(),
  generateVideo: vi.fn(async () => ({
    durationSeconds: 3,
    height: 200,
    mimeType: "video/mp4",
    url: "data:video/mp4;base64,dmlkZW8=",
    width: 100,
  })),
  regionEditInstruction: vi.fn(async () => "Edit the selected region"),
  readEraseAssets: vi.fn(async () => [
    Buffer.from("image"),
    Buffer.from("mask"),
  ]),
  prepareEraseAssets: vi.fn(async () => ({
    height: 9,
    marked: "https://cdn.test/marked.png",
    original: "https://cdn.test/original.png",
    selection: new Uint8Array(144),
    width: 16,
  })),
  readImageToolAsset: vi.fn(async () => Buffer.from("image")),
}));
const { applyWatermark, downloadImageBuffer, generateVideo } = mocks;

vi.mock("../../../../apps/server/src/generation/image-generation.js", () => ({
  assertImageOutputFormatSupported: vi.fn(),
  generateImage: vi.fn(),
}));
vi.mock("sharp", () => ({
  default: vi.fn(() => {
    const pipeline = {
      metadata: vi.fn(async () => ({
        width: mocks.imageMetadataWidth,
        height: mocks.imageMetadataHeight,
        format: mocks.imageMetadataFormat,
        hasAlpha: true,
      })),
      stats: vi.fn(async () => ({ isOpaque: false })),
      rotate: vi.fn(() => pipeline),
      png: vi.fn(() => pipeline),
      toBuffer: vi.fn(async () => ({
        data: Buffer.from("png"),
        info: {
          width: mocks.imageMetadataWidth,
          height: mocks.imageMetadataHeight,
        },
      })),
    };
    return pipeline;
  }),
}));
vi.mock(
  "../../../../apps/server/src/generation/utils.js",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../../apps/server/src/generation/utils.js")
    >()),
    downloadImageBuffer: mocks.downloadImageBuffer,
    getImageDimensions: () => ({ width: 10, height: 20 }),
  }),
);

vi.mock("../../../../apps/server/src/generation/video-generation.js", () => ({
  generateVideo: mocks.generateVideo,
}));
vi.mock("../../../../apps/server/src/generation/providers/registry.js", () => ({
  getAvailableImageModels: vi.fn(() => []),
  getVideoProvider: vi.fn(() => ({ generate: mocks.generateVideo })),
  getAvailableVideoModels: vi.fn(() => [
    {
      id: "wan-video/wan-2.6",
      provider: "video-provider",
      displayName: "Wan",
      description: "Wan",
    },
  ]),
  getDefaultVideoModelId: () => "wan-video/wan-2.6",
  getDefaultImageModelId: () => "image-model",
  getImageProvider: vi.fn(() => ({ generate: mocks.imageProviderGenerate })),
  resolveImageProviderName: () => "image-provider",
  resolveVideoProviderName: () => "video-provider",
}));
vi.mock("../../../../apps/server/src/agent/erase-instruction.js", () => ({
  regionEditInstruction: mocks.regionEditInstruction,
}));
vi.mock(
  "../../../../apps/server/src/features/jobs/image-erase.js",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../../apps/server/src/features/jobs/image-erase.js")
    >()),
    prepareEraseAssets: mocks.prepareEraseAssets,
    readEraseAssets: mocks.readEraseAssets,
    readImageToolAsset: mocks.readImageToolAsset,
  }),
);
vi.mock("../../../../apps/server/src/features/jobs/region-edit-request.js", {
  spy: true,
});
vi.mock("../../../../apps/server/src/features/jobs/layer-decomposition.js", {
  spy: true,
});

import { fitRegionSizeToBounds } from "@zora/addon-sdk/image-size";
import { ZhenzhenImageProvider } from "@zora/addon-zhenzhen/server/image-adapter";
import { getZhenzhenVideoModel } from "@zora/addon-zhenzhen/server/video-models";
import { ZhenzhenVideoProvider } from "@zora/addon-zhenzhen/server/video-provider";
import {
  type ImageModelCapabilities,
  resolveImageCapabilitiesForProtocol,
} from "@zora/shared";
import { getExecutor } from "../../../../apps/server/src/features/jobs/job-executor.js";
import {
  executeLayerDecompositionJob,
  finalizeLayerDecompositionJob,
  prepareLayerDecompositionInput,
  readLayerDecompositionCanvasMetadata,
} from "../../../../apps/server/src/features/jobs/layer-decomposition.js";
import { buildRegionEditGenerateParams } from "../../../../apps/server/src/features/jobs/region-edit-request.js";
import {
  getAvailableImageModels,
  getAvailableVideoModels,
  getImageProvider,
  getVideoProvider,
} from "../../../../apps/server/src/generation/providers/registry.js";
import type {
  AsyncLayerDecompositionPrediction,
  ImageGenerateParams,
  ImageProvider,
} from "../../../../apps/server/src/generation/types.js";
import { currentConnectionProxy } from "../../../../apps/server/src/net/outbound-proxy.js";
import "../../../../apps/server/src/features/jobs/executors/image-generation.js";
import "../../../../apps/server/src/features/jobs/executors/video-generation.js";

const jobId = "00000000-0000-0000-0000-000000000020";
const userId = "00000000-0000-0000-0000-000000000021";
const workspaceId = "00000000-0000-0000-0000-000000000022";
let localStorageRoot: string;

beforeEach(async () => {
  mocks.downloadImageBuffer.mockClear();
  localStorageRoot = await mkdtemp(join(tmpdir(), "zora-executor-fixture-"));
});
afterEach(async () => {
  await rm(localStorageRoot, { recursive: true, force: true });
});

function adminClient(
  jobPayload: Record<string, unknown> = { prompt: "make it" },
  jobFields: Record<string, unknown> = {},
) {
  const tableQuery = (table: string) => {
    const single = vi.fn(async () => {
      if (table === "background_jobs") {
        return {
          data: {
            canvas_id: null,
            created_by: userId,
            payload: jobPayload,
            session_id: null,
            workspace_id: workspaceId,
            ...jobFields,
          },
          error: null,
        };
      }
      return { data: { id: "asset-1" }, error: null };
    });
    const query = mockDbChain([
      "select",
      "eq",
      "insert",
      "update",
      "is",
      "single",
      "maybeSingle",
    ]);
    query.single = single;
    query.maybeSingle = vi.fn(async () => ({
      data: { plan: "pro" },
      error: null,
    }));
    return query;
  };
  return {
    from: vi.fn((table: string) => tableQuery(table)),
  } as never;
}

function context(
  admin: unknown,
  env: Record<string, unknown> = {},
  signal?: AbortSignal,
  openRemoteAsset?: typeof mocks.openRemoteAsset,
) {
  return {
    env: { authMode: "local", localStorageRoot, port: 3001, ...env },
    getAdminClient: () => admin,
    jobService: {},
    msgId: 1,
    queueClient: {},
    queue: "generation",
    renewVt: vi.fn(async () => undefined),
    signal,
    openRemoteAsset,
  } as never;
}

describe("layer decomposition job executor", () => {
  const assetId = "00000000-0000-0000-0000-000000000023";
  const nodeId = "layers-node";
  const note = "Keep the subject separate";
  const dimensions = { canvasWidth: 800, canvasHeight: 600 };
  const rawLayers = [0, 1].map((zIndex) => ({
    zIndex,
    url: `https://fixture.test/${zIndex}.png`,
    name: undefined,
    b64Json: undefined,
    description: undefined,
    size: undefined,
    outputFormat: undefined,
    boundingBox: undefined,
  }));
  const result = {
    ...dimensions,
    layers: [],
    composite_asset_id: assetId,
    composite_signature: "fixture",
  };
  const prepare = vi.mocked(prepareLayerDecompositionInput);
  const readMetadata = vi.mocked(readLayerDecompositionCanvasMetadata);
  const finalize = vi.mocked(finalizeLayerDecompositionJob);

  afterEach(() => {
    prepare.mockReset();
    readMetadata.mockReset();
    finalize.mockReset();
    vi.mocked(executeLayerDecompositionJob).mockReset();
    vi.useRealTimers();
  });

  function fixture(
    modelId = "zhenzhen-image-nb-3-layer-decomposition",
    isAsync = true,
    cancelPrediction?: ImageProvider["cancelPrediction"],
  ) {
    const name = "ZHENZHEN/z-image";
    const model = `${name}:${modelId}`;
    const connection = {
      providerId: "ZHENZHEN",
      connectionId: "z-image",
      protocol: "openai-image" as const,
      enabled: true,
      apiKey: "fixture-key",
      models: [modelId],
    };
    const modelInfo = {
      ...connection,
      id: model,
      model: modelId,
      provider: name,
      displayName: modelId,
      description: "",
      imageCapabilities: {
        outputFormats: ["png"] as const,
        qualities: [],
        resolutions: ["2k"],
        maxOutputs: 1,
        inputModes: [],
        layerDecomposition:
          modelId === "doubao-seedream-5-5"
            ? ("parameter" as const)
            : ("dedicated-model" as const),
        ...(isAsync
          ? {
              layerDecompositionOptions: {
                maxPromptLength: 10_000,
                numLayersRange: [3, 6] as const,
                supportsNamedLayers: true,
                maxLayerDescriptionLength: 500,
                resolutions: ["1k", "2k", "4k"],
                aspectRatios: ["auto", "21:9"],
                supportsSeed: !modelId.endsWith("-lowprice"),
              },
            }
          : {}),
      },
    };
    const create = vi
      .fn<NonNullable<ImageProvider["createLayerDecompositionPrediction"]>>()
      .mockResolvedValue({ id: "layer-task", status: "starting" });
    const prepareLayer = vi.fn<
      NonNullable<ImageProvider["prepareLayerDecompositionPrediction"]>
    >(async (params) => params);
    const get = vi
      .fn<NonNullable<ImageProvider["getLayerDecompositionPrediction"]>>()
      .mockResolvedValue({
        id: "layer-task",
        status: "succeeded",
        layers: rawLayers,
      });
    const decompose = vi
      .fn<NonNullable<ImageProvider["decomposeLayers"]>>()
      .mockResolvedValue(rawLayers);
    const provider = {
      name,
      models: [modelInfo],
      generate: vi.fn(),
      ...(cancelPrediction ? { cancelPrediction } : {}),
      prepareLayerDecompositionPrediction: prepareLayer,
      ...(isAsync
        ? {
            createLayerDecompositionPrediction: create,
            getLayerDecompositionPrediction: get,
          }
        : { decomposeLayers: decompose }),
    };
    vi.mocked(getAvailableImageModels).mockReturnValueOnce([modelInfo]);
    vi.mocked(getImageProvider).mockReturnValueOnce(provider);
    const payload = {
      model,
      node_id: nodeId,
      layer_decomposition: {
        canvasId: jobId,
        requestId: assetId,
        sourceNodeId: "source",
        nodeId,
        imageAssetId: assetId,
        binding: { connectionId: name, modelId },
        note,
      },
    };
    const env = { providerConnections: [connection] };
    const executor = getExecutor("image_generation");
    assert(executor);
    prepare.mockResolvedValue({
      ...dimensions,
      dataUrl: "data:image/png;base64,AAAA",
      modelInputWidth: 800,
      modelInputHeight: 600,
    });
    readMetadata.mockResolvedValue(dimensions);
    finalize.mockResolvedValue(result);
    return {
      executor,
      model,
      payload,
      name,
      create,
      prepareLayer,
      get,
      decompose,
      env,
    };
  }

  it("reports async layer submission HTTP 404 without a charge warning", async () => {
    const { executor, payload, create, get, env } = fixture();
    create.mockRejectedValueOnce(new Error("upstream HTTP 404"));
    await expect(
      executor(jobId, {}, context(adminClient(payload), env)),
    ).rejects.toMatchObject({
      code: "provider_generation_failed",
      message: expect.stringContaining("不会扣费"),
    });
    expect(get).not.toHaveBeenCalled();
  });

  it("prepares layer input under its connection proxy and abort signal before submission", async () => {
    const { executor, payload, create, prepareLayer, env } = fixture();
    const controller = new AbortController();
    const proxy = { mode: "custom" as const, url: "http://127.0.0.1:9" };
    prepareLayer.mockImplementationOnce(async (params) => {
      expect(currentConnectionProxy()).toEqual(proxy);
      expect(params.signal).toBe(controller.signal);
      controller.abort();
      return params;
    });
    await expect(
      executor(
        jobId,
        {},
        context(
          adminClient(payload),
          {
            ...env,
            providerConnections: env.providerConnections.map((connection) => ({
              ...connection,
              proxy,
            })),
          },
          controller.signal,
        ),
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(prepareLayer).toHaveBeenCalledOnce();
    expect(create).not.toHaveBeenCalled();
  });

  it("persists the ID before polling and retries a transient query failure", async () => {
    vi.useFakeTimers();
    const { executor, model, payload, create, get, env } = fixture();
    const admin = adminClient(payload);
    const from = (admin as { from: ReturnType<typeof vi.fn> }).from;
    get.mockImplementationOnce(async () => {
      expect(
        from.mock.results.some(({ value }) =>
          value.update.mock.calls.some(
            ([row]: [Record<string, unknown>]) =>
              row.vendor_prediction_id === "layer-task" &&
              typeof row.vendor_prediction_created_at === "string",
          ),
        ),
      ).toBe(true);
      throw Object.assign(new Error("temporary outage"), {
        code: "provider_query_unavailable",
      });
    });
    const pending = executor(jobId, {}, context(admin, env));
    const outcome = expect(pending).resolves.toEqual(result);
    await vi.advanceTimersByTimeAsync(5000);
    await outcome;
    expect(get).toHaveBeenCalledTimes(2);
    expect(create).toHaveBeenCalledExactlyOnceWith({
      model,
      image: "data:image/png;base64,AAAA",
      prompt: note,
    });
    expect(prepare).toHaveBeenCalledOnce();
    expect(readMetadata).not.toHaveBeenCalled();
    expect(finalize).toHaveBeenCalledWith(
      expect.anything(),
      assetId,
      expect.objectContaining(dimensions),
      rawLayers,
      undefined,
    );
  });

  it("validates and forwards advanced options on a new prediction", async () => {
    const { executor, model, payload, create, env } = fixture();
    const options = {
      numLayers: 3,
      layers: ["背景", "人物", "道具"],
      resolution: "4k",
      aspectRatio: "21:9",
      seed: 0,
    };
    const advanced = {
      ...payload,
      layer_decomposition: { ...payload.layer_decomposition, options },
    };
    await expect(
      executor(jobId, {}, context(adminClient(advanced), env)),
    ).resolves.toEqual(result);
    expect(prepare).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      assetId,
      {
        targetResolution: "4k",
      },
    );
    expect(create).toHaveBeenCalledExactlyOnceWith({
      model,
      image: "data:image/png;base64,AAAA",
      prompt: note,
      ...options,
    });
    expect(finalize).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      assetId,
      expect.objectContaining({ aspectRatio: "21:9" }),
      rawLayers,
      undefined,
    );
  });

  it("rejects an unsupported saved seed before preparing or paying", async () => {
    const { executor, payload, create, env } = fixture(
      "zhenzhen-image-nb-3-layer-decomposition-lowprice",
    );
    const invalid = {
      ...payload,
      layer_decomposition: {
        ...payload.layer_decomposition,
        options: { seed: 0 },
      },
    };
    await expect(
      executor(jobId, {}, context(adminClient(invalid), env)),
    ).rejects.toMatchObject({
      code: "invalid_input",
      message: "当前模型不支持随机种子。",
    });
    expect(prepare).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it("resumes a saved ID using original canvas metadata without preparing a new submission", async () => {
    const { executor, payload, create, get, env } = fixture();
    const advanced = {
      ...payload,
      layer_decomposition: {
        ...payload.layer_decomposition,
        options: { resolution: "4k", seed: 0 },
      },
    };
    const signal = new AbortController().signal;
    await expect(
      executor(
        jobId,
        {},
        context(
          adminClient(advanced, {
            attempt_count: 2,
            vendor_prediction_id: "saved",
            generation_started_at: new Date().toISOString(),
          }),
          env,
          signal,
        ),
      ),
    ).resolves.toEqual(result);
    expect(readMetadata).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      assetId,
    );
    expect(prepare).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    expect(get).toHaveBeenCalledExactlyOnceWith("saved", signal);
    expect(finalize).toHaveBeenCalledWith(
      expect.anything(),
      assetId,
      dimensions,
      rawLayers,
      signal,
    );
  });

  it.each([
    { attempt_count: 2 },
    { generation_started_at: new Date().toISOString() },
  ])(
    "never submits an interrupted job missing its supplier ID",
    async (fields) => {
      const { executor, payload, create, get, env } = fixture();
      await expect(
        executor(jobId, {}, context(adminClient(payload, fields), env)),
      ).rejects.toMatchObject({ code: "provider_recovery_unavailable" });
      expect(prepare).not.toHaveBeenCalled();
      expect(create).not.toHaveBeenCalled();
      expect(get).not.toHaveBeenCalled();
    },
  );

  it("uses the persisted clock for the polling deadline", async () => {
    const { executor, payload, create, get, env } = fixture();
    await expect(
      executor(
        jobId,
        {},
        context(
          adminClient(payload, {
            vendor_prediction_id: "saved",
            vendor_prediction_created_at: new Date(
              Date.now() - 31 * 60_000,
            ).toISOString(),
          }),
          env,
        ),
      ),
    ).rejects.toMatchObject({ code: "provider_timeout" });
    expect(create).not.toHaveBeenCalled();
    expect(get).not.toHaveBeenCalled();
    expect(finalize).not.toHaveBeenCalled();
  });

  it.each([
    ["failed", "provider_generation_failed"],
    ["canceled", "provider_generation_canceled"],
    ["succeeded", "invalid_output"],
  ] as const)(
    "ends a %s task without writing a frame",
    async (status, code) => {
      const { executor, payload, get, env } = fixture();
      get.mockResolvedValueOnce({
        id: "saved",
        status,
        error: "provider detail",
      } satisfies AsyncLayerDecompositionPrediction);
      await expect(
        executor(
          jobId,
          {},
          context(
            adminClient(payload, {
              vendor_prediction_id: "saved",
            }),
            env,
          ),
        ),
      ).rejects.toMatchObject({ code });
      expect(finalize).not.toHaveBeenCalled();
    },
  );

  it.each([{ remote: false }, { remote: true }])(
    "persists a paid layer task before cancellation (remote=$remote)",
    async ({ remote }) => {
      const cancel = vi.fn<NonNullable<ImageProvider["cancelPrediction"]>>();
      const { executor, payload, create, get, env } = fixture(
        undefined,
        true,
        remote ? cancel : undefined,
      );
      const { LOCAL_USER_ID, LOCAL_WORKSPACE_ID } = await import(
        "@zora/shared"
      );
      const { loadServerEnv } = await import(
        "../../../../apps/server/src/config/env.js"
      );
      const { createLocalClient } = await import(
        "../../../../apps/server/src/local-client.js"
      );
      const { createFileQueue } = await import(
        "../../../../apps/server/src/queue/file-queue.js"
      );
      const { createJobService, JobCanceledError } = await import(
        "../../../../apps/server/src/features/jobs/job-service.js"
      );
      const root = await mkdtemp(join(tmpdir(), "zora-layer-cancel-"));
      const queue = createFileQueue(root);
      try {
        const config = loadServerEnv(
          {
            dataRoot: root,
            providerConnections: env.providerConnections.map((connection) => ({
              ...connection,
              baseUrl: "https://fixture.test/v1",
              capabilities: ["image"],
            })),
          },
          {},
        );
        const client = createLocalClient(config);
        await client.operation("bootstrap_local_viewer");
        const service = createJobService({
          createUserClient: () => client,
          getAdminClient: () => client,
        });
        const user = {
          id: LOCAL_USER_ID,
          accessToken: "local",
          email: "local@example.test",
          userMetadata: {},
        };
        const job = await service.createJob(user, {
          workspaceId: LOCAL_WORKSPACE_ID,
          jobType: "image_generation",
          payload,
        });
        await service.markRunning(job.id);
        const controller = new AbortController();
        const canceled = new JobCanceledError("canceled locally");
        create.mockImplementationOnce(async () => {
          expect(await service.cancelJob(user, job.id)).toMatchObject({
            status: remote ? "running" : "canceled",
            remote_cancel_status: remote ? "pending" : "local_stop",
          });
          if (!remote) controller.abort(canceled);
          return { id: "paid", status: "starting" };
        });
        cancel.mockImplementationOnce(async () => {
          expect(await service.getJobAdmin(job.id)).toMatchObject({
            vendor_prediction_id: "paid",
          });
          return true;
        });
        if (remote)
          get.mockResolvedValueOnce({ id: "paid", status: "canceled" });
        const execution = executor(
          job.id,
          {},
          {
            env: config,
            jobService: service,
            queueClient: queue,
            getAdminClient: () => client,
            queue: job.queue_name,
            msgId: 1,
            signal: controller.signal,
            beginSubmission: (provider, recoveryKey, canCancel) =>
              service.beginProviderSubmission(
                job.id,
                provider,
                recoveryKey,
                canCancel,
              ),
            renewVt: async () => {},
          },
        );
        if (remote) {
          await expect(execution).rejects.toMatchObject({
            code: "job_canceled",
          });
          expect(cancel).toHaveBeenCalledExactlyOnceWith(
            "paid",
            controller.signal,
          );
          expect(get).toHaveBeenCalledExactlyOnceWith(
            "paid",
            controller.signal,
          );
        } else {
          await expect(execution).rejects.toBe(canceled);
          expect(get).not.toHaveBeenCalled();
        }
        expect(await service.getJobAdmin(job.id)).toMatchObject({
          status: "canceled",
          remote_cancel_status: remote ? "confirmed" : "local_stop",
          vendor_prediction_id: "paid",
        });
        expect(finalize).not.toHaveBeenCalled();
      } finally {
        await queue.shutdown();
        closeSqlite(root);
        await rm(root, { recursive: true, force: true });
      }
    },
  );

  it.each(["seedream-v5.5/layer-decomposition", "doubao-seedream-5-5"])(
    "uses the existing synchronous call for %s",
    async (modelId) => {
      const { executor, model, payload, decompose, env } = fixture(
        modelId,
        false,
      );
      vi.mocked(executeLayerDecompositionJob).mockImplementationOnce(
        async (_assets, _sourceId, run) => {
          expect(await run("data:image/png;base64,AAAA")).toEqual(rawLayers);
          return result;
        },
      );
      const signal = new AbortController().signal;
      await expect(
        executor(jobId, {}, context(adminClient(payload), env, signal)),
      ).resolves.toEqual(result);
      expect(decompose).toHaveBeenCalledExactlyOnceWith({
        model,
        image: "data:image/png;base64,AAAA",
        prompt: note,
        signal,
      });
      const retry = fixture(modelId, false);
      await expect(
        retry.executor(
          jobId,
          {},
          context(
            adminClient(retry.payload, {
              attempt_count: 2,
            }),
            retry.env,
          ),
        ),
      ).rejects.toMatchObject({ code: "invalid_input" });
      expect(retry.decompose).not.toHaveBeenCalled();
    },
  );
});

describe("generation job executors", () => {
  it.each([
    {
      model: "seedream-v5.5",
      width: 800,
      height: 600,
      expectedResolution: undefined,
    },
    {
      model: "seedream-v5.5",
      width: 4096,
      height: 8,
      expectedResolution: "auto",
    },
    {
      model: "gpt-image-1",
      width: 800,
      height: 600,
      expectedResolution: undefined,
    },
    {
      model: "nano-banana-3",
      width: 1600,
      height: 900,
      providerAspectRatio: "omit" as const,
    },
    {
      model: "nano-banana-3",
      width: 1600,
      height: 900,
      providerAspectRatio: undefined,
    },
  ])(
    "uses $model cutout dimensions $width x $height and provider framing $providerAspectRatio",
    async ({
      model,
      width,
      height,
      expectedResolution,
      providerAspectRatio,
    }) => {
      const previous = [
        mocks.imageMetadataWidth,
        mocks.imageMetadataHeight,
      ] as const;
      mocks.imageMetadataWidth = width;
      mocks.imageMetadataHeight = height;
      try {
        const connectionId = "fixture/image";
        const gemini = model === "nano-banana-3";
        const protocol = gemini ? "gemini" : "openai-image";
        const imageCapabilities: ImageModelCapabilities = gemini
          ? {
              inputModes: ["text-to-image", "image-to-image"],
              maxInputImages: 14,
              maxOutputs: 1,
              outputFormats: ["png", "svg"],
              backgrounds: ["auto", "opaque", "transparent"],
              qualities: [],
              resolutions: ["1k", "2k", "4k", "8k", "auto"],
              aspectRatios: ["1:1", "16:9", "9:16"],
              ...(providerAspectRatio ? { providerAspectRatio } : {}),
            }
          : resolveImageCapabilitiesForProtocol(model, "openai");
        const modelInfo = {
          id: `${connectionId}:${model}`,
          provider: connectionId,
          providerId: "fixture",
          connectionId: "image",
          protocol,
          model,
          displayName: model,
          description: model,
          imageCapabilities,
        };
        const customSize = modelInfo.imageCapabilities.customSize;
        const generate = vi.fn((params: ImageGenerateParams) =>
          mocks.imageProviderGenerate(params),
        );
        vi.mocked(getAvailableImageModels).mockReturnValueOnce([modelInfo]);
        vi.mocked(getImageProvider).mockReturnValueOnce({
          name: connectionId,
          models: [modelInfo],
          generate,
        });
        const executor = getExecutor("image_generation");
        assert(executor);
        await executor(
          jobId,
          {},
          context(
            adminClient(
              {
                model: modelInfo.id,
                region_edit: {
                  binding: { connectionId, modelId: model },
                  canvasId: jobId,
                  imageAssetId: userId,
                  requestId: workspaceId,
                  sourceNodeId: "source",
                  operation: "cutout",
                },
              },
              { project_id: jobId, vendor_name: connectionId },
            ),
            {
              providerConnections: [
                {
                  apiKey: "fixture",
                  capabilities: ["image"],
                  connectionId: "image",
                  enabled: true,
                  models: [model],
                  providerId: "fixture",
                  protocol,
                },
              ],
            },
          ),
        );
        const submitted = generate.mock.calls[0]?.[0];
        expect(submitted).toMatchObject({
          outputFormat: "png",
          background: "transparent",
          inputImages: [expect.stringMatching(/^data:image\/png;base64,/)],
        });
        if (gemini) {
          expect(submitted).not.toHaveProperty("size");
          if (providerAspectRatio) {
            expect(submitted?.aspectRatioMode).toBe("provider");
            expect(submitted).not.toHaveProperty("aspectRatio");
          } else {
            expect(submitted?.aspectRatio).toBe("16:9");
            expect(submitted).not.toHaveProperty("aspectRatioMode");
          }
        } else if (model === "gpt-image-1") {
          expect(submitted).not.toHaveProperty("size");
          expect(submitted).not.toHaveProperty("resolution");
        } else if (expectedResolution) {
          expect(submitted).toMatchObject({ resolution: expectedResolution });
          expect(submitted).not.toHaveProperty("size");
        } else {
          assert(customSize);
          const [fittedWidth = 0, fittedHeight = 0] = (submitted?.size ?? "0x0")
            .split("x")
            .map(Number);
          const fitted = fitRegionSizeToBounds(width, height, customSize);
          expect(submitted?.size).toBe(`${fitted?.width}x${fitted?.height}`);
          expect(fittedWidth / fittedHeight).toBeCloseTo(width / height, 1);
          expect(fittedWidth * fittedHeight).toBeGreaterThanOrEqual(655_360);
          expect(submitted).not.toHaveProperty("resolution");
        }
      } finally {
        [mocks.imageMetadataWidth, mocks.imageMetadataHeight] = previous;
      }
    },
  );

  it.each([
    { mode: "sync", operation: "repaint" },
    { mode: "async", operation: "repaint" },
    { mode: "sync", operation: "upscale" },
    { mode: "async", operation: "upscale" },
  ] as const)(
    "builds $mode provider params for $operation",
    async ({ mode, operation }) => {
      const model = "gpt-image-1";
      const connectionId = "fixture/image";
      const modelInfo = {
        id: `${connectionId}:${model}`,
        provider: connectionId,
        providerId: "fixture",
        connectionId: "image",
        protocol: "openai-image",
        model,
        displayName: model,
        description: model,
        imageCapabilities: resolveImageCapabilitiesForProtocol(model, "openai"),
      };
      const generate = vi.fn((params: ImageGenerateParams) =>
        mocks.imageProviderGenerate(params),
      );
      const createPrediction = vi.fn(async (_params: ImageGenerateParams) => ({
        id: "prediction-1",
        output: "https://provider/image.png",
        status: "succeeded" as const,
      }));
      const getPrediction = vi.fn();
      const buildParams = vi.mocked(buildRegionEditGenerateParams);
      const { buildRegionEditGenerateParams: build } = await vi.importActual<
        typeof regionEditRequestModule
      >("../../../../apps/server/src/features/jobs/region-edit-request.js");
      const instructionsBefore = mocks.regionEditInstruction.mock.calls.length;
      if (operation === "repaint")
        buildParams.mockImplementationOnce((params, region, capabilities) => {
          // Region jobs currently start with bare params; seed an old key at the builder boundary.
          params.resolution = "2k";
          return build(params, region, capabilities);
        });
      vi.mocked(getAvailableImageModels).mockReturnValueOnce([modelInfo]);
      vi.mocked(getImageProvider).mockReturnValueOnce({
        name: connectionId,
        models: [modelInfo],
        generate,
        ...(mode === "async" ? { createPrediction, getPrediction } : {}),
      });
      const executor = getExecutor("image_generation");
      assert(executor);
      await executor(
        jobId,
        {},
        context(
          adminClient(
            {
              model: modelInfo.id,
              region_edit: {
                binding: { connectionId, modelId: model },
                canvasId: jobId,
                imageAssetId: userId,
                requestId: workspaceId,
                ...(operation === "repaint"
                  ? { selectionAssetId: workspaceId }
                  : {}),
                sourceNodeId: "source",
                operation,
              },
            },
            { project_id: jobId, vendor_name: connectionId },
          ),
          {
            providerConnections: [
              {
                apiKey: "fixture",
                capabilities: ["image"],
                connectionId: "image",
                enabled: true,
                models: [model],
                providerId: "fixture",
                protocol: "openai-image",
              },
            ],
          },
        ),
      );
      const submit = mode === "async" ? createPrediction : generate;
      expect(submit).toHaveBeenCalledOnce();
      expect(
        mode === "async" ? generate : createPrediction,
      ).not.toHaveBeenCalled();
      const submitted = submit.mock.calls[0]?.[0];
      if (operation === "upscale") {
        expect(submitted).toMatchObject({
          inputImages: ["data:image/png;base64,cG5n"],
          size: "1024x1536",
          prompt: expect.stringContaining("Preserve its exact composition"),
        });
        expect(submitted).not.toHaveProperty("editMask");
        expect(mocks.regionEditInstruction).toHaveBeenCalledTimes(
          instructionsBefore,
        );
        return;
      }
      expect(submitted).toBe(await buildParams.mock.results.at(-1)?.value);
      expect(submitted).toMatchObject({
        inputImages: [
          "https://cdn.test/original.png",
          "https://cdn.test/marked.png",
        ],
        size: "1536x1024",
      });
      expect(submitted).not.toHaveProperty("resolution");
    },
  );

  it("persists a ZHENZHEN task before polling, retries 503, and resumes without another paid submission", async () => {
    vi.useFakeTimers();
    const previousFormat = mocks.imageMetadataFormat;
    mocks.imageMetadataFormat = "gif";
    try {
      const model = "ZHENZHEN/z-image:zhenzhen-image-g-v2.6-flare";
      const fetchImpl = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          Response.json({ task_id: "z-task-1", status: "queued" }),
        )
        .mockResolvedValueOnce(
          new Response("temporary outage", { status: 503 }),
        )
        .mockImplementation(async () =>
          Response.json({
            data: {
              status: "SUCCESS",
              result_url: "https://provider/original.gif",
            },
          }),
        );
      const provider = new ZhenzhenImageProvider("existing-key", {
        name: "ZHENZHEN/z-image",
        models: [
          {
            id: model,
            model: "zhenzhen-image-g-v2.6-flare",
            displayName: "Flare",
            description: "test",
          },
        ],
        fetch: fetchImpl,
      });
      const generate = vi.spyOn(provider, "generate");
      vi.mocked(getImageProvider).mockReturnValueOnce(provider);
      const admin = adminClient({
        prompt: "A red ball",
        model,
        output_format: "gif",
        resolution: "auto",
        frame_count: 6,
        frame_duration_ms: 300,
      });
      const executor = getExecutor("image_generation");
      assert(executor);
      const pending = executor(jobId, {}, context(admin));
      await vi.advanceTimersByTimeAsync(0);
      expect(fetchImpl).toHaveBeenCalledOnce();
      expect(
        JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body)),
      ).toMatchObject({
        model: "zhenzhen-image-g-v2.6-flare",
        frame_count: 6,
        frame_duration_ms: 300,
      });
      const writes = (
        admin as { from: ReturnType<typeof vi.fn> }
      ).from.mock.results.flatMap((call) =>
        (
          call.value as { update: ReturnType<typeof vi.fn> }
        ).update.mock.calls.map((args) => args[0]),
      );
      expect(writes).toContainEqual(
        expect.objectContaining({ vendor_prediction_id: "z-task-1" }),
      );
      await vi.advanceTimersByTimeAsync(10_000);
      await expect(pending).resolves.toMatchObject({
        asset_id: "asset-1",
        mime_type: "image/gif",
        object_path: `${workspaceId}/generated/${jobId}.gif`,
      });
      expect(generate).not.toHaveBeenCalled();
      expect(fetchImpl).toHaveBeenCalledTimes(3);
      vi.mocked(getImageProvider).mockReturnValueOnce(provider);
      const resumed = await executor(
        jobId,
        {},
        context(
          adminClient(
            {
              prompt: "A red ball",
              model,
              output_format: "gif",
              resolution: "auto",
              size: "512x512",
              frame_count: 6,
              frame_duration_ms: 3000,
            },
            {
              attempt_count: 2,
              vendor_name: "ZHENZHEN/z-image",
              vendor_prediction_id: "z-task-1",
              vendor_prediction_created_at: new Date().toISOString(),
            },
          ),
        ),
      );
      expect(resumed).toMatchObject({ mime_type: "image/gif" });
      expect(
        fetchImpl.mock.calls.filter((call) => call[1]?.method === "POST"),
      ).toHaveLength(1);
    } finally {
      mocks.imageMetadataFormat = previousFormat;
      vi.useRealTimers();
    }
  });
  it("resumes the same provider prediction after a worker restart", async () => {
    const createPrediction = vi.fn();
    const getPrediction = vi.fn(async () => ({
      id: "pred-1",
      status: "succeeded" as const,
      output: "https://provider/image.png",
    }));
    vi.mocked(getImageProvider).mockReturnValueOnce({
      name: "image-provider",
      models: [],
      generate: vi.fn(),
      createPrediction,
      getPrediction,
    });
    const executor = getExecutor("image_generation");
    assert(executor);
    const result = await executor(
      jobId,
      {},
      context(
        adminClient(
          { prompt: "make it" },
          {
            attempt_count: 2,
            generation_started_at: new Date().toISOString(),
            vendor_prediction_id: "pred-1",
            vendor_prediction_created_at: new Date().toISOString(),
          },
        ),
      ),
    );
    expect(result).toMatchObject({ asset_id: "asset-1" });
    expect(createPrediction).not.toHaveBeenCalled();
    expect(getPrediction).toHaveBeenCalledExactlyOnceWith("pred-1");
  });

  it("retries a transient saved-image download without resubmitting the provider task", async () => {
    const generate = vi.fn();
    vi.mocked(getImageProvider).mockReturnValueOnce({
      name: "image-provider",
      models: [],
      generate,
    });
    const downloadRemoteAsset = vi
      .fn(async () => Buffer.from("image"))
      .mockRejectedValueOnce(
        new RemoteDownloadError("download_idle_timeout", "idle"),
      )
      .mockRejectedValueOnce(
        new RemoteDownloadError("download_stream_reset", "reset"),
      );
    const executor = getExecutor("image_generation");
    assert(executor);
    await expect(
      executor(
        jobId,
        {},
        Object.assign(
          context(
            adminClient(
              { prompt: "make it" },
              {
                vendor_output: {
                  url: "https://provider/image.png",
                  mime_type: "image/png",
                  width: 10,
                  height: 20,
                },
              },
            ),
          ),
          { downloadRemoteAsset },
        ),
      ),
    ).resolves.toMatchObject({ asset_id: "asset-1" });
    expect(downloadRemoteAsset).toHaveBeenCalledTimes(3);
    for (let attempt = 1; attempt <= 3; attempt++) {
      expect(downloadRemoteAsset).toHaveBeenNthCalledWith(
        attempt,
        "https://provider/image.png",
        expect.objectContaining({
          headersTimeoutMs: 30_000,
          idleTimeoutMs: 45_000,
          totalTimeoutMs: 300_000,
          logContext: { jobId, jobType: "image_generation", attempt },
        }),
      );
    }
    expect(generate).not.toHaveBeenCalled();
  });

  it.each([
    "download_total_timeout",
    "download_too_large",
    "download_http_error",
  ] as const)("does not retry a saved-image %s or resubmit", async (code) => {
    const generate = vi.fn();
    vi.mocked(getImageProvider).mockReturnValueOnce({
      name: "image-provider",
      models: [],
      generate,
    });
    mocks.downloadImageBuffer.mockRejectedValueOnce(
      new RemoteDownloadError(
        code,
        "fixture download error",
        code === "download_http_error" ? { statusCode: 404 } : {},
      ),
    );
    const executor = getExecutor("image_generation");
    assert(executor);
    await expect(
      executor(
        jobId,
        {},
        context(
          adminClient(
            { prompt: "make it" },
            {
              vendor_output: {
                url: "https://provider/image.png",
                mime_type: "image/png",
                width: 10,
                height: 20,
              },
            },
          ),
        ),
      ),
    ).rejects.toMatchObject({ code: "image_download_failed" });
    expect(mocks.downloadImageBuffer).toHaveBeenCalledOnce();
    expect(generate).not.toHaveBeenCalled();
  });

  it.each([401, 403, 404, 410, 400])(
    "clears a recoverable saved image URL only for expired HTTP %i",
    async (statusCode) => {
      const generate = vi.fn();
      vi.mocked(getImageProvider).mockReturnValueOnce({
        name: "image-provider",
        models: [],
        generate,
      });
      mocks.downloadImageBuffer.mockRejectedValueOnce(
        new RemoteDownloadError("download_http_error", "fixture", {
          statusCode,
        }),
      );
      const admin = adminClient(
        { prompt: "make it" },
        {
          vendor_prediction_id: "prediction-1",
          vendor_output: {
            url: "https://provider/image.png",
            mime_type: "image/png",
            width: 10,
            height: 20,
          },
        },
      ) as unknown as { from: ReturnType<typeof vi.fn> };
      const executor = getExecutor("image_generation");
      assert(executor);
      await expect(executor(jobId, {}, context(admin))).rejects.toMatchObject({
        code: "image_download_failed",
      });
      const updates = admin.from.mock.results.flatMap(({ value }) =>
        value.update.mock.calls.map(([update]: [unknown]) => update),
      );
      expect(
        updates.some(
          (update) =>
            JSON.stringify(update) === JSON.stringify({ vendor_output: null }),
        ),
      ).toBe(statusCode !== 400);
      expect(generate).not.toHaveBeenCalled();
    },
  );

  it("rejects an invalid SVG returned by the provider without storing it", async () => {
    const generate = vi.fn();
    vi.mocked(getImageProvider).mockReturnValueOnce({
      name: "image-provider",
      models: [],
      generate,
    });
    mocks.downloadImageBuffer.mockResolvedValueOnce(
      Buffer.from("<html>not an SVG</html>"),
    );
    const admin = adminClient(
      { prompt: "make it" },
      {
        vendor_output: {
          url: "https://provider/image.svg",
          mime_type: "image/svg+xml",
          width: 10,
          height: 20,
        },
      },
    ) as unknown as { from: ReturnType<typeof vi.fn> };
    const executor = getExecutor("image_generation");
    assert(executor);
    await expect(executor(jobId, {}, context(admin))).rejects.toMatchObject({
      code: "image_download_invalid",
    });
    expect(
      admin.from.mock.calls.some(([table]) => table === "asset_objects"),
    ).toBe(false);
    expect(generate).not.toHaveBeenCalled();
  });

  it.each(["sync", "async"] as const)(
    "reports %s image HTTP 404 as rejected",
    async (mode) => {
      const rejection = Object.assign(new Error("fixture"), {
        cause: { response: { status: "404" } },
      });
      const submit = vi.fn().mockRejectedValueOnce(rejection);
      vi.mocked(getImageProvider).mockReturnValueOnce({
        name: "image-provider",
        models: [],
        generate: mode === "sync" ? submit : vi.fn(),
        ...(mode === "async"
          ? { createPrediction: submit, getPrediction: vi.fn() }
          : {}),
      });
      const executor = getExecutor("image_generation");
      assert(executor);
      await expect(
        executor(jobId, {}, context(adminClient({ prompt: "fixture" }))),
      ).rejects.toMatchObject({
        code: "provider_generation_failed",
        message: expect.stringContaining("不会扣费"),
      });
      expect(submit).toHaveBeenCalledOnce();
    },
  );

  it("reports synchronous video HTTP 404 as rejected", async () => {
    generateVideo.mockRejectedValueOnce(
      Object.assign(new Error("fixture"), { response: { status: 404 } }),
    );
    const executor = getExecutor("video_generation");
    assert(executor);
    const error = await executor(
      jobId,
      {},
      context(adminClient({ prompt: "fixture" })),
    ).catch((error: unknown) => error);
    expect(error).toMatchObject({
      code: "provider_generation_failed",
      message: expect.stringContaining("不会扣费"),
    });
  });

  it.each([
    [
      "deterministic HTTP 400 rejection",
      { status: 400 },
      "provider_generation_failed",
    ],
    [
      "uncertain HTTP 408 response",
      { status: 408 },
      "provider_recovery_unavailable",
    ],
    [
      "uncertain HTTP 503 response",
      { status: 503 },
      "provider_recovery_unavailable",
    ],
    [
      "uncertain network reset",
      { code: "ECONNRESET" },
      "provider_recovery_unavailable",
    ],
    [
      "safety-filter rejection",
      { code: "safety_filter" },
      "provider_generation_failed",
    ],
  ])(
    "classifies synchronous generation failures from %s",
    async (_label, details, code) => {
      mocks.imageProviderGenerate.mockRejectedValueOnce(
        Object.assign(new Error("provider failure"), details),
      );
      vi.mocked(getImageProvider).mockReturnValueOnce({
        name: "image-provider",
        models: [],
        generate: mocks.imageProviderGenerate,
      });
      const executor = getExecutor("image_generation");
      assert(executor);
      await expect(
        executor(jobId, {}, context(adminClient({ prompt: "make it" }))),
      ).rejects.toMatchObject({ code });
    },
  );

  it("propagates an active provider cancellation without marking the receipt unknown", async () => {
    const controller = new AbortController();
    mocks.imageProviderGenerate.mockImplementationOnce(async () => {
      controller.abort();
      throw new Error("provider request interrupted locally");
    });
    vi.mocked(getImageProvider).mockReturnValueOnce({
      name: "image-provider",
      models: [],
      generate: mocks.imageProviderGenerate,
    });
    const executor = getExecutor("image_generation");
    assert(executor);
    await expect(
      executor(
        jobId,
        {},
        context(adminClient({ prompt: "make it" }), {}, controller.signal),
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
  });

  it("runs image preparation with the connection proxy and signal", async () => {
    const controller = new AbortController();
    const prepare = vi.fn(async (params: ImageGenerateParams) => {
      expect(currentConnectionProxy()?.mode).toBe("custom");
      expect(params.signal).toBe(controller.signal);
      controller.abort();
      return params;
    });
    const provider = {
      name: "image-provider",
      models: [],
      preparePrediction: prepare,
      createPrediction: vi.fn(),
      getPrediction: vi.fn(),
      generate: vi.fn(),
    };
    vi.mocked(getImageProvider).mockReturnValueOnce(provider);
    const executor = getExecutor("image_generation");
    assert(executor);
    await expect(
      executor(
        jobId,
        {},
        context(
          adminClient({ prompt: "make it", model: "image-model" }),
          {
            providerConnections: [
              {
                providerId: "",
                connectionId: "image-provider",
                proxy: { mode: "custom", url: "http://127.0.0.1:9" },
              },
            ],
          },
          controller.signal,
        ),
      ),
    ).rejects.toThrow();
    expect(prepare).toHaveBeenCalledOnce();
    expect(provider.createPrediction).not.toHaveBeenCalled();
  });

  it("stops an expired prediction after the original 30 minute deadline", async () => {
    const createPrediction = vi.fn();
    const getPrediction = vi.fn();
    vi.mocked(getImageProvider).mockReturnValueOnce({
      name: "image-provider",
      models: [],
      generate: vi.fn(),
      createPrediction,
      getPrediction,
    });
    const executor = getExecutor("image_generation");
    assert(executor);
    await expect(
      executor(
        jobId,
        {},
        context(
          adminClient(
            { prompt: "make it" },
            {
              vendor_prediction_id: "pred-1",
              vendor_prediction_created_at: new Date(
                Date.now() - 31 * 60 * 1000,
              ).toISOString(),
            },
          ),
        ),
      ),
    ).rejects.toMatchObject({ code: "provider_timeout" });
    expect(createPrediction).not.toHaveBeenCalled();
    expect(getPrediction).not.toHaveBeenCalled();
  });

  it("never resubmits a generation interrupted before its task ID was saved", async () => {
    const generate = vi.fn();
    vi.mocked(getImageProvider).mockReturnValueOnce({
      name: "image-provider",
      models: [],
      generate,
    });
    const executor = getExecutor("image_generation");
    assert(executor);
    await expect(
      executor(
        jobId,
        {},
        context(
          adminClient(
            { prompt: "make it" },
            { generation_started_at: new Date().toISOString() },
          ),
        ),
      ),
    ).rejects.toMatchObject({ code: "provider_recovery_unavailable" });
    expect(generate).not.toHaveBeenCalled();
  });

  it("persists generated images and applies free-plan watermark rules", async () => {
    const executor = getExecutor("image_generation");
    expect(executor).toBeDefined();
    if (!executor) throw new Error("image executor was not registered");
    const result = await executor(jobId, {}, context(adminClient()));
    expect(result).toMatchObject({
      asset_id: "asset-1",
      signed_url: "http://localhost:3001/api/uploads/asset-1/file",
      width: 10,
    });
    expect(mocks.imageProviderGenerate).toHaveBeenCalledWith(
      expect.objectContaining({ model: "image-model", prompt: "make it" }),
    );
    expect(applyWatermark).not.toHaveBeenCalled();
    expect(
      await readFile(
        join(localStorageRoot, "project-assets", String(result.object_path)),
      ),
    ).toEqual(Buffer.from("image"));
  });

  it("returns workflow results without inserting legacy elements", async () => {
    const executor = getExecutor("image_generation");
    assert(executor);
    const admin = adminClient(
      { prompt: "workflow image", node_id: "generator" },
      { canvas_id: "workflow-canvas" },
    );
    const result = await executor(jobId, {}, context(admin));
    expect(result).toMatchObject({
      asset_id: "asset-1",
      width: 10,
      height: 20,
    });
    expect((admin as { from: unknown }).from).not.toHaveBeenCalledWith(
      "canvases",
    );
  });

  it("returns workflow video results without inserting legacy elements", async () => {
    const executor = getExecutor("video_generation");
    assert(executor);
    const admin = adminClient(
      { prompt: "animate the image", node_id: "video" },
      { canvas_id: "workflow-canvas" },
    );
    const result = await executor(jobId, {}, context(admin));
    expect(result).toMatchObject({
      asset_id: "asset-1",
      mime_type: "video/mp4",
    });
    expect((admin as { from: unknown }).from).not.toHaveBeenCalledWith(
      "canvases",
    );
  });

  it("fails clearly when an image job row has no prompt or row", async () => {
    const executor = getExecutor("image_generation");
    if (!executor) throw new Error("image executor was not registered");
    await expect(
      executor(
        jobId,
        {},
        context({
          from: vi.fn(() => ({
            select: vi.fn(() => ({
              eq: vi.fn(() => ({
                single: vi.fn(async () => ({ data: null })),
              })),
            })),
          })),
        }),
      ),
    ).rejects.toThrow("not found in database");
    await expect(executor(jobId, {}, context(adminClient({})))).rejects.toThrow(
      "has no prompt",
    );
  });

  it("preserves independent image parameters from the stored queue payload", async () => {
    const executor = getExecutor("image_generation");
    if (!executor) throw new Error("image executor was not registered");
    await executor(
      jobId,
      {},
      context(
        adminClient({
          prompt: "A cat",
          aspect_ratio: "89:50",
          resolution: "1k",
          quality: "high",
          output_format: "webp",
          background: "transparent",
          output_compression: 0,
          complexity: "medium",
        }),
      ),
    );
    expect(mocks.imageProviderGenerate).toHaveBeenLastCalledWith(
      expect.objectContaining({
        aspectRatio: "89:50",
        resolution: "1k",
        outputFormat: "webp",
        background: "transparent",
        outputCompression: 0,
        complexity: "medium",
      }),
    );
  });

  it("persists queued GIF output with animation options and a GIF file extension", async () => {
    const root = await mkdtemp(join(tmpdir(), "zora-gif-executor-"));
    const executor = getExecutor("image_generation");
    if (!executor) throw new Error("image executor was not registered");
    mocks.imageMetadataFormat = "gif";
    mocks.imageProviderGenerate.mockImplementationOnce(async () => ({
      height: 20,
      mimeType: "image/gif",
      url: "https://provider/image.gif",
      width: 10,
    }));
    try {
      const result = await executor(
        jobId,
        {},
        context(
          adminClient({
            prompt: "A looping cat",
            model: "openai/official:gpt-image-2.6-sunburst",
            output_format: "gif",
            frame_count: 6,
            frame_duration_ms: 150,
          }),
          { authMode: "local", localStorageRoot: root, port: 3001 },
        ),
      );

      expect(mocks.imageProviderGenerate).toHaveBeenLastCalledWith(
        expect.objectContaining({
          model: "openai/official:gpt-image-2.6-sunburst",
          outputFormat: "gif",
          aspectRatio: "1:1",
          frameCount: 6,
          frameDurationMs: 150,
        }),
      );
      expect(result).toMatchObject({ mime_type: "image/gif" });
      const files = await readdir(root, { recursive: true });
      expect(files.some((file) => file.endsWith(".gif"))).toBe(true);
    } finally {
      mocks.imageMetadataFormat = "png";
      await rm(root, { force: true, recursive: true });
    }
  });

  it("persists data URI videos and wraps provider failures", async () => {
    const executor = getExecutor("video_generation");
    expect(executor).toBeDefined();
    if (!executor) throw new Error("video executor was not registered");
    const result = await executor(
      jobId,
      {},
      context(adminClient({ prompt: "animate" })),
    );
    expect(result).toMatchObject({
      asset_id: "asset-1",
      duration_seconds: 3,
      mime_type: "video/mp4",
    });
    expect(generateVideo).toHaveBeenCalledWith(
      "video-provider",
      expect.objectContaining({ prompt: "animate" }),
    );
    generateVideo.mockRejectedValueOnce(new Error("provider down"));
    await expect(executor(jobId, {}, context(adminClient()))).rejects.toThrow(
      "Video generation failed for model",
    );
  });

  it("persists generated media in local storage", async () => {
    const root = await mkdtemp(join(tmpdir(), "zora-executor-"));
    try {
      const env = {
        authMode: "local",
        localStorageRoot: root,
        port: 3001,
      };

      const imageExecutor = getExecutor("image_generation");
      const videoExecutor = getExecutor("video_generation");
      if (!imageExecutor || !videoExecutor) {
        throw new Error("generation executors were not registered");
      }

      const image = await imageExecutor(jobId, {}, context(adminClient(), env));
      const video = await videoExecutor(
        jobId,
        {},
        context(adminClient({ prompt: "animate" }), env),
      );

      expect(image).toMatchObject({
        signed_url: "http://localhost:3001/api/uploads/asset-1/file",
      });
      expect(video).toMatchObject({
        signed_url: "http://localhost:3001/api/uploads/asset-1/file",
      });
      const files = await readdir(root, { recursive: true });
      expect(files.some((file) => file.endsWith(".png"))).toBe(true);
      expect(files.some((file) => file.endsWith(".mp4"))).toBe(true);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });
});

it.each([
  {
    jobType: "image_generation",
    providerName: "image-provider",
    model: "image-model",
  },
  {
    jobType: "video_generation",
    providerName: "video-provider",
    model: "wan-video/wan-2.6",
  },
] as const)(
  "confirms remote cancellation through the $jobType executor",
  async ({ jobType, providerName, model }) => {
    const { LOCAL_USER_ID, LOCAL_WORKSPACE_ID } = await import("@zora/shared");
    const { loadServerEnv } = await import(
      "../../../../apps/server/src/config/env.js"
    );
    const { createLocalClient } = await import(
      "../../../../apps/server/src/local-client.js"
    );
    const { createFileQueue } = await import(
      "../../../../apps/server/src/queue/file-queue.js"
    );
    const { createJobService } = await import(
      "../../../../apps/server/src/features/jobs/job-service.js"
    );
    const root = await mkdtemp(join(tmpdir(), "zora-provider-cancel-"));
    const queue = createFileQueue(root);
    try {
      const env = loadServerEnv({ dataRoot: root }, {});
      const client = createLocalClient(env);
      await client.operation("bootstrap_local_viewer");
      const service = createJobService({
        createUserClient: () => client,
        getAdminClient: () => client,
      });
      const user = {
        id: LOCAL_USER_ID,
        accessToken: "local",
        email: "local@example.test",
        userMetadata: {},
      };
      const job = await service.createJob(user, {
        workspaceId: LOCAL_WORKSPACE_ID,
        jobType,
        payload: { prompt: "A cat", model },
      });
      await service.markRunning(job.id);
      const prediction = { id: "fixture-task", status: "canceled" as const };
      const provider = {
        name: providerName,
        models: [],
        generate: vi.fn(),
        createPrediction: vi.fn(async () => {
          expect(await service.cancelJob(user, job.id)).toMatchObject({
            status: "running",
            remote_cancel_status: "pending",
          });
          return prediction;
        }),
        getPrediction: vi.fn(async () => prediction),
        cancelPrediction: vi.fn(async () => true),
      };
      if (jobType === "image_generation")
        vi.mocked(getImageProvider).mockReturnValueOnce(provider);
      else vi.mocked(getVideoProvider).mockReturnValueOnce(provider);
      const executor = getExecutor(jobType);
      assert(executor);
      await expect(
        executor(
          job.id,
          {},
          {
            env,
            jobService: service,
            queueClient: queue,
            getAdminClient: () => client,
            queue: job.queue_name,
            msgId: 1,
            beginSubmission: (name, recoveryKey, canCancel) =>
              service.beginProviderSubmission(
                job.id,
                name,
                recoveryKey,
                canCancel,
              ),
            renewVt: async () => {},
          },
        ),
      ).rejects.toMatchObject({ code: "job_canceled" });
      expect(provider.createPrediction).toHaveBeenCalledOnce();
      expect(provider.cancelPrediction).toHaveBeenCalledExactlyOnceWith(
        "fixture-task",
        undefined,
      );
      expect(await service.getJobAdmin(job.id)).toMatchObject({
        status: "canceled",
        remote_cancel_status: "confirmed",
        vendor_prediction_id: "fixture-task",
      });
    } finally {
      await queue.shutdown();
      closeSqlite(root);
      await rm(root, { recursive: true, force: true });
    }
  },
);

describe("remote video downloads", () => {
  const url = "https://cdn.test/video.mp4";
  const objectPath = `${workspaceId}/generated/${jobId}.mp4`;

  async function runDownload(response: Response, signal?: AbortSignal) {
    const { loadServerEnv } = await import(
      "../../../../apps/server/src/config/env.js"
    );
    const { createLocalClient } = await import(
      "../../../../apps/server/src/local-client.js"
    );
    const executor = getExecutor("video_generation");
    assert(executor);
    const storage = join(localStorageRoot, "storage");
    const client = createLocalClient(
      loadServerEnv(
        { dataRoot: localStorageRoot, localStorageRoot: storage },
        {},
      ),
    );
    const admin = Object.assign(adminClient({ prompt: "animate" }), {
      database: client.database,
    });
    const open = mocks.openRemoteAsset.mockResolvedValue(response);
    generateVideo.mockResolvedValueOnce({
      url,
      mimeType: "video/mp4",
      width: 100,
      height: 200,
      durationSeconds: 3,
    });
    try {
      return await executor(
        jobId,
        {},
        context(
          admin,
          { localStorageRoot: storage },
          signal,
          mocks.openRemoteAsset,
        ),
      );
    } finally {
      closeSqlite(localStorageRoot);
      expect(open).toHaveBeenCalledOnce();
      expect(open).toHaveBeenCalledWith(
        url,
        expect.objectContaining({
          ...(signal ? { signal } : {}),
          headersTimeoutMs: 30_000,
          idleTimeoutMs: 60_000,
          totalTimeoutMs: 600_000,
          logContext: { jobId, jobType: "video_generation", attempt: 1 },
        }),
      );
      open.mockReset();
    }
  }

  it("streams every chunk to the claimed asset without reading an arrayBuffer", async () => {
    const chunks = [
      Buffer.from("video-"),
      Buffer.from("chunk-"),
      Buffer.from("end"),
    ];
    const response = new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          for (const chunk of chunks) controller.enqueue(chunk);
          controller.close();
        },
      }),
    );
    const arrayBuffer = vi.spyOn(response, "arrayBuffer");
    await expect(runDownload(response)).resolves.toMatchObject({
      object_path: objectPath,
      mime_type: "video/mp4",
    });
    const storage = join(localStorageRoot, "storage");
    expect(await readFile(join(storage, "project-assets", objectPath))).toEqual(
      Buffer.concat(chunks),
    );
    expect(await readdir(storage)).toEqual(["project-assets"]);
    expect(arrayBuffer).not.toHaveBeenCalled();
    expect(response.body?.locked).toBe(false);
  });

  it("cancels and discards a streamed download one byte over 500 MiB", async () => {
    // Reuse the same chunk to exercise the real limit with bounded memory.
    const chunk = new Uint8Array(8 * 1024 * 1024);
    const cancel = vi.fn();
    let pulls = 0;
    const response = new Response(
      new ReadableStream<Uint8Array>({
        pull(controller) {
          if (pulls < 62) controller.enqueue(chunk);
          if (pulls === 62)
            controller.enqueue(chunk.subarray(0, chunk.length / 2));
          if (pulls === 63) controller.enqueue(new Uint8Array(1));
          pulls += 1;
        },
        cancel,
      }),
    );
    const arrayBuffer = vi.spyOn(response, "arrayBuffer");
    await expect(runDownload(response)).rejects.toThrow(
      "Video download exceeds 500MB",
    );
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(arrayBuffer).not.toHaveBeenCalled();
    expect(response.body?.locked).toBe(false);
    expect(await readdir(join(localStorageRoot, "storage"))).toEqual([]);
  }, 15_000);

  it("aborts an in-progress download and removes the staging directory", async () => {
    const abort = new AbortController();
    const cancel = vi.fn();
    let notifyReading = () => {};
    const reading = new Promise<void>((resolve) => {
      notifyReading = resolve;
    });
    let pulls = 0;
    const response = new Response(
      new ReadableStream<Uint8Array>({
        pull(controller) {
          pulls += 1;
          if (pulls < 3) controller.enqueue(Buffer.from("partial-video"));
          else notifyReading();
        },
        cancel,
      }),
    );
    const arrayBuffer = vi.spyOn(response, "arrayBuffer");
    const download = runDownload(response, abort.signal);
    const rejection = expect(download).rejects.toThrow(/aborted/i);
    await reading;
    abort.abort();
    await rejection;
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(arrayBuffer).not.toHaveBeenCalled();
    expect(response.body?.locked).toBe(false);
    expect(await readdir(join(localStorageRoot, "storage"))).toEqual([]);
  });
});

it("resumes a persisted video download after restart without resubmission or duplicate workflow nodes", async () => {
  const { LOCAL_USER_ID, LOCAL_WORKSPACE_ID } = await import("@zora/shared");
  const { loadServerEnv } = await import(
    "../../../../apps/server/src/config/env.js"
  );
  const { createLocalClient } = await import(
    "../../../../apps/server/src/local-client.js"
  );
  const { createJobService } = await import(
    "../../../../apps/server/src/features/jobs/job-service.js"
  );
  const { createFileQueue } = await import(
    "../../../../apps/server/src/queue/file-queue.js"
  );
  const { processMessage } = await import(
    "../../../../apps/server/src/worker.js"
  );
  const root = await mkdtemp(join(tmpdir(), "zora-video-restart-"));
  const env = loadServerEnv(
    { dataRoot: root, localStorageRoot: join(root, "storage") },
    {},
  );
  const profile = getZhenzhenVideoModel("zhenzhen-video-v31-fast");
  assert(profile);
  const model = `ZHENZHEN/z-video:${profile.model}`;
  const vendorFetch = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ id: "video-task" }))
    .mockResolvedValueOnce(
      Response.json({
        status: "completed",
        metadata: { url: "https://cdn/video.mp4" },
      }),
    );
  const provider = new ZhenzhenVideoProvider("key", {
    name: "ZHENZHEN/z-video",
    models: [{ ...profile, id: model }],
    fetch: vendorFetch,
  });
  vi.mocked(getVideoProvider).mockReturnValue(provider);
  vi.mocked(getAvailableVideoModels)
    .mockReturnValueOnce([{ ...profile, id: model, provider: provider.name }])
    .mockReturnValueOnce([{ ...profile, id: model, provider: provider.name }])
    .mockReturnValueOnce([{ ...profile, id: model, provider: provider.name }]);
  const open = mocks.openRemoteAsset
    .mockRejectedValueOnce(
      Object.assign(new Error("Connection reset"), { code: "ECONNRESET" }),
    )
    .mockRejectedValueOnce(
      Object.assign(new Error("Connection reset"), { code: "ECONNRESET" }),
    )
    .mockRejectedValueOnce(
      Object.assign(new Error("Connection reset"), { code: "ECONNRESET" }),
    )
    .mockResolvedValue(new Response(Buffer.from("video")));
  const queue = createFileQueue(root);
  try {
    const client = createLocalClient(env);
    await client.operation("bootstrap_local_viewer");
    const created = await client.operation("create_project_with_canvas_local", {
      p_user_id: LOCAL_USER_ID,
      p_workspace_id: LOCAL_WORKSPACE_ID,
      p_name: "Video",
      p_slug: "video",
    });
    const { canvas } = created.data as { canvas: { id: string } };
    const service = createJobService({
      createUserClient: () => client,
      getAdminClient: () => client,
    });
    const job = await service.createJob(
      {
        id: LOCAL_USER_ID,
        accessToken: "local",
        email: "local@user",
        userMetadata: {},
      },
      {
        workspaceId: LOCAL_WORKSPACE_ID,
        canvasId: canvas.id,
        jobType: "video_generation",
        payload: { prompt: "A cat walks", model, duration: 8 },
      },
    );
    const [message] = await queue.read("video_generation_jobs", 300, 1);
    assert(message);
    const ctx = {
      env,
      jobService: service,
      queueClient: queue,
      getAdminClient: () => client,
      queue: "video_generation_jobs",
      msgId: message.msg_id,
      renewVt: async () => {},
      openRemoteAsset: mocks.openRemoteAsset,
    };
    await processMessage("video_generation_jobs", message, ctx, "test");
    const interrupted = await service.getJobAdmin(job.id);
    expect(interrupted).toMatchObject({
      status: "failed",
      vendor_prediction_id: "video-task",
    });
    const persisted = await client
      .from("background_jobs")
      .select("vendor_output")
      .eq("id", job.id)
      .single();
    expect(persisted.data?.vendor_output).toMatchObject({
      url: "https://cdn/video.mp4",
    });
    closeSqlite(root);
    const reopened = createLocalClient(env);
    const resumedService = createJobService({
      createUserClient: () => reopened,
      getAdminClient: () => reopened,
    });
    const resumedContext = {
      ...ctx,
      jobService: resumedService,
      getAdminClient: () => reopened,
      openRemoteAsset: mocks.openRemoteAsset,
    };
    await processMessage(
      "video_generation_jobs",
      message,
      resumedContext,
      "test",
    );
    const completed = await resumedService.getJobAdmin(job.id);
    expect(completed).toMatchObject({
      status: "succeeded",
      attempt_count: 2,
      result: { provider_metadata: { taskId: "video-task" } },
    });
    expect(vendorFetch).toHaveBeenCalledTimes(2);
    expect(
      JSON.parse(String(vendorFetch.mock.calls[0]?.[1]?.body)),
    ).toMatchObject({ model: profile.model });
    expect(open).toHaveBeenCalledTimes(4);
    expect(vendorFetch).toHaveBeenCalledTimes(2);
    expect(reopened.database.rows("asset_objects")).toHaveLength(1);
    const stored = await reopened
      .from("canvases")
      .select("content")
      .eq("id", canvas.id)
      .single();
    expect(stored.data?.content).toMatchObject({
      nodes: [
        expect.objectContaining({
          type: "video-generator",
          data: expect.objectContaining({
            outputs: [
              expect.objectContaining({
                jobId: job.id,
                sourceModel: model,
                providerMetadata: { taskId: "video-task" },
              }),
            ],
          }),
        }),
      ],
    });
    const content = stored.data?.content as { nodes: unknown[] };
    expect(content.nodes).toHaveLength(1);
    open.mockReset();
  } finally {
    vi.unstubAllGlobals();
    vi.mocked(getVideoProvider).mockImplementation(
      () => ({ generate: mocks.generateVideo }) as never,
    );
    await queue.shutdown();
    closeSqlite(root);
    await rm(root, { recursive: true, force: true });
  }
});

it("persists a queued image job in a workflow canvas across client restarts", async () => {
  const { LOCAL_USER_ID, LOCAL_WORKSPACE_ID } = await import("@zora/shared");
  const { loadServerEnv } = await import(
    "../../../../apps/server/src/config/env.js"
  );
  const { createLocalClient } = await import(
    "../../../../apps/server/src/local-client.js"
  );
  const { createJobService } = await import(
    "../../../../apps/server/src/features/jobs/job-service.js"
  );
  const { createFileQueue } = await import(
    "../../../../apps/server/src/queue/file-queue.js"
  );
  const { processMessage } = await import(
    "../../../../apps/server/src/worker.js"
  );
  const { readLocalAsset } = await import(
    "../../../../apps/server/src/features/uploads/upload-service.js"
  );
  const root = await mkdtemp(join(tmpdir(), "zora-job-restart-"));
  const env = loadServerEnv(
    { dataRoot: root, localStorageRoot: join(root, "storage") },
    {},
  );
  try {
    const client = createLocalClient(env);
    await client.operation("bootstrap_local_viewer");
    const service = createJobService({
      createUserClient: () => client,
      getAdminClient: () => client,
    });
    const user = {
      id: LOCAL_USER_ID,
      accessToken: "local",
      email: "local@user",
      userMetadata: {},
    };
    const created = await client.operation("create_project_with_canvas_local", {
      p_user_id: LOCAL_USER_ID,
      p_workspace_id: LOCAL_WORKSPACE_ID,
      p_name: "Late image",
      p_slug: "late-image",
    });
    assert(created.data);
    const { canvas } = created.data as { canvas: { id: string } };
    const job = await service.createJob(user, {
      workspaceId: LOCAL_WORKSPACE_ID,
      canvasId: canvas.id,
      jobType: "image_generation",
      payload: { prompt: "test", title: "Late image" },
    });
    const queue = createFileQueue(root);
    const [msg] = await queue.read("image_generation_jobs", 120, 1);
    assert(msg);
    await processMessage(
      "image_generation_jobs",
      msg,
      {
        env,
        jobService: service,
        queueClient: queue,
        getAdminClient: () => client,
        queue: "image_generation_jobs",
        msgId: msg.msg_id,
        renewVt: async () => {},
      },
      "test",
    );
    const reopened = createLocalClient(env);
    const result = await reopened
      .from("background_jobs")
      .select("*")
      .eq("id", job.id)
      .single();
    expect(result.error).toBeNull();
    expect(result.data).toMatchObject({
      status: "succeeded",
      attempt_count: 1,
    });
    assert(result.data);
    const output = result.data.result as {
      object_path: string;
      asset_id: string;
      canvas_node_id?: string;
    };
    const saved = await reopened
      .from("canvases")
      .select("content")
      .eq("id", canvas.id)
      .single();
    expect(saved.error).toBeNull();
    expect(saved.data?.content).toMatchObject({
      format: "zora-workflow",
      nodes: [
        expect.objectContaining({
          id: output.canvas_node_id,
          type: "image-input",
          data: expect.objectContaining({
            assetId: output.asset_id,
            outputs: [
              expect.objectContaining({
                assetId: output.asset_id,
                jobId: job.id,
              }),
            ],
          }),
        }),
      ],
    });
    expect(reopened.database.rows("asset_references")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ asset_id: output.asset_id }),
      ]),
    );
    const executor = getExecutor("image_generation");
    assert(executor);
    const again = await executor(job.id, {}, {
      env,
      getAdminClient: () => reopened,
      renewVt: async () => {},
    } as never);
    expect(again.canvas_node_id).toBe(output.canvas_node_id);
    expect(
      (
        await reopened
          .from("canvases")
          .select("content")
          .eq("id", canvas.id)
          .single()
      ).data?.content,
    ).toEqual(saved.data?.content);
    expect(
      await readLocalAsset(
        env.localStorageRoot,
        "project-assets",
        output.object_path,
      ),
    ).toEqual(Buffer.from("image"));
    expect(
      await createFileQueue(root).read("image_generation_jobs", 120, 1),
    ).toEqual([]);
    await queue.shutdown();
  } finally {
    closeSqlite(root);
    await rm(root, { recursive: true, force: true });
  }
});

it("keeps the executor claim alive until processing finishes", async () => {
  vi.useFakeTimers();
  const renewVt = vi.fn(async () => {});
  const heartbeat = executorHeartbeat({ renewVt }, 120);
  try {
    await vi.advanceTimersByTimeAsync(60_000);
    expect(renewVt).toHaveBeenCalledExactlyOnceWith(120);
  } finally {
    clearInterval(heartbeat);
    vi.useRealTimers();
  }
});

it("restores historical asset URLs from SQLite and reuses only byte-identical buffered output", async () => {
  const { loadServerEnv } = await import(
    "../../../../apps/server/src/config/env.js"
  );
  const { createLocalClient } = await import(
    "../../../../apps/server/src/local-client.js"
  );
  const env = loadServerEnv(
    {
      dataRoot: localStorageRoot,
      localStorageRoot: join(localStorageRoot, "storage"),
    },
    {},
  );
  const client = createLocalClient(env);
  try {
    const objectPath = `${workspaceId}/generated/${jobId}.png`;
    const original = Buffer.from(ONE_PIXEL_PNG, "base64");
    await writeGeneratedBuffer({ env }, objectPath, original);
    await expect(
      writeGeneratedBuffer({ env }, objectPath, original),
    ).resolves.toBeUndefined();
    await expect(
      writeGeneratedBuffer({ env }, objectPath, Buffer.from("different")),
    ).rejects.toMatchObject({ code: "EEXIST" });
    const assetId = "legacy-fixture";
    client.database.sqlite
      .prepare("INSERT INTO asset_objects(_key,data) VALUES (?,?)")
      .run(
        assetId,
        JSON.stringify({
          id: assetId,
          bucket: "project-assets",
          object_path: objectPath,
          mime_type: "image/png",
        }),
      );
    await expect(
      restoreExecutorMedia(
        { env, getAdminClient: () => client },
        { input: [`/api/uploads/${assetId}/file`] },
      ),
    ).resolves.toEqual({ input: [`data:image/png;base64,${ONE_PIXEL_PNG}`] });
    await expect(
      restoreExecutorMedia(
        { env, getAdminClient: () => client },
        "/api/uploads/missing/file",
      ),
    ).rejects.toThrow("Job input asset is missing");
  } finally {
    closeSqlite(localStorageRoot);
  }
});
