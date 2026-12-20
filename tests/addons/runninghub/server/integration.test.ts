import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_EXPAND_PROMPT,
  type Definition,
  type Preview,
} from "@zora/addon-runninghub/workflow";
import sharp from "sharp";
import { expect, it, vi } from "vitest";
import { executeWorkflow } from "../../../../addons/runninghub/server/executor.js";
import { ensureRunningHubSchema } from "../../../../addons/runninghub/server/schema.js";
import { settleRunningHubJob } from "../../../../addons/runninghub/web/canvas.js";
import { providerAddons } from "../../../../apps/server/src/addons/registry.js";
import { buildApp } from "../../../../apps/server/src/app.js";
import { LOCAL_USER_ID } from "../../../../apps/server/src/config/constants.js";
import { loadServerEnv } from "../../../../apps/server/src/config/env.js";
import { createRuntimeProviderConfigStore } from "../../../../apps/server/src/config/runtime-provider-config.js";
import {
  backupData,
  restoreData,
} from "../../../../apps/server/src/database/maintenance/migration.js";
import {
  closeSqlite,
  getSqlite,
} from "../../../../apps/server/src/database/sqlite-connection.js";
import { emptyWorkflowContent } from "../../../../apps/server/src/features/canvas/workflow-canvas-service.js";
import { readMp4Metadata } from "../../../../apps/server/src/features/jobs/executors/async-video.js";
import { createJobService } from "../../../../apps/server/src/features/jobs/job-service.js";
import { createLocalClient } from "../../../../apps/server/src/local-client.js";
import { createFileQueue } from "../../../../apps/server/src/queue/file-queue.js";
import {
  readLocalAsset,
  writeLocalAsset,
} from "../../../../apps/server/src/storage/local-assets.js";
import { computeLayerCompositionSignature } from "../../../../packages/shared/src/layer-frame.js";
import {
  exampleApp,
  h3imageRatioField,
  h3imageRatios,
} from "../acceptance/example-app.js";

const testWithInstalledAddon = it.skipIf(
  !providerAddons.some((addon) => addon.manifest.id === "runninghub"),
);

