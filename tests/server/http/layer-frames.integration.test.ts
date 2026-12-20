import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  LOCAL_USER_ID,
  LOCAL_WORKSPACE_ID,
  type LayerDecompositionOptions,
  layerDecompositionJobResultSchema,
} from "@zora/shared";
import sharp from "sharp";
import { expect, it, vi } from "vitest";
import { buildApp } from "../../../apps/server/src/app.js";
import { loadServerEnv } from "../../../apps/server/src/config/env.js";
import { closeSqlite } from "../../../apps/server/src/database/sqlite-connection.js";
import { emptyWorkflowContent } from "../../../apps/server/src/features/canvas/workflow-canvas-service.js";
import { getExecutor } from "../../../apps/server/src/features/jobs/job-executor.js";
import { createJobService } from "../../../apps/server/src/features/jobs/job-service.js";
import { layerFrameAssets } from "../../../apps/server/src/features/jobs/layer-frame-assets.js";
import { registerAllProviders } from "../../../apps/server/src/generation/providers/register-all.js";
import { clearProviders } from "../../../apps/server/src/generation/providers/registry.js";
import { createLocalClient } from "../../../apps/server/src/local-client.js";
import { createFileQueue } from "../../../apps/server/src/queue/file-queue.js";
import "../../../apps/server/src/features/jobs/executors/image-generation.js";

