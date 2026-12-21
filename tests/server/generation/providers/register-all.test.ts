import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  expandResolutionSupport,
  imageToolModelBindingFor,
  isUpscaleResolutionSupported,
  resolveRegionEditStrategy,
} from "@zora/shared";
import Fastify from "fastify";
import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ZhenzhenImageProvider } from "@zora/addon-zhenzhen/server/image-adapter";
import { formatImageModelCatalogForAgent } from "../../../../apps/server/src/agent/media-model-catalog-prompt.js";
import { resolveImageRequestWithPreference } from "../../../../apps/server/src/agent/media-preference-merge.js";
import { buildApp } from "../../../../apps/server/src/app.js";
import { loadServerEnv } from "../../../../apps/server/src/config/env.js";
import { closeSqlite } from "../../../../apps/server/src/database/sqlite-connection.js";
import { getExecutor } from "../../../../apps/server/src/features/jobs/job-executor.js";
import { createJobService } from "../../../../apps/server/src/features/jobs/job-service.js";
import "../../../../apps/server/src/features/jobs/executors/image-generation.js";
import { ZHENZHEN_CONNECTIONS } from "@zora/addon-zhenzhen/config";
import { ZhenzhenVideoProvider } from "@zora/addon-zhenzhen/server/video-provider";
import { emptyWorkflowContent } from "../../../../apps/server/src/features/canvas/workflow-canvas-service.js";
import { buildRegionEditGenerateParams } from "../../../../apps/server/src/features/jobs/region-edit-request.js";
import { buildUpscaleGenerateParams } from "../../../../apps/server/src/features/jobs/upscale-request.js";
import {
  fromImageJobPayload,
  prepareCanonicalImageRequest,
  toImageJobPayload,
} from "../../../../apps/server/src/generation/image-request-service.js";
import { registerAllProviders } from "../../../../apps/server/src/generation/providers/register-all.js";
import {
  clearProviders,
  getAvailableImageModels,
  getAvailableVideoModels,
  getImageProvider,
  getVideoProvider,
  resolveVideoProviderName,
} from "../../../../apps/server/src/generation/providers/registry.js";
import { registerImageModelRoutes } from "../../../../apps/server/src/http/image-models.js";
import { registerVideoModelRoutes } from "../../../../apps/server/src/http/video-models.js";
import { createLocalClient } from "../../../../apps/server/src/local-client.js";
import { createFileQueue } from "../../../../apps/server/src/queue/file-queue.js";