testWithInstalledAddon.each(["workflow", "app"] as const)(
  "%s: imports, resolves two slots, resumes partial outputs and fences ambiguous submissions",
  async (sourceType) => {
    const isApp = sourceType === "app";
    const root = await mkdtemp(join(tmpdir(), "zora-rh-fixture-"));
    const store = createRuntimeProviderConfigStore(root);
    await store.initialize([]);
    await store.update([
      {
        connectionId: "runninghub",
        baseUrl: "https://www.runninghub.cn",
        apiKey: "fixture-key",
        enabled: true,
      },
    ]);
    const env = loadServerEnv(
      {
        dataRoot: root,
        localStorageRoot: join(root, "media"),
        providerConnections: store.getActiveConnections(),
      },
      {},
    );
    const app = buildApp({ env, providerSettingsStore: store });
    const client = createLocalClient(env);
    const service = createJobService({
      createUserClient: () => client,
      getAdminClient: () => client,
    });
    const ctx = {
      env,
      getAdminClient: () => client,
      jobService: service,
      queueClient: createFileQueue(root),
      assetStorage: {
        read: (bucket: string, path: string) =>
          readLocalAsset(env.localStorageRoot, bucket, path),
        write: (
          bucket: string,
          path: string,
          bytes: Buffer,
          upsert?: boolean,
        ) => writeLocalAsset(env.localStorageRoot, bucket, path, bytes, upsert),
      },
      readMp4Metadata,
      queue: "workflow_run_jobs",
      msgId: 1,
      renewVt: async () => {},
    };
    const graph = {
      "10": { class_type: "LoadImage", inputs: { image: "a.png" } },
      "20": {
        class_type: "LoadImageMask",
        inputs: { image: "b.png", channel: "alpha" },
      },
      "30": { class_type: "CLIPTextEncode", inputs: { text: "sky" } },
    };
    const png = await sharp({
      create: { width: 4, height: 4, channels: 3, background: "white" },
    })
      .png()
      .toBuffer();
    const source = "1980237776367083521";
    const demo = {
      ...exampleApp,
      nodeInfoList: exampleApp.nodeInfoList.map((field) =>
        field.fieldName === "aspect_ratio" ? h3imageRatioField : field,
      ),
    };
    let lost = false;
    let singleImageSource = false;
    const upscaleFormat = isApp ? "webp" : "jpeg";
    let repaintNote: string | undefined;
    const repaintUploads: Buffer[] = [];
    let breakDownload = true;
    let uploads = 0;
    let submits = 0;
    let firstDownloads = 0;
    let phase = "QUEUED";
    let cancels = 0;
    let rejectCancel = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const path = new URL(url).pathname;
        if (path === "/a.png" || path === "/b.png" || path === "/upscaled") {
          expect(new Headers(init?.headers).has("authorization")).toBe(false);
          expect(init?.redirect).toBe("error");
          if (path === "/b.png" && breakDownload)
            return new Response("", { status: 503 });
          if (path === "/a.png") firstDownloads++;
          const bytes =
            path === "/upscaled"
              ? await sharp(png).toFormat(upscaleFormat).toBuffer()
              : png;
          return new Response(new Uint8Array(bytes));
        }
        expect(new Headers(init?.headers).get("authorization")).toBe(
          "Bearer fixture-key",
        );
        if (path.endsWith("apiCallDemo")) {
          expect(init?.method).toBe("GET");
          expect(init?.body).toBeUndefined();
          expect(new URL(url).searchParams.get("webappId")).toBe(source);
          return Response.json({
            code: 0,
            data: singleImageSource
              ? {
                  ...demo,
                  nodeInfoList: demo.nodeInfoList.filter(
                    (field) => String(field.nodeId) === "39",
                  ),
                }
              : demo,
          });
        }
        if (path.endsWith("getJsonApiFormat"))
          return Response.json({
            code: 0,
            data: {
              prompt: JSON.stringify(
                singleImageSource ? { "10": graph["10"] } : graph,
              ),
            },
          });
        if (path.endsWith("/binary")) {
          uploads++;
          if (repaintNote) {
            const file = (init?.body as FormData).get("file");
            assert(file instanceof Blob);
            expect(file.type).toBe("image/png");
            repaintUploads.push(Buffer.from(await file.arrayBuffer()));
          }
          return Response.json({
            code: 0,
            data: {
              fileName: "uploaded.png",
              download_url: "https://www.runninghub.cn/temp",
            },
          });
        }
        if (path.endsWith("/create") || path.endsWith("/ai-app/run")) {
          submits++;
          const body = JSON.parse(String(init?.body));
          expect(path).toBe(
            isApp ? "/task/openapi/ai-app/run" : "/task/openapi/create",
          );
          expect(body[isApp ? "webappId" : "workflowId"]).toBe(source);
          expect(
            body.nodeInfoList.map(
              (f: { nodeId: string; fieldValue: unknown }) => [
                f.nodeId,
                f.fieldValue,
              ],
            ),
          ).toEqual(
            singleImageSource
              ? [[isApp ? "39" : "10", "uploaded.png"]]
              : isApp
                ? [
                    ["39", "uploaded.png"],
                    ["40", "uploaded.png"],
                    ["52", repaintNote ?? "A blue sky"],
                    ["37", "pro"],
                    [h3imageRatioField.nodeId, h3imageRatios[6]],
                    ["53", "4"],
                    ["53", "false"],
                  ]
                : [
                    ["10", "uploaded.png"],
                    ["20", "uploaded.png"],
                    ["30", repaintNote ?? "sky"],
                    ...(repaintNote ? [["20", "red"]] : []),
                  ],
          );
          if (lost) throw new TypeError("connection lost");
          return Response.json({ code: 0, data: { taskId: source } });
        }
        if (path.endsWith("/cancel")) {
          cancels++;
          expect(JSON.parse(String(init?.body)).taskId).toBe(source);
          return Response.json({
            code: rejectCancel ? 817 : 0,
            data: null,
            msg: "fixture upstream raw error",
          });
        }
        if (path.endsWith("/query"))
          return Response.json({
            status: phase,
            ...(phase === "" ? { errorCode: "1004" } : {}),
            results: singleImageSource
              ? [
                  {
                    url: "https://www.runninghub.cn/upscaled",
                    outputType: upscaleFormat,
                  },
                ]
              : [
                  "https://www.runninghub.cn/a.png",
                  "https://rh-comfyui01.tos-cn-beijing.volces.com/b.png?signature=fixture",
                ].map((url) => ({ url, outputType: "png" })),
          });
        throw new Error(path);
      }),
    );
    try {
      const post = (path: string, payload: Record<string, unknown>) =>
        app.inject({ method: "POST", url: `/api/runninghub/${path}`, payload });
      const project = (
        await app.inject({
          method: "POST",
          url: "/api/projects",
          payload: { name: "Fixture" },
        })
      ).json().project;
      const preview = (
        await post("preview", isApp ? { source, sourceType } : { source })
      ).json<Preview>();
      if (isApp) {
        expect(preview).toMatchObject({
          webappId: source,
          sourceType: "app",
          unsupportedFields: [],
        });
        expect(JSON.stringify(preview)).not.toMatch(
          /fixture-key|vendor-example.png|apiCallDemo|statisticsInfo/,
        );
        const badFields = preview.fields.map((field) =>
          field.fieldName === "model"
            ? {
                ...field,
                defaultValue: "invented",
                options: [{ value: "invented", label: "invented" }],
              }
            : field,
        );
        expect(
          (
            await post("definitions", {
              ...preview,
              fields: badFields,
              name: "无效",
              revision: 0,
            })
          ).statusCode,
        ).toBe(400);
      }
      const def = (
        await post("definitions", {
          ...preview,
          fields: preview.fields.filter(
            (field) => field.fieldName !== "channel",
          ),
          name: "人物换背景",
          revision: 0,
        })
      ).json<Definition>();
      expect(def.revision).toBe(1);
      expect(
        (
          await post("definitions", {
            ...preview,
            name: "并发编辑",
            revision: 0,
          })
        ).statusCode,
      ).toBe(409);
      await post("definitions", {
        ...preview,
        fields: def.fields,
        name: "更新",
        revision: 1,
      });
      expect(
        (await app.inject(`/api/runninghub/definitions/${def.id}/1`)).json()
          .name,
      ).toBe("人物换背景");
      const second = (
        await post("preview", {
          source: isApp ? source : "1980237776367083522",
        })
      ).json<Preview>();
      const companion = (
        await post("definitions", {
          ...second,
          name: "另一个工作流",
          revision: 0,
        })
      ).json<Definition>();
      expect(companion.id).not.toBe(def.id);
      expect(companion.sourceType).toBeUndefined();
      expect(
        (await app.inject("/api/runninghub/definitions")).json().definitions,
      ).toHaveLength(2);
      const asset = randomUUID();
      await client
        .from("asset_objects")
        .insert({
          id: asset,
          workspace_id: project.workspace.id,
          bucket: "project-assets",
          object_path: "fixture/a.png",
          mime_type: "image/png",
          byte_size: png.length,
          created_by: LOCAL_USER_ID,
        })
        .select()
        .single();
      await writeLocalAsset(
        env.localStorageRoot,
        "project-assets",
        "fixture/a.png",
        png,
      );
      const [a, b] = def.fields;
      const text = def.fields.find(
        (field) => field.nodeId === (isApp ? "52" : "30"),
      );
      assert(a && b && text);
      const values = { [a.slotId]: asset, [b.slotId]: asset };
      if (isApp) {
        const ratio = def.fields.find(
          (field) => field.fieldName === "aspect_ratio",
        );
        assert(ratio);
        expect(ratio.defaultValue).toBe(h3imageRatios[5]);
        expect(ratio.options?.map(({ value }) => value)).toEqual(h3imageRatios);
        values[ratio.slotId] = h3imageRatios[6];
      }
      const runKey = randomUUID();
      const node = {
        id: "run",
        type: "runninghub-workflow",
        position: { x: 0, y: 0 },
        data: {
          label: "换背景",
          definitionId: def.id,
          revision: 1,
          workflowFields: def.fields,
          runKey,
          status: "queued",
        },
      };
      const edges = [a, b].map((f) => ({
        id: f.slotId,
        source: "input",
        target: "run",
        sourceHandle: "image",
        targetHandle: f.slotId,
      }));
      const url = `/api/workflow-canvases/${project.primaryCanvas.id}`;
      const saveResponse = await app.inject({
        method: "PUT",
        url,
        payload: {
          content: {
            ...emptyWorkflowContent,
            nodes: [
              {
                id: "input",
                type: "image-input",
                position: { x: 0, y: 0 },
                data: { label: "图", assetId: asset },
              },
              node,
            ],
            edges,
          },
        },
      });
      expect(saveResponse.statusCode, saveResponse.body).toBe(200);
      expect((await app.inject(url)).json().canvas.content.edges).toEqual(
        edges,
      );
      const body = {
        definitionId: def.id,
        revision: 1,
        node_id: "run",
        project_id: project.id,
        canvas_id: project.primaryCanvas.id,
        inputs: values,
        idempotency_key: runKey,
      };
      expect(
        (
          await post("run", {
            ...body,
            inputs: { ...values, [a.slotId]: randomUUID() },
          })
        ).statusCode,
      ).toBe(409);
      const otherWorkspace = randomUUID();
      if (isApp) {
        const listField = def.fields.find(
          (field) => field.fieldName === "model",
        );
        assert(listField);
        expect(
          (
            await post("run", {
              ...body,
              inputs: { ...values, [listField.slotId]: "not-an-option" },
            })
          ).statusCode,
        ).toBe(400);
        const otherUser = randomUUID();
        const unavailable = randomUUID();
        expect(
          (await client.from("profiles").insert({ id: otherUser })).error,
        ).toBeNull();
        expect(
          (
            await client.from("workspaces").insert({
              id: otherWorkspace,
              name: "Other workspace",
              owner_user_id: otherUser,
            })
          ).error,
        ).toBeNull();
        expect(
          (
            await client.from("asset_objects").insert({
              id: unavailable,
              workspace_id: otherWorkspace,
              bucket: "project-assets",
              object_path: "fixture/private.png",
              mime_type: "image/png",
            })
          ).error,
        ).toBeNull();
        const badContent = (await app.inject(url)).json().canvas.content;
        badContent.nodes[0].data.assetId = unavailable;
        expect(
          (
            await app.inject({
              method: "PUT",
              url,
              payload: { content: badContent },
            })
          ).statusCode,
        ).toBe(200);
        const forbidden = await post("run", {
          ...body,
          inputs: { [a.slotId]: unavailable, [b.slotId]: unavailable },
        });
        expect(forbidden.statusCode).toBe(400);
        expect(forbidden.json().message).toBe("输入素材不可用。");
        badContent.nodes[0].data.assetId = asset;
        expect(
          (
            await app.inject({
              method: "PUT",
              url,
              payload: { content: badContent },
            })
          ).statusCode,
        ).toBe(200);
      }
      const created = await post("run", body);
      expect(created.statusCode, created.body).toBe(200);
      const job = created.json().job;
      expect((await post("run", body)).json().job.id).toBe(job.id);
      expect(
        (
          await post("run", {
            ...body,
            inputs: { ...values, [text.slotId]: "changed" },
          })
        ).statusCode,
      ).toBe(409);
      await service.markRunning(job.id);
      await expect(executeWorkflow(job.id, {}, ctx)).rejects.toMatchObject({
        code: "workflow_pending",
      });
      expect(uploads).toBe(1);
      phase = "SUCCESS";
      await expect(executeWorkflow(job.id, {}, ctx)).rejects.toThrow("503");
      expect((await service.getJobAdmin(job.id)).result?.outputs).toHaveLength(
        1,
      );
      closeSqlite(root);
      breakDownload = false;
      const result = await executeWorkflow(job.id, {}, ctx);
      expect(result.outputs).toHaveLength(2);
      expect(submits).toBe(1);
      expect(firstDownloads).toBe(1);
      expect(JSON.stringify(result)).not.toContain("https:");
      await service.markSucceeded(job.id, result);
      const updateNodeData = vi.fn();
      await settleRunningHubJob(
        {
          nodesRef: {
            current: [{ ...node, data: { ...node.data, jobId: job.id } }],
          },
          updateNodeData,
        },
        node.id,
        await service.getJobAdmin(job.id),
        true,
      );
      expect(updateNodeData).toHaveBeenCalledWith(
        node.id,
        expect.objectContaining({
          status: "succeeded",
          currentOutputId: expect.any(String),
          outputs: expect.arrayContaining([
            expect.objectContaining({ mimeType: "image/png" }),
          ]),
        }),
      );
      lost = true;
      const next = (
        await post("run", { ...body, idempotency_key: randomUUID() })
      ).json().job;
      await service.markRunning(next.id);
      await expect(executeWorkflow(next.id, {}, ctx)).rejects.toMatchObject({
        code: "provider_recovery_unavailable",
      });
      await expect(executeWorkflow(next.id, {}, ctx)).rejects.toMatchObject({
        code: "workflow_pending",
      });
      expect(submits).toBe(2);
      client.database.sqlite
        .prepare(
          "UPDATE background_jobs SET data=json_set(data,'$.generation_started_at','2000-01-01T00:00:00Z') WHERE id=?",
        )
        .run(next.id);
      await expect(executeWorkflow(next.id, {}, ctx)).rejects.toMatchObject({
        code: "provider_recovery_unavailable",
        message: expect.stringContaining("提交结果待核对"),
      });
      expect(submits).toBe(2);
      const reopened = (await app.inject(`${url}?recoverJobs=true`)).json()
        .canvas;
      expect(
        reopened.content.nodes.find((n: { id: string }) => n.id === "run").data
          .jobId,
      ).toBe(job.id);
      const cancelLocal = (
        await post("run", { ...body, idempotency_key: randomUUID() })
      ).json().job;
      const cancel = (id: string) =>
        app.inject({ method: "POST", url: `/api/jobs/${id}/cancel` });
      expect((await cancel(cancelLocal.id)).json().job.status).toBe("canceled");
      await executeWorkflow(cancelLocal.id, {}, ctx);
      expect(submits).toBe(2);
      const cancelRemote = (
        await post("run", { ...body, idempotency_key: randomUUID() })
      ).json().job;
      lost = false;
      phase = "RUNNING";
      await service.markRunning(cancelRemote.id);
      await expect(
        executeWorkflow(cancelRemote.id, {}, ctx),
      ).rejects.toMatchObject({ code: "workflow_pending" });
      expect((await cancel(cancelRemote.id)).json().job.status).toBe("running");
      await expect(
        executeWorkflow(cancelRemote.id, {}, ctx),
      ).rejects.toMatchObject({ code: "workflow_pending" });
      phase = isApp ? "" : "CANCELLED";
      await executeWorkflow(cancelRemote.id, {}, ctx);
      expect((await service.getJobAdmin(cancelRemote.id)).status).toBe(
        "canceled",
      );
      expect(cancels).toBe(1);
      if (isApp) {
        phase = "RUNNING";
        rejectCancel = true;
        const retry = (
          await post("run", { ...body, idempotency_key: randomUUID() })
        ).json().job;
        await service.markRunning(retry.id);
        await expect(executeWorkflow(retry.id, {}, ctx)).rejects.toMatchObject({
          code: "workflow_pending",
        });
        await cancel(retry.id);
        await expect(executeWorkflow(retry.id, {}, ctx)).rejects.toMatchObject({
          code: "workflow_pending",
          message: expect.stringContaining("未接受取消"),
        });
        expect((await service.getJobAdmin(retry.id)).error_message).toContain(
          "未接受取消",
        );
        phase = "";
        await expect(executeWorkflow(retry.id, {}, ctx)).rejects.toThrow(
          "无法识别的任务状态",
        );
        expect((await service.getJobAdmin(retry.id)).status).toBe("running");
        phase = "FAILED";
        await expect(executeWorkflow(retry.id, {}, ctx)).rejects.toMatchObject({
          code: "provider_generation_failed",
        });
        expect(cancels).toBe(2);
      }
      const beforeImageActionSubmits = submits;
      const maskAsset = randomUUID();
      const maskPath = "fixture/mask.png";
      expect(
        (
          await client.from("asset_objects").insert({
            id: maskAsset,
            workspace_id: project.workspace.id,
            bucket: "project-assets",
            object_path: maskPath,
            mime_type: "image/png",
          })
        ).error,
      ).toBeNull();
      const eraseMask = isApp
        ? png
        : await sharp(png).ensureAlpha(0.5).png().toBuffer();
      const blackMask = await sharp({
        create: { width: 4, height: 4, channels: 3, background: "black" },
      })
        .png()
        .toBuffer();
      const writeMask = (bytes: Buffer) =>
        writeLocalAsset(
          env.localStorageRoot,
          "project-assets",
          maskPath,
          bytes,
          true,
        );
      await writeMask(eraseMask);
      const binding = {
        type: "runninghub",
        definitionId: def.id,
        revision: 2,
        map: {
          image: a.slotId,
          mask: b.slotId,
          maskFormat: isApp ? "white-brush" : "transparent-brush",
          params: Object.fromEntries(
            Object.entries(values).filter(
              ([id]) => id !== a.slotId && id !== b.slotId,
            ),
          ),
        },
      };
      const pendingAction = {
        kind: "erase",
        sourceNodeId: "input",
        imageAssetId: asset,
        maskAssetId: maskAsset,
        runKey: randomUUID(),
      };
      const content = (await app.inject(url)).json().canvas.content;
      const resultNode = {
        id: "erase-result",
        type: "image-input",
        position: { x: 300, y: 0 },
        data: {
          label: "擦除结果",
          status: "queued",
          imageAction: pendingAction,
        },
      };
      content.nodes.push(resultNode);
      content.actions = {
        erase: binding,
        cutout: { type: "uninstalled", opaque: { value: 12 } },
      };
      const saveCanvas = (value: unknown) =>
        app.inject({ method: "PUT", url, payload: { content: value } });
      expect((await saveCanvas(content)).statusCode).toBe(200);
      const savedAction = (await app.inject(url)).json().canvas.content;
      expect(savedAction.actions).toEqual(content.actions);
      const saveSources = (imageActions: unknown) =>
        app.inject({
          method: "PUT",
          url: "/api/workspace/settings",
          payload: { imageActions },
        });
      // The saved legacy canvas source has no effect on submissions.
      expect(
        (
          await saveSources({
            ...content.actions,
            erase: { ...binding, definitionId: companion.id },
          })
        ).statusCode,
      ).toBe(200);
      expect(savedAction.nodes.at(-1).data.imageAction).toEqual(pendingAction);
      const actionBody = {
        ...body,
        revision: binding.revision,
        node_id: resultNode.id,
        image_action: "erase",
        inputs: { ...values, [b.slotId]: maskAsset },
        idempotency_key: pendingAction.runKey,
      };
      expect(
        (await post("run", { ...actionBody, inputs: values })).statusCode,
      ).toBe(409);
      expect((await post("run", actionBody)).statusCode).toBe(409);
      expect((await saveSources(content.actions)).statusCode).toBe(200);
      const db = client.database.sqlite;
      const jobCount = () =>
        db.prepare("SELECT count(*) AS count FROM background_jobs").get();
      const countBefore = jobCount();
      for (const input of [body, actionBody]) {
        const fresh = { ...input, idempotency_key: randomUUID() };
        expect(
          (await post("run", { ...fresh, project_id: randomUUID() }))
            .statusCode,
        ).toBe(404);
        db.prepare(
          "UPDATE canvases SET data=json_set(data,'$.deleted_at',?) WHERE id=?",
        ).run(new Date().toISOString(), body.canvas_id);
        expect((await post("run", fresh)).statusCode).toBe(404);
        db.prepare(
          "UPDATE canvases SET data=json_remove(data,'$.deleted_at') WHERE id=?",
        ).run(body.canvas_id);
        db.prepare(
          "UPDATE projects SET data=json_set(data,'$.deleted_at',?) WHERE id=?",
        ).run(new Date().toISOString(), project.id);
        expect((await post("run", fresh)).statusCode).toBe(404);
        db.prepare(
          "UPDATE projects SET data=json_remove(data,'$.deleted_at') WHERE id=?",
        ).run(project.id);
      }
      if (isApp) {
        const changeWorkspace = db.prepare(
          "UPDATE projects SET data=json_set(data,'$.workspace_id',?) WHERE id=?",
        );
        changeWorkspace.run(otherWorkspace, project.id);
        for (const input of [body, actionBody]) {
          expect(
            (await post("run", { ...input, idempotency_key: randomUUID() }))
              .statusCode,
          ).toBe(404);
        }
        changeWorkspace.run(project.workspace.id, project.id);
      }
      expect(jobCount()).toEqual(countBefore);
      const createdAction = await post("run", actionBody);
      expect(createdAction.statusCode, createdAction.body).toBe(200);
      const actionJob = createdAction.json().job;
      const actionJobId = actionJob.id;
      expect(actionJob.payload.image_action.maskFormat).toBe(
        binding.map.maskFormat,
      );
      // Rebind while the old request is pending, then recover by its saved run key.
      expect(
        (
          await saveSources({
            ...content.actions,
            erase: { ...binding, definitionId: companion.id },
          })
        ).statusCode,
      ).toBe(200);
      const recovered = (await app.inject(`${url}?recoverJobs=true`)).json()
        .canvas.content;
      expect(recovered.nodes.at(-1).data).toMatchObject({
        jobId: actionJobId,
        imageAction: pendingAction,
      });
      const pendingWithSource = { ...pendingAction, source: binding };
      content.nodes.at(-1).data.imageAction = pendingWithSource;
      expect((await saveCanvas(content)).statusCode).toBe(200);
      const recoveredWithSource = (
        await app.inject(`${url}?recoverJobs=true`)
      ).json().canvas.content;
      expect(recoveredWithSource.nodes.at(-1).data).toMatchObject({
        jobId: actionJobId,
        imageAction: pendingWithSource,
      });
      expect((await post("run", actionBody)).json().job.id).toBe(actionJobId);
      await service.markRunning(actionJobId);
      const beforeInvalid = vi.mocked(fetch).mock.calls.length;
      await writeMask(isApp ? blackMask : png);
      await expect(executeWorkflow(actionJobId, {}, ctx)).rejects.toMatchObject(
        { code: "invalid_input" },
      );
      expect(fetch).toHaveBeenCalledTimes(beforeInvalid);
      await writeMask(eraseMask);
      if (isApp) {
        // Emulate a queued erase job saved before maskFormat was persisted.
        db.prepare(
          "UPDATE background_jobs SET data=json_remove(data,'$.payload.image_action.maskFormat') WHERE id=?",
        ).run(actionJobId);
        await writeMask(blackMask);
      }
      phase = "RUNNING";
      await expect(executeWorkflow(actionJobId, {}, ctx)).rejects.toMatchObject(
        { code: "workflow_pending" },
      );
      phase = "SUCCESS";
      const actionResult = await executeWorkflow(actionJobId, {}, ctx);
      await service.markSucceeded(actionJobId, actionResult);
      expect(actionResult.outputs).toHaveLength(1);
      expect(submits).toBe(beforeImageActionSubmits + 1);
      const repaintMask = await sharp(png)
        .composite([
          {
            input: Buffer.from([0, 0, 0]),
            raw: { width: 1, height: 1, channels: 3 },
            left: 0,
            top: 0,
          },
        ])
        .png()
        .toBuffer();
      await writeLocalAsset(
        env.localStorageRoot,
        "project-assets",
        maskPath,
        repaintMask,
        true,
      );
      const repaintBinding = {
        ...binding,
        map: { ...binding.map, prompt: text.slotId, maskFormat: undefined },
      };
      const repaintAction = {
        ...pendingAction,
        kind: "repaint",
        runKey: randomUUID(),
        note: "换成蓝色",
        source: repaintBinding,
      };
      expect(
        (await saveSources({ ...content.actions, repaint: repaintBinding }))
          .statusCode,
      ).toBe(200);
      content.nodes.push({
        ...resultNode,
        id: "repaint-result",
        data: { ...resultNode.data, imageAction: repaintAction },
      });
      expect((await saveCanvas(content)).statusCode).toBe(200);
      const repaintBody = {
        ...actionBody,
        node_id: "repaint-result",
        image_action: "repaint",
        idempotency_key: repaintAction.runKey,
        inputs: {
          ...actionBody.inputs,
          [text.slotId]: repaintAction.note,
        },
      };
      expect(
        (await post("run", { ...repaintBody, inputs: actionBody.inputs }))
          .statusCode,
      ).toBe(409);
      const repaint = await post("run", repaintBody);
      expect(repaint.statusCode, repaint.body).toBe(200);
      const repaintJob = repaint.json().job;
      expect(repaintJob.payload.image_action).toMatchObject({
        kind: "repaint",
        maskAssetId: maskAsset,
      });
      await service.markRunning(repaintJob.id);
      const beforeInvalidRepaint = vi.mocked(fetch).mock.calls.length;
      await writeMask(blackMask);
      await expect(
        executeWorkflow(repaintJob.id, {}, ctx),
      ).rejects.toMatchObject({ code: "invalid_input" });
      expect(fetch).toHaveBeenCalledTimes(beforeInvalidRepaint);
      await writeMask(repaintMask);
      repaintNote = repaintAction.note;
      phase = "RUNNING";
      await expect(
        executeWorkflow(repaintJob.id, {}, ctx),
      ).rejects.toMatchObject({ code: "workflow_pending" });
      phase = "SUCCESS";
      const repaintResult = await executeWorkflow(repaintJob.id, {}, ctx);
      await service.markSucceeded(repaintJob.id, repaintResult);
      expect(repaintResult.outputs).toHaveLength(1);
      expect(repaintUploads).toEqual([png, repaintMask]);
      repaintUploads.length = 0;
      const expandBinding = { ...repaintBinding, variant: sourceType };
      expect((await saveSources({ expand: expandBinding })).statusCode).toBe(
        200,
      );
      const expand = { left: 1, top: 2, right: 3, bottom: 1 };
      const expandAction = {
        kind: "expand",
        imageAssetId: asset,
        sourceNodeId: "expand-preview",
        expand,
        runKey: randomUUID(),
        source: expandBinding,
      };
      const expandNode = {
        ...resultNode,
        id: "expand-result",
        data: { ...resultNode.data, imageAction: expandAction },
      };
      content.nodes.push(
        {
          id: "expand-preview",
          type: "image-preview",
          position: { x: 150, y: 0 },
          data: { label: "扩图原图预览" },
        },
        expandNode,
      );
      content.edges.push({
        id: "expand-preview-edge",
        source: "input",
        target: "expand-preview",
      });
      expect((await saveCanvas(content)).statusCode).toBe(200);
      const expandBody = {
        ...repaintBody,
        node_id: expandNode.id,
        image_action: "expand",
        expand,
        idempotency_key: expandAction.runKey,
        inputs: {
          ...expandBinding.map.params,
          [a.slotId]: asset,
          [text.slotId]: DEFAULT_EXPAND_PROMPT,
        },
      };
      const expandSource = await sharp({
        create: { width: 16, height: 16, channels: 3, background: "white" },
      })
        .png()
        .toBuffer();
      const writeOriginal = (bytes: Buffer) =>
        writeLocalAsset(
          env.localStorageRoot,
          "project-assets",
          "fixture/a.png",
          bytes,
          true,
        );
      await writeOriginal(expandSource);
      const sizeTooBig = { ...expand, right: 4096 };
      expandNode.data.imageAction.expand = sizeTooBig;
      expect((await saveCanvas(content)).statusCode).toBe(200);
      const oversized = await post("run", {
        ...expandBody,
        expand: sizeTooBig,
      });
      expect(oversized.statusCode, oversized.body).toBe(400);
      expect(oversized.json().message).toContain("10:1");
      expandNode.data.imageAction.expand = expand;
      expect((await saveCanvas(content)).statusCode).toBe(200);
      const corrupt = Buffer.from("not a decodable image");
      const invalidImage = {
        code: "invalid_input",
        message: "扩图原图无法读取或解码。",
      };
      await writeOriginal(corrupt);
      const invalidExpand = await post("run", expandBody);
      expect(invalidExpand.statusCode, invalidExpand.body).toBe(400);
      expect(invalidExpand.json()).toEqual(invalidImage);
      await writeOriginal(expandSource);
      const expanded = await post("run", expandBody);
      expect(expanded.statusCode, expanded.body).toBe(200);
      const expandJob = expanded.json().job;
      expect(expandJob.payload.image_action).toMatchObject({
        kind: "expand",
        expand,
        imageSlot: a.slotId,
        maskSlot: b.slotId,
      });
      expect((await post("run", expandBody)).json().job.id).toBe(expandJob.id);
      expect(
        (await post("run", { ...expandBody, expand: sizeTooBig })).statusCode,
      ).toBe(409);
      expect(
        (await app.inject(`${url}?recoverJobs=true`))
          .json()
          .canvas.content.nodes.at(-1).data.jobId,
      ).toBe(expandJob.id);
      await service.markRunning(expandJob.id);
      const beforeInvalidExpand = submits;
      await writeOriginal(corrupt);
      await expect(
        executeWorkflow(expandJob.id, {}, ctx),
      ).rejects.toMatchObject(invalidImage);
      expect(submits).toBe(beforeInvalidExpand);
      await writeOriginal(expandSource);
      repaintNote = DEFAULT_EXPAND_PROMPT;
      phase = "RUNNING";
      await expect(
        executeWorkflow(expandJob.id, {}, ctx),
      ).rejects.toMatchObject({ code: "workflow_pending" });
      phase = "SUCCESS";
      await service.markSucceeded(
        expandJob.id,
        await executeWorkflow(expandJob.id, {}, ctx),
      );
      expect(repaintUploads).toHaveLength(2);
      const [expandedBase, mask] = repaintUploads;
      assert(expandedBase && mask);
      expect(await sharp(expandedBase).metadata()).toMatchObject({
        width: 20,
        height: 19,
      });
      const { data: pixels, info } = await sharp(mask)
        .raw()
        .toBuffer({ resolveWithObject: true });
      expect(info).toMatchObject({ width: 20, height: 19, channels: 4 });
      expect([...pixels]).toEqual(
        Array.from({ length: 20 * 19 }, (_, i) => {
          const inside =
            i % 20 >= 1 &&
            i % 20 < 17 &&
            Math.floor(i / 20) >= 2 &&
            Math.floor(i / 20) < 18;
          const color = inside ? 0 : 255;
          return [color, color, color, 255];
        }).flat(),
      );
      repaintNote = undefined;
      if (isApp) {
        const select = demo.nodeInfoList.find(
          (field) => field.fieldName === "model",
        );
        assert(select);
        select.fieldData = '[{"name":"Pro","index":"pro"}]';
      } else {
        graph["30"].inputs.text = "remote edit";
      }
      const staleSave = await post("definitions", {
        ...preview,
        name: "不应保存",
        revision: 2,
      });
      expect(staleSave.statusCode).toBe(409);
      expect(staleSave.json().message).toContain(
        isApp ? "远端AI 应用已更新" : "远端工作流已更新",
      );
      const outdated = (
        await post("run", { ...body, idempotency_key: randomUUID() })
      ).json().job;
      await service.markRunning(outdated.id);
      await expect(executeWorkflow(outdated.id, {}, ctx)).rejects.toMatchObject(
        {
          code: "invalid_input",
        },
      );
      expect(submits).toBe(isApp ? 7 : 6);
      expect(
        (await post("archive", { id: def.id, revision: 2 })).statusCode,
      ).toBe(200);
      expect(
        (await post("run", { ...body, idempotency_key: randomUUID() }))
          .statusCode,
      ).toBe(409);
      expect((await post("run", body)).json().job.id).toBe(job.id);
      const database = getSqlite(root);
      expect(
        (await post("delete", { id: companion.id, revision: 2 })).statusCode,
      ).toBe(409);
      database
        .prepare("UPDATE rh_definitions SET workspace=? WHERE id=?")
        .run("another-workspace", companion.id);
      expect(
        (await post("delete", { id: companion.id, revision: 1 })).statusCode,
      ).toBe(409);
      database
        .prepare("UPDATE rh_definitions SET workspace=? WHERE id=?")
        .run(project.workspace.id, companion.id);
      expect(
        (await post("delete", { id: companion.id, revision: 1 })).statusCode,
      ).toBe(200);
      expect(
        database
          .prepare("SELECT count(*) AS count FROM rh_revisions WHERE id=?")
          .get(companion.id),
      ).toEqual({ count: 0 });
      expect(
        (await app.inject(`/api/runninghub/definitions/${companion.id}/1`))
          .statusCode,
      ).toBe(404);
      expect(
        (await post("delete", { id: def.id, revision: 1 })).statusCode,
      ).toBe(409);
      expect(
        (await post("delete", { id: def.id, revision: 2 })).statusCode,
      ).toBe(200);
      expect(
        database
          .prepare("SELECT count(*) AS count FROM rh_definitions WHERE id=?")
          .get(def.id),
      ).toEqual({ count: 0 });
      expect(
        database
          .prepare("SELECT count(*) AS count FROM rh_revisions WHERE id=?")
          .get(def.id),
      ).toEqual({ count: 0 });
      expect(
        (await app.inject("/api/runninghub/definitions")).json().definitions,
      ).toEqual([]);
      expect(
        (await app.inject(`/api/runninghub/definitions/${def.id}/1`))
          .statusCode,
      ).toBe(404);
      expect(
        (await post("run", { ...body, idempotency_key: randomUUID() }))
          .statusCode,
      ).toBe(409);
      singleImageSource = true;
      const currentPreview = (
        await post("preview", {
          source,
          ...(isApp ? { sourceType } : {}),
        })
      ).json<Preview>();
      const restored = (
        await post("definitions", {
          ...currentPreview,
          name: "重新导入",
          revision: 0,
        })
      ).json<Definition>();
      expect(restored).toMatchObject({ revision: 1, archived: false });
      expect(restored.id).not.toBe(def.id);
      const imageField = restored.fields.find(
        (field) => field.kind === "image",
      );
      assert(imageField);
      const upscaleBinding = {
        type: "runninghub",
        variant: sourceType,
        definitionId: restored.id,
        revision: restored.revision,
        map: { image: imageField.slotId },
      };
      expect((await saveSources({ upscale: upscaleBinding })).statusCode).toBe(
        200,
      );
      const layer = {
        id: "layer",
        name: "Layer",
        assetId: asset,
        x: 0,
        y: 0,
        width: 16,
        height: 16,
        naturalWidth: 16,
        naturalHeight: 16,
        zIndex: 0,
        visible: true,
      };
      const frameData = {
        label: "Frame",
        assetId: asset,
        canvasWidth: 16,
        canvasHeight: 16,
        layers: [layer],
        compositeSignature: "stale",
      };
      const upscaleAction = {
        kind: "upscale",
        sourceNodeId: "frame",
        imageAssetId: asset,
        runKey: randomUUID(),
        source: upscaleBinding,
      };
      const upscaleNode = {
        ...resultNode,
        id: "upscale-result",
        data: { ...resultNode.data, imageAction: upscaleAction },
      };
      const upscaleContent = {
        ...emptyWorkflowContent,
        nodes: [
          {
            id: "frame",
            type: "layer-frame",
            position: { x: 0, y: 0 },
            data: frameData,
          },
          {
            id: "upscale-preview",
            type: "image-preview",
            position: { x: 200, y: 0 },
            data: { label: "Preview" },
          },
          upscaleNode,
        ],
        edges: [
          {
            id: "frame-preview",
            source: "frame",
            target: "upscale-preview",
            sourceHandle: "image",
            targetHandle: "image",
          },
        ],
      };
      const saveUpscale = async () => {
        const saved = await saveCanvas(upscaleContent);
        expect(saved.statusCode, saved.body).toBe(200);
      };
      const submitUpscale = () =>
        post("run", {
          ...body,
          definitionId: restored.id,
          revision: restored.revision,
          node_id: upscaleNode.id,
          image_action: "upscale",
          idempotency_key: upscaleAction.runKey,
          inputs: { [imageField.slotId]: asset },
        });
      await saveUpscale();
      expect((await submitUpscale()).statusCode).toBe(409);
      frameData.compositeSignature =
        computeLayerCompositionSignature(frameData);
      layer.visible = false;
      await saveUpscale();
      expect((await submitUpscale()).statusCode).toBe(409);
      layer.visible = true;
      phase = "SUCCESS";
      for (const sourceNodeId of ["frame", "upscale-preview"]) {
        upscaleAction.sourceNodeId = sourceNodeId;
        upscaleAction.runKey = randomUUID();
        await saveUpscale();
        const response = await submitUpscale();
        expect(response.statusCode, response.body).toBe(200);
        const upscaleJob = response.json().job;
        expect((await submitUpscale()).json().job.id).toBe(upscaleJob.id);
        const beforeUpload = uploads;
        await service.markRunning(upscaleJob.id);
        const result = await executeWorkflow(upscaleJob.id, {}, ctx);
        expect(uploads).toBe(beforeUpload + 1);
        expect(result.outputs).toEqual([
          expect.objectContaining({
            mime_type: isApp ? "image/webp" : "image/jpeg",
            width: 4,
            height: 4,
          }),
        ]);
        await service.markSucceeded(upscaleJob.id, result);
      }
      expect(
        (await app.inject(`/api/runninghub/definitions/${companion.id}/1`))
          .statusCode,
      ).toBe(404);
    } finally {
      vi.unstubAllGlobals();
      await app.close();
      closeSqlite(root);
      await rm(root, { recursive: true, force: true });
    }
  },
);