it("queues, recovers and composites a decomposed frame with idempotent asset writes", async () => {
  const root = await mkdtemp(join(tmpdir(), "zora-layer-routes-"));
  const modelId = "seedream-v5.5/layer-decomposition";
  const nb3 = "zhenzhen-image-nb-3-layer-decomposition";
  const genericAlias = "vendor-layer-alias";
  const protocols = ["gemini", "openai-image"] as const;
  const env = loadServerEnv(
    {
      dataRoot: root,
      providerConnections: [
        {
          enabled: true,
          apiKey: "fixture",
          providerId: "relay",
          connectionId: "layers",
          baseUrl: "https://relay.test/v1",
          protocol: "openai-image",
          capabilities: ["image"],
          models: [modelId, "seedream-v5.5", "doubao-seedream-5-5"],
        },
        {
          enabled: true,
          apiKey: "fixture",
          providerId: "ZHENZHEN",
          connectionId: "z-image",
          baseUrl: "https://fixture.test/v1",
          protocol: "openai-image",
          capabilities: ["image"],
          models: [nb3, `${nb3}-lowprice`],
        },
        ...protocols.map((protocol) => ({
          enabled: true,
          apiKey: "fixture",
          providerId: "relay",
          connectionId: protocol,
          baseUrl: "https://relay.test",
          protocol,
          capabilities: ["image" as const],
          models: [genericAlias],
          modelRules: {
            [genericAlias]: {
              baseModel: "nano-banana-3",
              category: "image" as const,
            },
          },
        })),
      ],
    },
    {},
  );
  const app = buildApp({ env });
  try {
    const raw = await sharp(Buffer.from([255, 0, 0, 255, 0, 0, 0, 0]), {
      raw: { width: 2, height: 1, channels: 4 },
    })
      .png()
      .toBuffer();
    const layerBackground = await sharp({
      create: { width: 4, height: 4, channels: 3, background: "#ffffff" },
    })
      .png()
      .toBuffer();
    const isolated = async (x: number, y: number, color: readonly number[]) => {
      const pixels = Buffer.alloc(4 * 4 * 4);
      pixels.set(color, (y * 4 + x) * 4);
      return sharp(pixels, { raw: { width: 4, height: 4, channels: 4 } })
        .png()
        .toBuffer();
    };
    const fixtureLayers = [
      layerBackground,
      await isolated(1, 2, [255, 0, 0, 255]),
      await isolated(2, 1, [0, 0, 255, 255]),
    ].map((layer) => layer.toString("base64"));
    const upstream = vi.fn(
      async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
        if (url === "data:,") return new Response("");
        const request = new Request(url, init);
        const pathname = new URL(request.url).pathname;
        if (pathname.endsWith(":generateContent")) {
          expect(pathname).toBe(
            `/v1beta/models/${genericAlias}:generateContent`,
          );
          expect(await request.json()).toMatchObject({
            generationConfig: {
              responseModalities: ["IMAGE"],
              imageConfig: { imageSize: "1K", aspectRatio: "1:1" },
              thinkingConfig: { thinkingLevel: "HIGH" },
            },
          });
          return Response.json({
            candidates: [
              {
                content: {
                  parts: fixtureLayers.map((data) => ({
                    inlineData: { data, mimeType: "image/png" },
                  })),
                },
              },
            ],
          });
        }
        if (pathname === "/v1/images/edits") {
          const form = await request.formData();
          expect(form.get("model")).toBe(genericAlias);
          expect(form.get("aspect_ratio")).toBe("1:1");
          expect(form.get("image_size")).toBe("1K");
          return Response.json({
            data: fixtureLayers.map((b64_json) => ({ b64_json })),
          });
        }
        expect(pathname).toBe("/v1/images/generations");
        expect(await request.json()).toMatchObject({
          prompt: "只拆人物和背景",
        });
        return Response.json({
          data: [
            { b64_json: raw.toString("base64") },
            { b64_json: raw.toString("base64") },
          ],
        });
      },
    );
    const providerPosts = () =>
      upstream.mock.calls.filter(([, init]) => init?.method === "POST").length;
    vi.stubGlobal("fetch", upstream);
    registerAllProviders(env);
    expect(
      (await app.inject("/api/image-models"))
        .json()
        .models.map(({ model }: { model: string }) => model),
    ).toEqual(
      expect.arrayContaining([
        "seedream-v5.5",
        "doubao-seedream-5-5",
        genericAlias,
      ]),
    );
    expect((await app.inject("/api/image-models")).json().models).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ model: modelId })]),
    );
    expect(
      (await app.inject("/api/image-models?imageTools=true"))
        .json()
        .models.map(({ model }: { model: string }) => model),
    ).toEqual(expect.arrayContaining([modelId, nb3, `${nb3}-lowprice`]));

    const project = (
      await app.inject({
        method: "POST",
        url: "/api/projects",
        payload: { name: "Frame fixture" },
      })
    ).json().project;
    const canvasId = project.primaryCanvas.id;
    const form = new FormData();
    form.append("projectId", project.id);
    form.append("canvasId", canvasId);
    form.append(
      "file",
      new Blob([new Uint8Array(raw)], { type: "image/png" }),
      "source.png",
    );
    const body = new Response(form);
    const filed = await app.inject({
      method: "POST",
      url: "/api/uploads",
      headers: { "content-type": body.headers.get("content-type") ?? "" },
      payload: Buffer.from(await body.arrayBuffer()),
    });
    expect(filed.statusCode, filed.body).toBe(201);
    const imageAssetId = filed.json().asset.id;
    const binding = { connectionId: "relay/layers", modelId };
    const settings = await app.inject({
      method: "PUT",
      url: "/api/workspace/settings",
      payload: { imageActions: { decompose: { type: "model", ...binding } } },
    });
    expect(settings.statusCode, settings.body).toBe(200);
    const request = {
      canvasId,
      imageAssetId,
      binding,
      nodeId: "frame",
      sourceNodeId: "source",
      requestId: crypto.randomUUID(),
      note: "  只拆人物和背景  ",
    };
    const url = `/api/workflow-canvases/${canvasId}`;
    type Input = typeof request & { options?: LayerDecompositionOptions };
    const savePending = (input: Input) =>
      app.inject({
        method: "PUT",
        url,
        payload: {
          content: {
            ...emptyWorkflowContent,
            nodes: [
              {
                id: "source",
                position: { x: 0, y: 0 },
                type: "image-input",
                data: { assetId: imageAssetId },
              },
              {
                id: "frame",
                position: { x: 100, y: 0 },
                type: "layer-frame",
                data: {
                  status: "queued",
                  imageAction: {
                    kind: "decompose",
                    sourceNodeId: "source",
                    imageAssetId,
                    requestId: input.requestId,
                    note: input.note,
                    ...(input.options
                      ? { decomposeOptions: input.options }
                      : {}),
                  },
                },
              },
            ],
          },
        },
      });
    const submit = (payload: Input) =>
      app.inject({
        method: "POST",
        url: "/api/jobs/layer-decomposition",
        payload,
      });
    const seedreamWithOptions = { ...request, options: { numLayers: 3 } };
    expect((await savePending(seedreamWithOptions)).statusCode).toBe(200);
    const unsupported = await submit(seedreamWithOptions);
    expect(unsupported.statusCode, unsupported.body).toBe(400);
    expect(unsupported.json().error.message).toContain("不支持拆图层进阶");
    const longSeedream = { ...request, note: "拆".repeat(2001) };
    expect((await savePending(longSeedream)).statusCode).toBe(200);
    const tooLong = await submit(longSeedream);
    expect(tooLong.statusCode, tooLong.body).toBe(400);
    expect(tooLong.json().error.message).toContain("2000");
    expect((await savePending(request)).statusCode).toBe(200);
    const changedNote = await submit({ ...request, note: "只保留人物" });
    expect(changedNote.statusCode, changedNote.body).toBe(409);
    const submitted = await submit(request);
    expect(submitted.statusCode, submitted.body).toBe(201);
    const job = submitted.json().job;
    expect(job.max_attempts).toBe(1);
    expect(
      (await submit({ ...request, note: "只拆人物和背景" })).json().job.id,
    ).toBe(job.id);
    expect((await submit({ ...request, note: "只保留人物" })).statusCode).toBe(
      409,
    );
    expect((await submit({ ...request, nodeId: "other" })).statusCode).toBe(
      409,
    );
    expect(
      (await app.inject(`${url}?recoverJobs=true`)).json().canvas.content
        .nodes[1].data.jobId,
    ).toBe(job.id);
    const admin = createLocalClient(env);
    const jobService = createJobService({
      createUserClient: () => admin,
      getAdminClient: () => admin,
    });
    const run = getExecutor("image_generation");
    if (!run) throw new Error("Missing image executor");
    await jobService.markRunning(job.id);
    const result = layerDecompositionJobResultSchema.parse(
      await run(job.id, job.payload, {
        jobService,
        env,
        queueClient: createFileQueue(root),
        getAdminClient: () => admin,
        queue: "image_generation_jobs",
        msgId: 1,
        renewVt: async () => {},
      }),
    );
    expect(upstream).toHaveBeenCalledOnce();
    expect(result.layers).toHaveLength(2);
    expect(result.layers[0]?.assetId).toBe(result.layers[1]?.assetId);
    const composite = (layers: typeof result.layers) =>
      app.inject({
        method: "POST",
        url: "/api/layer-frames/composite",
        payload: {
          canvasWidth: result.canvasWidth,
          canvasHeight: result.canvasHeight,
          layers,
        },
      });
    const composed = await composite(result.layers);
    expect(composed.statusCode, composed.body).toBe(200);
    expect(composed.json()).toMatchObject({
      assetId: result.composite_asset_id,
      signature: result.composite_signature,
    });
    expect(
      (
        await composite(
          result.layers.map((layer) => ({ ...layer, visible: false })),
        )
      ).json().error.code,
    ).toBe("no_visible_layers");
    const [first] = result.layers;
    if (!first) throw new Error("Missing fixture layer");
    const frameSave = await app.inject({
      method: "PUT",
      url,
      payload: {
        content: {
          ...emptyWorkflowContent,
          nodes: [
            {
              id: "frame",
              position: { x: 100, y: 0 },
              type: "layer-frame",
              data: {
                status: "succeeded",
                layers: result.layers,
                canvasWidth: result.canvasWidth,
                canvasHeight: result.canvasHeight,
                assetId: result.composite_asset_id,
                compositeSignature: result.composite_signature,
              },
            },
          ],
        },
      },
    });
    expect(frameSave.statusCode, frameSave.body).toBe(200);
    const cutout = {
      connectionId: binding.connectionId,
      modelId: "doubao-seedream-5-5",
    };
    const changed = await app.inject({
      method: "PUT",
      url: "/api/workspace/settings",
      payload: {
        imageActions: {
          cutout: { type: "model", ...cutout },
          decompose: { type: "model", ...binding },
        },
      },
    });
    expect(changed.statusCode, changed.body).toBe(200);
    const layerEdit = await app.inject({
      method: "POST",
      url: "/api/jobs/image-region-edit",
      payload: {
        canvasId,
        sourceNodeId: "frame",
        imageAssetId: first.assetId,
        binding: cutout,
        operation: "cutout",
        requestId: crypto.randomUUID(),
      },
    });
    expect(layerEdit.statusCode, layerEdit.body).toBe(201);
    const foreign = layerFrameAssets(admin, env, {
      workspaceId: crypto.randomUUID(),
      userId: job.created_by,
    });
    await expect(foreign.read(first.assetId)).rejects.toMatchObject({
      statusCode: 403,
    });
    expect(
      (await composite([{ ...first, assetId: crypto.randomUUID() }]))
        .statusCode,
    ).toBe(403);

    const advanced: Input = {
      ...request,
      binding: { connectionId: "ZHENZHEN/z-image", modelId: nb3 },
      requestId: crypto.randomUUID(),
      note: "拆".repeat(10_000),
      options: {
        numLayers: 3,
        layers: ["背景", "人物", "道具"],
        resolution: "4k",
        aspectRatio: "21:9",
        seed: 0,
      },
    };
    const bindAdvanced = (binding: Input["binding"]) =>
      app.inject({
        method: "PUT",
        url: "/api/workspace/settings",
        payload: { imageActions: { decompose: { type: "model", ...binding } } },
      });
    const bound = await bindAdvanced(advanced.binding);
    expect(bound.statusCode, bound.body).toBe(200);
    expect((await savePending(advanced)).statusCode).toBe(200);
    const different = {
      ...advanced,
      options: { ...advanced.options, seed: 1 },
    };
    expect((await submit(different)).statusCode).toBe(409);
    const advancedJob = await submit(advanced);
    expect(advancedJob.statusCode, advancedJob.body).toBe(201);
    const queued = advancedJob.json().job;
    expect(queued.payload.layer_decomposition).toEqual(advanced);
    expect((await submit(advanced)).json().job.id).toBe(queued.id);
    expect((await submit(different)).statusCode).toBe(409);
    expect(
      (await app.inject(`${url}?recoverJobs=true`)).json().canvas.content
        .nodes[1].data,
    ).toMatchObject({
      jobId: queued.id,
      imageAction: { decomposeOptions: advanced.options },
    });

    const lowprice = {
      ...advanced,
      binding: { ...advanced.binding, modelId: `${nb3}-lowprice` },
      requestId: crypto.randomUUID(),
    };
    expect((await bindAdvanced(lowprice.binding)).statusCode).toBe(200);
    expect((await savePending(lowprice)).statusCode).toBe(200);
    const seedRejected = await submit(lowprice);
    expect(seedRejected.statusCode, seedRejected.body).toBe(400);
    expect(seedRejected.json().error.message).toContain("不支持随机种子");

    for (const protocol of protocols) {
      const binding = {
        connectionId: `relay/${protocol}`,
        modelId: genericAlias,
      };
      expect((await bindAdvanced(binding)).statusCode).toBe(200);
      const visitsBefore = providerPosts();
      const generic = {
        ...request,
        binding,
        options: {
          numLayers: 3,
          layers: ["背景", "红色", "蓝色"],
          resolution: "1k",
          aspectRatio: "1:1",
        },
      };
      for (const [options, diagnostic] of [
        [{ seed: 0 }, "随机种子"],
        [{ resolution: "8k" }, "清晰度"],
        [{ numLayers: 2 }, "3 到 6"],
        [{ numLayers: 7 }, "3 到 6"],
      ] as const) {
        const invalid = { ...generic, options, requestId: crypto.randomUUID() };
        expect((await savePending(invalid)).statusCode).toBe(200);
        const rejected = await submit(invalid);
        expect(rejected.statusCode, rejected.body).toBe(400);
        expect(rejected.json().error.message).toContain(diagnostic);
      }
      const genericRequest = { ...generic, requestId: crypto.randomUUID() };
      expect((await savePending(genericRequest)).statusCode).toBe(200);
      const submitted = await submit(genericRequest);
      expect(submitted.statusCode, submitted.body).toBe(201);
      const job = submitted.json().job;
      expect((await submit(genericRequest)).json().job.id).toBe(job.id);
      expect(providerPosts()).toBe(visitsBefore);
      await jobService.markRunning(job.id);
      const output = layerDecompositionJobResultSchema.parse(
        await run(job.id, job.payload, {
          jobService,
          env,
          queueClient: createFileQueue(root),
          getAdminClient: () => admin,
          queue: "image_generation_jobs",
          msgId: 2,
          renewVt: async () => {},
          signal: new AbortController().signal,
        }),
      );
      expect(providerPosts()).toBe(visitsBefore + 1);
      expect(output).toMatchObject({ canvasWidth: 4, canvasHeight: 4 });
      expect(output.layers).toMatchObject([
        {
          name: "背景层",
          description: "背景",
          x: 0,
          y: 0,
          width: 4,
          height: 4,
        },
        {
          name: "图层 1",
          description: "红色",
          x: 1,
          y: 2,
          width: 1,
          height: 1,
        },
        {
          name: "图层 2",
          description: "蓝色",
          x: 2,
          y: 1,
          width: 1,
          height: 1,
        },
      ]);
      const assets = layerFrameAssets(admin, env, {
        workspaceId: job.workspace_id,
        userId: job.created_by,
      });
      const merged = await assets.read(output.composite_asset_id);
      const { data: pixels } = await sharp(merged)
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      expect([...pixels.subarray(36, 40)]).toEqual([255, 0, 0, 255]);
      expect([...pixels.subarray(24, 28)]).toEqual([0, 0, 255, 255]);
    }
  } finally {
    vi.unstubAllGlobals();
    await app.close();
    clearProviders();
    closeSqlite(root);
    await rm(root, { recursive: true, force: true });
  }
});