describe("registerAllProviders OpenAI connections", () => {
  afterEach(() => clearProviders());

  it("registers Seedream image actions only for OpenAI image connections", () => {
    registerAllProviders(
      loadServerEnv(
        {
          providerConnections: [
            {
              providerId: "relay",
              connectionId: "images",
              protocol: "openai-image",
              baseUrl: "https://relay.test/v1",
              apiKey: "fixture",
              capabilities: ["image"],
              models: ["seedream-v5.5"],
              enabled: true,
            },
            {
              providerId: "relay",
              connectionId: "responses",
              protocol: "responses",
              baseUrl: "https://relay.test/v1",
              apiKey: "fixture",
              capabilities: ["image"],
              models: ["seedream-v5.5"],
              enabled: true,
            },
          ],
        },
        {},
      ),
    );
    const models = getAvailableImageModels();
    const imageModel = models.find(
      (model) => model.id === "relay/images:seedream-v5.5",
    );
    const responsesModel = models.find(
      (model) => model.id === "relay/responses:seedream-v5.5",
    );
    if (!imageModel || !responsesModel)
      throw new Error("Expected both Seedream connection models");
    expect(imageModel?.imageCapabilities).toMatchObject({
      maxInputImages: 10,
      inputModes: ["text-to-image", "image-to-image"],
      requestFields: expect.arrayContaining(["image"]),
    });
    expect(imageToolModelBindingFor(imageModel, "cutout")).toBeDefined();
    expect(imageToolModelBindingFor(imageModel, "erase")).toBeDefined();
    expect(imageToolModelBindingFor(imageModel, "repaint")).toBeDefined();
    expect(imageToolModelBindingFor(imageModel, "expand")).toBeDefined();
    expect(responsesModel?.imageCapabilities).toMatchObject({
      maxInputImages: 0,
      inputModes: ["text-to-image"],
    });
    expect(imageToolModelBindingFor(responsesModel, "cutout")).toBeUndefined();
    expect(imageToolModelBindingFor(responsesModel, "erase")).toBeUndefined();
  });

  it("keeps ZHENZHEN chat, image and supported video models on separate connections", () => {
    registerAllProviders(
      loadServerEnv(
        {
          providerConnections: ZHENZHEN_CONNECTIONS.map((config) => ({
            ...config,
            capabilities: [...config.capabilities],
            apiKey: "shared-key",
            enabled: true,
            models:
              config.connectionId === "z-chat"
                ? ["zhenzhen/gk-4.6"]
                : config.connectionId === "z-image"
                  ? ["zhenzhen-image-g-v2.6-flare"]
                  : ["zhenzhen-video-v31-quality", "minimax-h3"],
          })),
        },
        {},
      ),
    );
    expect(getImageProvider("ZHENZHEN/z-image")).toBeInstanceOf(
      ZhenzhenImageProvider,
    );
    expect(getVideoProvider("ZHENZHEN/z-video")).toBeInstanceOf(
      ZhenzhenVideoProvider,
    );
    expect(getAvailableImageModels().map((model) => model.id)).toEqual([
      "ZHENZHEN/z-image:zhenzhen-image-g-v2.6-flare",
    ]);
    expect(getAvailableVideoModels()).toMatchObject([
      {
        id: "ZHENZHEN/z-video:zhenzhen-video-v31-quality",
        details: { limits: { maxInputImages: 2, allowedDurations: [8] } },
      },
    ]);
    expect(getAvailableVideoModels()).toHaveLength(1);
  });

  it("uses the same declared model capabilities in the directory, repaint and expand submissions", async () => {
    const openaiMask = [
      "gpt-image-2.5-flare",
      "gpt-image-2.5-sunburst",
      "gpt-image-2.6-flare",
      "gpt-image-2.6-sunburst",
    ];
    const zhenzhenMask = [
      "zhenzhen-image-g-v2.6-flare",
      "zhenzhen-image-g-v2.6-sunburst",
    ];
    const oldOpenai = [
      "gpt-image-1",
      "gpt-image-1-mini",
      "gpt-image-1.5",
      "gpt-image-2",
      "chatgpt-image-latest",
    ];
    const openaiReferences = [
      "nano-banana-3",
      "gemini-nano-banana-3-8k",
      "nano-banana-2.1",
      "nano-banana-pro",
      "nano-banana",
      "nano-banana-2",
      "gemini-3.1-flash-image-preview",
      "gpt-image-1",
      "gpt-image-1-mini",
      "gpt-image-1.5",
      "gpt-image-2",
      "chatgpt-image-latest",
    ];
    const gemini = [
      "nano-banana-3",
      "nano-banana-2.1",
      "gemini-3.1-flash-image-preview",
      "gemini-3-pro-image-preview",
      "gemini-2.5-flash-image",
    ];
    const zhenzhenReferences = [
      "2.1",
      "2.1-lowprice",
      "2",
      "2-lite",
      "pro",
      "pro-lowprice",
      "flash",
    ]
      .map((model) => `zhenzhen-image-nb-${model}`)
      .concat([
        "zhenzhen-image-g-v2.6-lowprice",
        "zhenzhen-image-g-v2.5-flare",
        "zhenzhen-image-g-v2.5-sunburst",
        "zhenzhen-image-g-v2.5-lowprice",
      ]);
    const oldZhenzhen = [
      "zhenzhen-image-g-v2.6-lowprice",
      "zhenzhen-image-g-v2.5-flare",
      "zhenzhen-image-g-v2.5-sunburst",
      "zhenzhen-image-g-v2.5-lowprice",
    ];
    const connection = {
      enabled: true,
      apiKey: "fixture",
      baseUrl: "https://relay.test/v1",
      capabilities: ["image"] as const,
    };
    const root = await mkdtemp(join(tmpdir(), "zora-region-capabilities-"));
    const env = loadServerEnv(
      {
        dataRoot: root,
        localStorageRoot: join(root, "storage"),
        providerConnections: [
          {
            ...connection,
            providerId: "change2pro",
            connectionId: "image-openai",
            protocol: "openai-image",
            models: [...openaiMask, ...openaiReferences, ...oldOpenai],
          },
          {
            ...connection,
            providerId: "change2pro",
            connectionId: "wrong-protocol",
            protocol: "responses",
            models: [...openaiMask, ...openaiReferences],
          },
          {
            ...connection,
            providerId: "relay",
            connectionId: "other-image",
            protocol: "openai-image",
            models: openaiMask,
          },
          {
            ...connection,
            providerId: "change2pro",
            connectionId: "image-gemini",
            protocol: "gemini",
            models: gemini,
          },
          {
            ...connection,
            providerId: "relay",
            connectionId: "gemini",
            protocol: "gemini",
            models: ["nano-banana-2.1"],
          },
          {
            ...connection,
            providerId: "ZHENZHEN",
            connectionId: "z-image",
            protocol: "openai-image",
            models: [...zhenzhenMask, ...zhenzhenReferences, ...oldZhenzhen],
          },
        ].map((item) => ({ ...item, capabilities: [...item.capabilities] })),
      },
      {},
    );

    const app = buildApp({ env });
    const upstream = vi.fn(() => {
      throw new Error("Unexpected provider request");
    });
    vi.stubGlobal("fetch", upstream);
    try {
      const response = await app.inject("/api/image-models");
      expect(response.statusCode).toBe(200);
      const models = response.json().models as ReturnType<
        typeof getAvailableImageModels
      >;
      const enabled = [
        ["change2pro/image-openai", openaiMask, "mask"],
        ["change2pro/image-openai", openaiReferences, "reference-images"],
        ["relay/other-image", openaiMask, "mask"],
        ["change2pro/image-gemini", gemini, "reference-images"],
        ["relay/gemini", ["nano-banana-2.1"], "reference-images"],
        ["ZHENZHEN/z-image", zhenzhenMask, "mask"],
        ["ZHENZHEN/z-image", zhenzhenReferences, "reference-images"],
      ] as const;
      expect(
        models.flatMap(
          (model) => imageToolModelBindingFor(model, "erase") ?? [],
        ),
      ).toEqual(
        enabled.flatMap(([connectionId, modelIds]) =>
          modelIds.map((modelId) => ({ connectionId, modelId })),
        ),
      );
      for (const [route, modelIds, mode] of enabled) {
        for (const modelId of modelIds) {
          const model = models.find(({ id }) => id === `${route}:${modelId}`);
          expect(resolveRegionEditStrategy(model?.imageCapabilities)).toBe(
            mode,
          );
          const fields = model?.imageCapabilities?.requestFields;
          if (model?.protocol === "gemini") {
            expect(fields).toContain("contents");
          } else if (model?.providerId === "ZHENZHEN") {
            if (mode === "mask")
              expect(fields).toEqual(
                expect.arrayContaining(["images", "mask_url", "markup_url"]),
              );
            else expect(fields ?? []).not.toContain("mask_url");
          } else {
            expect(fields).toContain("image[]");
            if (mode === "mask") expect(fields).toContain("mask");
            else expect(fields).not.toContain("mask");
          }
        }
      }
      for (const [route, modelIds] of [
        ["change2pro/wrong-protocol", [...openaiMask, ...openaiReferences]],
      ] as const) {
        for (const modelId of modelIds) {
          const model = models.find(({ id }) => id === `${route}:${modelId}`);
          expect(model, `${route}:${modelId}`).toBeDefined();
          expect(
            resolveRegionEditStrategy(model?.imageCapabilities),
          ).toBeUndefined();
        }
      }

      const created = await app.inject({
        method: "POST",
        url: "/api/projects",
        payload: { name: "Repaint fixture" },
      });
      expect(created.statusCode, created.body).toBe(201);
      const {
        id: projectId,
        primaryCanvas: { id: canvasId },
      } = created.json().project;
      async function upload(name: string, bytes: Buffer) {
        const form = new FormData();
        form.append("projectId", projectId);
        form.append("canvasId", canvasId);
        form.append(
          "file",
          new Blob([new Uint8Array(bytes)], { type: "image/png" }),
          name,
        );
        const body = new Response(form);
        const contentType = body.headers.get("content-type");
        if (!contentType) throw new Error("Missing multipart content type");
        const result = await app.inject({
          method: "POST",
          url: "/api/uploads",
          headers: { "content-type": contentType },
          payload: Buffer.from(await body.arrayBuffer()),
        });
        expect(result.statusCode, result.body).toBe(201);
        return result.json().asset.id;
      }
      const imageAssetId = await upload(
        "original.png",
        await sharp({
          create: { width: 16, height: 16, channels: 3, background: "blue" },
        })
          .png()
          .toBuffer(),
      );
      const selectionAssetId = await upload(
        "selection.png",
        await sharp(Buffer.alloc(16 * 16 * 4, 255).fill(0, 4), {
          raw: { width: 16, height: 16, channels: 4 },
        })
          .png()
          .toBuffer(),
      );
      const saved = await app.inject({
        method: "PUT",
        url: `/api/workflow-canvases/${canvasId}`,
        payload: {
          content: {
            ...emptyWorkflowContent,
            nodes: [
              {
                id: "source",
                type: "image-input",
                position: { x: 0, y: 0 },
                data: { label: "Original", assetId: imageAssetId },
              },
            ],
          },
        },
      });
      expect(saved.statusCode, saved.body).toBe(200);
      for (const model of models) {
        const binding = { connectionId: model.provider, modelId: model.model };
        const upscaleBinding = imageToolModelBindingFor(model, "upscale");
        const settings = await app.inject({
          method: "PUT",
          url: "/api/workspace/settings",
          payload: {
            imageActions: {
              repaint: { type: "model", ...binding },
              expand: { type: "model", ...binding },
              ...(upscaleBinding
                ? { upscale: { type: "model", ...upscaleBinding } }
                : {}),
            },
          },
        });
        expect(settings.statusCode, settings.body).toBe(200);
        const submission = await app.inject({
          method: "POST",
          url: "/api/jobs/image-region-edit",
          payload: {
            canvasId,
            sourceNodeId: "source",
            imageAssetId,
            selectionAssetId,
            binding,
            operation: "repaint",
            requestId: crypto.randomUUID(),
          },
        });
        const expand = { left: 1, top: 1, right: 3, bottom: 1 };
        const expanded = await app.inject({
          method: "POST",
          url: "/api/jobs/image-region-edit",
          payload: {
            canvasId,
            sourceNodeId: "source",
            imageAssetId,
            binding,
            expand,
            operation: "expand",
            requestId: crypto.randomUUID(),
          },
        });
        if (imageToolModelBindingFor(model, "erase")) {
          expect(submission.statusCode, `${model.id}: ${submission.body}`).toBe(
            201,
          );
          expect(expanded.statusCode, expanded.body).toBe(201);
          expect(expanded.json().job.payload).toMatchObject({
            model: model.id,
            region_edit: { operation: "expand", expand, binding },
          });
          const highResolution = await app.inject({
            method: "POST",
            url: "/api/jobs/image-region-edit",
            payload: {
              canvasId,
              sourceNodeId: "source",
              imageAssetId,
              binding,
              expand,
              operation: "expand",
              resolution: "4k",
              requestId: crypto.randomUUID(),
            },
          });
          if (expandResolutionSupport(model.imageCapabilities).supports4k) {
            expect(highResolution.statusCode, highResolution.body).toBe(201);
            expect(
              highResolution.json().job.payload.region_edit.resolution,
            ).toBe("4k");
          } else {
            expect(highResolution.statusCode, highResolution.body).toBe(400);
            expect(highResolution.json().error.message).toBe(
              "当前扩图模型不支持 4K 清晰度。",
            );
          }
          expect(submission.json().job.payload).toMatchObject({
            model: model.id,
            region_edit: { operation: "repaint", binding },
          });
          if (upscaleBinding)
            for (const resolution of ["2k", "4k", "8k"] as const) {
              const upscale = await app.inject({
                method: "POST",
                url: "/api/jobs/image-region-edit",
                payload: {
                  canvasId,
                  sourceNodeId: "source",
                  imageAssetId,
                  binding: upscaleBinding,
                  operation: "upscale",
                  resolution,
                  requestId: crypto.randomUUID(),
                },
              });
              if (
                isUpscaleResolutionSupported(
                  model.imageCapabilities,
                  resolution,
                )
              )
                expect(upscale.statusCode, upscale.body).toBe(201);
              else expect(upscale.statusCode, upscale.body).toBe(400);
            }
          if (
            model.model === "nano-banana-3" ||
            model.model === "gemini-nano-banana-3-8k"
          ) {
            expect(highResolution.statusCode, highResolution.body).toBe(201);
            expect(imageToolModelBindingFor(model, "upscale")).toEqual(binding);
            expect(model.imageCapabilities?.resolutions).toContain("8k");
            const upscale = buildUpscaleGenerateParams(
              { model: model.id, prompt: "Upscale", resolution: "8k" },
              {
                width: 16,
                height: 16,
                dataUrl: "data:image/png;base64,AAAA",
              },
              model.imageCapabilities,
            );
            expect(upscale).toMatchObject({
              resolution: "4k",
              task: "upscale",
            });
            expect(model.imageCapabilities).toMatchObject({
              outputFormats: ["png", "svg"],
              nativeUpscale: true,
              backgrounds: expect.arrayContaining(["transparent"]),
            });
            expect(imageToolModelBindingFor(model, "cutout")).toEqual(binding);
          }
        } else {
          expect(submission.statusCode, `${model.id}: ${submission.body}`).toBe(
            400,
          );
          expect(submission.json().error.message).toContain("不支持该型号");
          expect(expanded.statusCode, expanded.body).toBe(400);
          expect(expanded.json().error.message).toContain("不支持该型号");
        }
      }
      const cutoutModel = models.find((model) => model.model === "gpt-image-1");
      const binding =
        cutoutModel && imageToolModelBindingFor(cutoutModel, "cutout");
      if (!cutoutModel || !binding)
        throw new Error("Missing transparent image model fixture");
      const settings = await app.inject({
        method: "PUT",
        url: "/api/workspace/settings",
        payload: { imageActions: { cutout: { type: "model", ...binding } } },
      });
      expect(settings.statusCode, settings.body).toBe(200);
      const cutoutRequest = {
        canvasId,
        sourceNodeId: "source",
        imageAssetId,
        binding,
        operation: "cutout",
        requestId: crypto.randomUUID(),
      };
      const cutout = await app.inject({
        method: "POST",
        url: "/api/jobs/image-region-edit",
        payload: cutoutRequest,
      });
      expect(cutout.statusCode, cutout.body).toBe(201);
      const queued = cutout.json().job;
      expect(queued.payload).toMatchObject({
        model: cutoutModel.id,
        region_edit: cutoutRequest,
      });
      const retry = await app.inject({
        method: "POST",
        url: "/api/jobs/image-region-edit",
        payload: cutoutRequest,
      });
      expect(retry.json().job.id).toBe(queued.id);
      const admin = createLocalClient(env);
      const jobService = createJobService({
        createUserClient: () => admin,
        getAdminClient: () => admin,
      });
      const png = await sharp(Buffer.from([10, 20, 30, 255, 0, 0, 0, 0]), {
        raw: { width: 2, height: 1, channels: 4 },
      })
        .png()
        .toBuffer();
      const provider = getImageProvider(binding.connectionId);
      const validate = vi.spyOn(provider, "validateParams");
      const generate = vi.spyOn(provider, "generate").mockResolvedValue({
        url: `data:image/png;base64,${png.toString("base64")}`,
        mimeType: "image/png",
        width: 2,
        height: 1,
      });
      const run = getExecutor("image_generation");
      if (!run) throw new Error("Missing image generation executor");
      await jobService.markRunning(queued.id);
      const result = await run(queued.id, queued.payload, {
        jobService,
        env,
        queueClient: createFileQueue(root),
        getAdminClient: () => admin,
        queue: "image_generation_jobs",
        msgId: 1,
        renewVt: async () => {},
      });
      expect(validate).not.toHaveBeenCalled();
      expect(generate).toHaveBeenCalledWith(
        expect.objectContaining({
          background: "transparent",
          outputFormat: "png",
          inputImages: [expect.stringMatching(/^data:image\/png;base64,/)],
        }),
      );
      expect(result).toMatchObject({
        mime_type: "image/png",
        width: 2,
        height: 1,
      });
      const updated = (
        await app.inject(`/api/workflow-canvases/${canvasId}`)
      ).json().canvas.content;
      expect(
        updated.nodes.some(
          (node: { data: { label: string } }) => node.data.label === "抠图结果",
        ),
      ).toBe(true);
      const expandBinding = imageToolModelBindingFor(
        models.find((model) => model.model === "gpt-image-2.6-flare") ??
          cutoutModel,
        "expand",
      );
      if (!expandBinding) throw new Error("Missing expand model");
      expect(
        (
          await app.inject({
            method: "PUT",
            url: "/api/workspace/settings",
            payload: {
              imageActions: {
                expand: { type: "model", ...expandBinding },
                upscale: { type: "model", ...expandBinding },
              },
            },
          })
        ).statusCode,
      ).toBe(200);
      const expandRequest = {
        canvasId,
        sourceNodeId: "preview",
        imageAssetId,
        binding: expandBinding,
        operation: "expand",
        nodeId: "placeholder",
        resolution: "2k",
        requestId: crypto.randomUUID(),
        expand: { left: 1, top: 0, right: 0, bottom: 3 },
      };
      const canvasContentUrl = `/api/workflow-canvases/${canvasId}`;
      const cap = await app.inject({
        method: "PUT",
        url: canvasContentUrl,
        payload: {
          content: {
            ...emptyWorkflowContent,
            actions: { expand: { type: "model", ...binding } },
            nodes: [
              {
                id: "source",
                type: "image-input",
                position: { x: 0, y: 0 },
                data: { assetId: imageAssetId },
              },
              {
                id: "preview",
                type: "image-preview",
                position: { x: 0, y: 500 },
                data: { label: "Preview" },
              },
              {
                id: "placeholder",
                type: "image-input",
                position: { x: 500, y: 500 },
                data: {
                  status: "queued",
                  imageAction: {
                    kind: "expand",
                    sourceNodeId: "preview",
                    imageAssetId,
                    requestId: expandRequest.requestId,
                    expand: expandRequest.expand,
                    resolution: expandRequest.resolution,
                  },
                },
              },
              ...Array.from({ length: 497 }, (_, i) => ({
                id: `other-${i}`,
                type: "image-input",
                position: { x: 1000, y: i },
                data: { label: "Other" },
              })),
            ],
            edges: [
              {
                id: "preview-edge",
                source: "source",
                target: "preview",
                sourceHandle: "image",
                targetHandle: "image",
              },
            ],
          },
        },
      });
      expect(cap.statusCode, cap.body).toBe(200);
      const submitExpand = (patch: Record<string, unknown> = {}) =>
        app.inject({
          method: "POST",
          url: "/api/jobs/image-region-edit",
          payload: { ...expandRequest, ...patch },
        });
      expect((await submitExpand({ nodeId: undefined })).statusCode).toBe(409);
      expect(
        (await submitExpand({ expand: { ...expandRequest.expand, right: 1 } }))
          .statusCode,
      ).toBe(409);
      const expanded = await submitExpand();
      expect(expanded.statusCode, expanded.body).toBe(201);
      expect(expanded.json().job.payload).toMatchObject({
        node_id: "placeholder",
        region_edit: expandRequest,
      });
      expect((await submitExpand()).json().job.id).toBe(expanded.json().job.id);
      expect(
        (await submitExpand({ note: "different payload" })).statusCode,
      ).toBe(409);
      const recovered = (
        await app.inject(`${canvasContentUrl}?recoverJobs=true`)
      ).json().canvas.content;
      expect(recovered.nodes[2].data.jobId).toBe(expanded.json().job.id);
      const upscaleRequest = {
        operation: "upscale",
        canvasId,
        sourceNodeId: "preview",
        nodeId: "placeholder",
        imageAssetId,
        binding: expandBinding,
        requestId: crypto.randomUUID(),
      };
      const saveUpscale = async (assetId: string) => {
        recovered.nodes[0].data.assetId = assetId;
        recovered.nodes[2].data = {
          status: "queued",
          imageAction: {
            kind: "upscale",
            sourceNodeId: "preview",
            imageAssetId: assetId,
            requestId: upscaleRequest.requestId,
          },
        };
        const saved = await app.inject({
          method: "PUT",
          url: canvasContentUrl,
          payload: { content: recovered },
        });
        expect(saved.statusCode, saved.body).toBe(200);
      };
      const submitUpscale = (patch: Record<string, unknown> = {}) =>
        app.inject({
          method: "POST",
          url: "/api/jobs/image-region-edit",
          payload: { ...upscaleRequest, ...patch },
        });
      const oversized = await upload(
        "oversized.png",
        await sharp({
          create: {
            width: 6000,
            height: 4001,
            channels: 3,
            background: "white",
          },
        })
          .png()
          .toBuffer(),
      );
      await saveUpscale(oversized);
      const rejected = await submitUpscale({ imageAssetId: oversized });
      expect(rejected.statusCode, rejected.body).toBe(400);
      expect(rejected.body).toContain("2400 万像素");
      await saveUpscale(imageAssetId);
      expect((await submitUpscale({ nodeId: undefined })).statusCode).toBe(409);
      expect(
        (await submitUpscale({ requestId: crypto.randomUUID() })).statusCode,
      ).toBe(409);
      const upscaled = await submitUpscale();
      expect(upscaled.statusCode, upscaled.body).toBe(201);
      const upscaleJob = upscaled.json().job;
      expect(upscaleJob.payload).toMatchObject({
        node_id: "placeholder",
        region_edit: upscaleRequest,
      });
      expect((await submitUpscale()).json().job.id).toBe(upscaleJob.id);
      expect((await submitUpscale({ note: "changed" })).statusCode).toBe(409);
      const upscaleRecovery = (
        await app.inject(`${canvasContentUrl}?recoverJobs=true`)
      ).json().canvas.content;
      expect(upscaleRecovery.nodes[2].data.jobId).toBe(upscaleJob.id);
      expect(upstream).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
      await app.close();
      closeSqlite(root);
      await rm(root, { recursive: true, force: true });
    }
  });

  it("uses the fitted expand dimensions and outside-only mask in the ZHENZHEN prediction request", async () => {
    const id = "ZHENZHEN/z-image:zhenzhen-image-g-v2.6-flare";
    const width = 960;
    const height = 768;
    const selection = Buffer.alloc(width * height, 255);
    selection[1] = 0;
    const fetchFixture = vi
      .fn<typeof fetch>()
      .mockImplementation(async (url, init) => {
        if (String(url).endsWith("/files/upload")) {
          const file = (init?.body as FormData).get("file");
          if (!(file instanceof Blob)) throw new Error("Missing upload");
          const mask = await sharp(Buffer.from(await file.arrayBuffer()))
            .extractChannel("alpha")
            .raw()
            .toBuffer();
          expect([...mask.subarray(0, 3)]).toEqual([0, 255, 0]);
          return Response.json({ url: "https://fixture.test/mask.png" });
        }
        expect(JSON.parse(String(init?.body))).toMatchObject({
          size: "960x768",
          images: ["https://fixture.test/base.png"],
          mask_url: "https://fixture.test/mask.png",
        });
        return Response.json({ task_id: "expand-task" });
      });
    const provider = new ZhenzhenImageProvider("fixture", {
      name: "ZHENZHEN/z-image",
      models: [
        {
          id,
          model: "zhenzhen-image-g-v2.6-flare",
          displayName: "Fixture",
          description: "",
        },
      ],
      fetch: fetchFixture,
    });
    await expect(
      provider.createPrediction(
        await buildRegionEditGenerateParams(
          { model: id, prompt: "Expand" },
          {
            width,
            height,
            selection,
            original: "https://fixture.test/base.png",
            marked: "unused",
          },
          provider.models[0]?.imageCapabilities,
        ),
      ),
    ).resolves.toMatchObject({ id: "expand-task" });
    expect(fetchFixture).toHaveBeenCalledTimes(2);
  });

  it("exposes saved MiniMax H3 OW models through the video directory with ZHENZHEN routing", async () => {
    const models = ["minimax-h3-ow-i2v-fast", "minimax-h3-ow-t2v"];
    registerAllProviders(
      loadServerEnv(
        {
          providerConnections: [
            {
              providerId: "ZHENZHEN",
              connectionId: "z-video",
              protocol: "openai-video",
              baseUrl: "https://api.seedance.nz/v1",
              capabilities: ["video"],
              apiKey: "video-key",
              models: [...models, "minimax-h3-ow-i2v-fast"],
              enabled: true,
            },
          ],
        },
        {},
      ),
    );
    const app = Fastify();
    try {
      await registerVideoModelRoutes(app);
      const response = await app.inject({
        method: "GET",
        url: "/api/video-models",
      });
      expect(response.statusCode).toBe(200);
      expect(response.json().models).toHaveLength(2);
      expect(response.json().models).toMatchObject(
        models.map((model) => ({
          id: `ZHENZHEN/z-video:${model}`,
          model,
          provider: "ZHENZHEN/z-video",
          providerId: "ZHENZHEN",
          connectionId: "z-video",
          protocol: "openai-video",
          capabilities: {
            textToVideo: true,
            imageToVideo: true,
            videoToVideo: true,
          },
          limits: {
            maxInputImages: 9,
            allowedDurations: [5, 10, 15],
            allowedResolutions: ["480p", "720p", "1080p"],
          },
        })),
      );
      for (const model of models)
        expect(resolveVideoProviderName(`ZHENZHEN/z-video:${model}`)).toBe(
          "ZHENZHEN/z-video",
        );
    } finally {
      await app.close();
    }
  });

  it("routes the existing ZHENZHEN connection to async without changing historical model IDs", () => {
    registerAllProviders(
      loadServerEnv(
        {
          providerConnections: [
            {
              providerId: "ZHENZHEN",
              connectionId: "z-image",
              protocol: "openai-image",
              apiKey: "existing-key",
              baseUrl: "https://api.seedance.nz/v1",
              capabilities: ["image"],
              models: [
                "zhenzhen-image-g-v2.6-sunburst",
                "zhenzhen-image-nb-2.1",
                "gpt-4",
                "sora-2",
              ],
              enabled: true,
            },
            {
              providerId: "ZHENZHEN",
              connectionId: "custom-relay",
              protocol: "openai-image",
              apiKey: "relay-key",
              baseUrl: "https://relay.test/v1",
              capabilities: ["image"],
              models: ["gpt-image-2.6-flare"],
              enabled: true,
            },
          ],
        },
        {},
      ),
    );
    expect(getImageProvider("ZHENZHEN/z-image")).toBeInstanceOf(
      ZhenzhenImageProvider,
    );
    expect(getImageProvider("ZHENZHEN/custom-relay")).not.toBeInstanceOf(
      ZhenzhenImageProvider,
    );
    expect(getAvailableImageModels()).toMatchObject([
      {
        id: "ZHENZHEN/z-image:zhenzhen-image-g-v2.6-sunburst",
        imageCapabilities: {
          outputFormats: expect.arrayContaining(["gif"]),
          gif: expect.any(Object),
        },
        connectionId: "z-image",
      },
      { id: "ZHENZHEN/z-image:zhenzhen-image-nb-2.1" },
      { id: "ZHENZHEN/custom-relay:gpt-image-2.6-flare" },
    ]);
    expect(
      getAvailableImageModels()[1]?.imageCapabilities?.outputFormats,
    ).toEqual([]);
    expect(getAvailableVideoModels()).toEqual([]);
  });

  it("does not register an image provider from the retired generic OpenAI variables", () => {
    registerAllProviders(
      loadServerEnv(
        {},
        {
          OPENAI_API_KEY: "legacy-key",
          OPENAI_API_BASE: "https://legacy.example/v1",
        },
      ),
    );

    expect(getAvailableImageModels()).toEqual([]);
  });

  it("registers GPT image models only under the configured image connection", () => {
    registerAllProviders(
      loadServerEnv(
        {},
        {
          LOOMIC_PROVIDER_CHANGE2PRO_ENABLED: "true",
          LOOMIC_PROVIDER_CHANGE2PRO_BASE_URL: "https://api.change2pro.com",
          LOOMIC_PROVIDER_CHANGE2PRO_IMAGE_OPENAI_API_KEY: "image-key",
          LOOMIC_PROVIDER_CHANGE2PRO_IMAGE_OPENAI_MODELS: "gpt-image-test",
        },
      ),
    );

    expect(getAvailableImageModels()).toMatchObject([
      {
        id: "change2pro/image-openai:gpt-image-test",
        provider: "change2pro/image-openai",
        connectionId: "image-openai",
      },
    ]);
  });

  it("selects the image implementation from protocol instead of connection ID", () => {
    registerAllProviders(
      loadServerEnv(
        {
          providerConnections: [
            {
              providerId: "openai",
              connectionId: "image-backup",
              protocol: "openai-image",
              apiKey: "image-key",
              baseUrl: "https://api.openai.example/v1",
              capabilities: ["image"],
              models: ["dall-e-test"],
              enabled: true,
            },
          ],
        },
        {},
      ),
    );

    expect(getAvailableImageModels()).toMatchObject([
      {
        id: "openai/image-backup:dall-e-test",
        provider: "openai/image-backup",
      },
    ]);
  });

  it.each([
    ["gemini-nano-banana-2.1", "1k"],
    ["nano-banana-pro", "2k"],
    ["gemini-nano-banana-3", "1k"],
    ["gemini-nano-banana-3-8k", "1k"],
  ] as const)(
    "publishes %s resolution tiers for both protocols and preserves canonical requests",
    async (native, geminiDefault) => {
      const nano3 =
        native === "gemini-nano-banana-3" ||
        native === "gemini-nano-banana-3-8k";
      const resolutions = nano3
        ? ["1k", "2k", "4k", "8k", "auto"]
        : ["1k", "2k", "4k", "auto"];
      const alias = "vendor-nano";
      const connection = {
        providerId: "relay",
        apiKey: "fixture",
        baseUrl: "https://relay.test/v1",
        capabilities: ["image" as const],
        enabled: true,
        modelRules: {
          [alias]: { baseModel: native, category: "image" as const },
        },
      };
      registerAllProviders(
        loadServerEnv(
          {
            providerConnections: [
              {
                ...connection,
                connectionId: "images",
                protocol: "openai-image",
                models: [native, alias, "nano-banana-2"],
              },
              {
                ...connection,
                connectionId: "gemini",
                protocol: "gemini",
                models: [alias],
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
        for (const [
          route,
          wireModel,
          protocol,
          defaultResolution,
          sizeField,
        ] of [
          ["images", native, "openai-image", "auto", "image_size"],
          ["images", alias, "openai-image", "auto", "image_size"],
          ["gemini", alias, "gemini", geminiDefault, "imageSize"],
        ] as const) {
          const id = `relay/${route}:${wireModel}`;
          const model = models.find((item) => item.id === id);
          expect(model).toMatchObject({
            model: wireModel,
            protocol,
            ...(wireModel === alias ? { capabilityModel: native } : {}),
            imageCapabilities: {
              resolutions,
              ...(protocol === "openai-image" || geminiDefault === "1k"
                ? { defaultResolution }
                : {}),
              requestFields: expect.arrayContaining([sizeField]),
            },
          });
          if (nano3) {
            expect(model?.imageCapabilities).toMatchObject({
              layerDecomposition: "prompt-multi-image",
              layerDecompositionOptions: {
                resolutions: ["1k", "2k", "4k"],
                supportsSeed: false,
              },
            });
          } else {
            expect(
              model?.imageCapabilities?.layerDecomposition,
            ).toBeUndefined();
          }
          if (nano3 && protocol === "openai-image")
            expect(model).toMatchObject({
              imageCapabilities: {
                outputFormats: ["png", "svg"],
                backgrounds: ["auto", "opaque", "transparent"],
                nativeUpscale: true,
                thinkingLevels: ["minimal", "medium", "high"],
                defaultThinkingLevel: "medium",
              },
            });
          for (const resolution of [
            undefined,
            "auto",
            "2k",
            ...(nano3 ? ["8k"] : []),
          ]) {
            const input = {
              model: id,
              prompt: "A cat",
              ...(resolution ? { resolution } : {}),
            };
            const prepared = prepareCanonicalImageRequest(input);
            expect(prepared.params).toMatchObject({
              model: id,
              resolution: resolution ?? defaultResolution,
            });
            if (nano3) expect(prepared.params).not.toHaveProperty("quality");
            expect(
              fromImageJobPayload(toImageJobPayload(prepared)).params,
            ).toEqual(prepared.params);
          }
        }
        expect(
          models.find(({ id }) => id === "relay/images:nano-banana-2")
            ?.imageCapabilities?.resolutions,
        ).toEqual(["1k", "2k", "4k", "auto"]);
        const catalog = formatImageModelCatalogForAgent(
          getAvailableImageModels(),
        ).split("\n");
        expect(
          catalog.filter((line) =>
            line.includes(`resolutions=${resolutions.join("/")}`),
          ),
        ).toHaveLength(nano3 ? 3 : 4);
        if (nano3) {
          for (const [model, expected] of [
            ["relay/images:vendor-nano", "8k"],
            ["relay/images:nano-banana-2", "auto"],
          ] as const) {
            const request = resolveImageRequestWithPreference(
              { prompt: "A cat" },
              {
                mode: "manual",
                models: [model],
                params: { resolution: "8k" },
              },
            );
            expect(
              prepareCanonicalImageRequest(request).params.resolution,
            ).toBe(expected);
          }
        }
      } finally {
        await app.close();
      }
    },
  );

  it("marks GPT Image 2.6 GIF support by model ID for official and relay connections", () => {
    registerAllProviders(
      loadServerEnv(
        {
          providerConnections: [
            {
              providerId: "openai",
              connectionId: "official",
              protocol: "openai-image",
              apiKey: "official-key",
              baseUrl: "https://api.openai.com/v1",
              capabilities: ["image"],
              models: [
                "gpt-image-2.6-sunburst",
                "gpt-image-2.6-flare",
                "gpt-image-1.5",
              ],
              enabled: true,
            },
            {
              providerId: "openai",
              connectionId: "relay",
              protocol: "openai-image",
              apiKey: "relay-key",
              baseUrl: "https://relay.example/v1",
              capabilities: ["image"],
              models: ["gpt-image-2.6-sunburst", "gpt-image-2.6-flare"],
              enabled: true,
            },
          ],
        },
        {},
      ),
    );

    expect(
      getAvailableImageModels().map(({ imageCapabilities, protocol }) => ({
        gif: imageCapabilities?.outputFormats.includes("gif"),
        protocol,
      })),
    ).toEqual(
      [true, true, false, true, true].map((gif) => ({
        gif,
        protocol: "openai-image",
      })),
    );
  });

  it.each(["responses", "chat-completions", "openai-image", "gemini"] as const)(
    "recognizes image 2.6 aliases only through OpenAI adapters using %s",
    (protocol) => {
      registerAllProviders(
        loadServerEnv(
          {
            providerConnections: [
              {
                providerId: "relay",
                connectionId: "image",
                protocol,
                apiKey: "key",
                baseUrl: "https://relay.example/v1",
                capabilities: ["image"],
                enabled: true,
                models: ["zhenzhen-image-g-v2.6-lowprice"],
              },
            ],
          },
          {},
        ),
      );
      expect(getAvailableImageModels()).toMatchObject([
        {
          id: "relay/image:zhenzhen-image-g-v2.6-lowprice",
          model: "zhenzhen-image-g-v2.6-lowprice",
        },
      ]);
      const model = getAvailableImageModels()[0];
      expect(model?.imageCapabilities?.outputFormats.includes("gif")).toBe(
        protocol !== "gemini",
      );
      expect(model?.protocol).toBe(protocol);
    },
  );

  it.each(["responses", "chat-completions", "openai-image", "gemini"] as const)(
    "keeps model controls scoped to the adapter using %s",
    (protocol) => {
      registerAllProviders(
        loadServerEnv(
          {
            providerConnections: [
              {
                providerId: "relay",
                connectionId: "image",
                protocol,
                apiKey: "key",
                baseUrl: "https://relay.example/v1",
                capabilities: ["image"],
                enabled: true,
                models: [
                  "gpt-image-1",
                  "gpt-image-1-mini",
                  "gpt-image-1.5",
                  "gpt-image-2",
                  "gpt-image-2.5",
                  "dall-e-3",
                  "gemini-2.5-flash-image",
                ],
              },
            ],
          },
          {},
        ),
      );
      for (const model of getAvailableImageModels()) {
        expect(model.imageCapabilities?.outputFormats).not.toContain("gif");
        expect(model.protocol).toBe(protocol);
        if (model.model === "gemini-2.5-flash-image" && protocol !== "gemini")
          expect(model.imageCapabilities?.requestFields).toEqual([
            "aspect_ratio",
            ...(protocol === "openai-image" ? ["image[]"] : []),
          ]);
      }
    },
  );

  it.each(["responses", "chat-completions", "openai-image", "gemini"] as const)(
    "registers only unique image models from a mixed %s connection",
    (protocol) => {
      registerAllProviders(
        loadServerEnv(
          {
            providerConnections: [
              {
                providerId: "mixed",
                connectionId: "all",
                protocol,
                apiKey: "key",
                baseUrl: "https://api.example.test/v1",
                capabilities: ["chat"],
                models: ["gpt-4", "dall-e-3", "dall-e-3", "sora-2"],
                enabled: true,
              },
            ],
          },
          {},
        ),
      );
      expect(getAvailableImageModels().map((model) => model.id)).toEqual([
        "mixed/all:dall-e-3",
      ]);
    },
  );

  it("does not register media for disabled, keyless or chat-only model lists", () => {
    const base = {
      providerId: "mixed",
      connectionId: "all",
      protocol: "responses" as const,
      apiKey: "key",
      baseUrl: "https://api.example.test/v1",
      capabilities: ["image" as const],
      models: ["dall-e-3"],
      enabled: true,
    };
    registerAllProviders(
      loadServerEnv(
        {
          providerConnections: [
            { ...base, enabled: false },
            { ...base, apiKey: "" },
            { ...base, models: ["gpt-4"] },
          ],
        },
        {},
      ),
    );
    expect(getAvailableImageModels()).toEqual([]);
    expect(getAvailableVideoModels()).toEqual([]);
  });

  it.each(["responses", "chat-completions", "openai-image", "gemini"] as const)(
    "ignores non-plugin video models on %s",
    (protocol) => {
      const model = protocol === "gemini" ? "veo-2.0-generate-001" : "sora-2";
      registerAllProviders(
        loadServerEnv(
          {
            providerConnections: [
              {
                providerId: "mixed",
                connectionId: "all",
                protocol,
                apiKey: "key",
                baseUrl: "https://api.example.test",
                capabilities: ["chat"],
                models: ["gpt-4", "dall-e-3", model, model],
                enabled: true,
              },
            ],
          },
          {},
        ),
      );
      expect(getAvailableVideoModels()).toEqual([]);
      expect(() => resolveVideoProviderName(`mixed/all:${model}`)).toThrow(
        "No provider registered",
      );
      expect(getAvailableImageModels().map((item) => item.id)).toEqual([
        "mixed/all:dall-e-3",
      ]);
    },
  );
});

it("skips image-search connections during generation registration", () => {
  clearProviders();
  try {
    registerAllProviders(
      loadServerEnv(
        {
          providerConnections: [
            {
              providerId: "pictures",
              connectionId: "search",
              protocol: "image-search",
              baseUrl: "https://provider.test",
              apiKey: "test-key",
              enabled: true,
              capabilities: ["search", "image", "video"],
              models: ["gpt-image-1", "sora-2"],
            },
          ],
        },
        {},
      ),
    );
    expect(
      [...getAvailableImageModels(), ...getAvailableVideoModels()].some(
        ({ id }) => id.startsWith("pictures/"),
      ),
    ).toBe(false);
  } finally {
    clearProviders();
  }
});