it("upgrades an existing v1 SQLite database and restores definition revisions from an offline backup", async () => {
  const temp = await mkdtemp(join(tmpdir(), "zora-rh-migration-"));
  const root = join(temp, "data");
  try {
    ensureRunningHubSchema(getSqlite(root));
    getSqlite(root).exec(
      "DROP TABLE rh_revisions; DROP TABLE rh_definitions; DELETE FROM schema_migrations WHERE version=2; INSERT INTO database_meta VALUES('fixture','kept')",
    );
    closeSqlite(root);
    const db = getSqlite(root);
    ensureRunningHubSchema(db);
    expect(
      db
        .prepare("SELECT value FROM database_meta WHERE key='fixture'")
        .pluck()
        .get(),
    ).toBe("kept");
    db.exec(
      `INSERT INTO rh_definitions VALUES('id','workspace','1980237776367083521',2,1); INSERT INTO rh_revisions VALUES('id',1,'{}'),('id',2,'{}')`,
    );
    closeSqlite(root);
    const backup = await backupData(root, join(temp, "backup"));
    getSqlite(root).exec(
      "DELETE FROM rh_revisions; DELETE FROM rh_definitions",
    );
    await restoreData(root, backup);
    expect(
      getSqlite(root)
        .prepare("SELECT workflow_id,revision,archived FROM rh_definitions")
        .get(),
    ).toEqual({ workflow_id: "1980237776367083521", revision: 2, archived: 1 });
    expect(
      getSqlite(root)
        .prepare("SELECT count(*) FROM rh_revisions")
        .pluck()
        .get(),
    ).toBe(2);
  } finally {
    closeSqlite(root);
    await rm(temp, { recursive: true, force: true });
  }
});