it("restores a soft-deleted layer asset when the same PNG is written again", async () => {
  const root = await mkdtemp(join(tmpdir(), "zora-layer-assets-"));
  try {
    const env = loadServerEnv({ dataRoot: root }, {});
    const client = createLocalClient(env);
    await client.operation("bootstrap_local_viewer");

    const assets = layerFrameAssets(client, env, {
      workspaceId: LOCAL_WORKSPACE_ID,
      userId: LOCAL_USER_ID,
    });
    const png = await sharp(Buffer.from([255, 0, 0, 255]), {
      raw: { width: 1, height: 1, channels: 4 },
    })
      .png()
      .toBuffer();

    const id = await assets.write(png);
    const timestamp = new Date().toISOString();
    const { error } = await client
      .from("asset_objects")
      .update({
        deleted_at: timestamp,
        delete_scheduled_at: timestamp,
        orphaned_at: timestamp,
      })
      .eq("id", id);
    expect(error).toBeNull();
    await expect(assets.read(id)).rejects.toMatchObject({ statusCode: 403 });

    await expect(assets.write(png)).resolves.toBe(id);
    const restored = await client
      .from("asset_objects")
      .select("deleted_at, delete_scheduled_at, orphaned_at")
      .eq("id", id)
      .single();
    expect(restored.error).toBeNull();
    expect(restored.data).toEqual({
      deleted_at: null,
      delete_scheduled_at: null,
      orphaned_at: null,
    });
    await expect(assets.read(id)).resolves.toEqual(png);
  } finally {
    closeSqlite(root);
    await rm(root, { recursive: true, force: true });
  }
});
