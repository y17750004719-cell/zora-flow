import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { parseEnv } from "node:util";
import sharp from "sharp";
import { it } from "vitest";
import { connection } from "../../../../addons/runninghub/addon.js";
import { executeWorkflow } from "../../../../addons/runninghub/server/executor.js";
import { settleRunningHubJob } from "../../../../addons/runninghub/web/canvas.js";
import {
  type Definition,
  type Preview,
  isMedia,
} from "../../../../addons/runninghub/workflow.js";
import { buildApp } from "../../../../apps/server/src/app.js";
import { loadServerEnv } from "../../../../apps/server/src/config/env.js";
import { createRuntimeProviderConfigStore } from "../../../../apps/server/src/config/runtime-provider-config.js";
import { closeSqlite } from "../../../../apps/server/src/database/sqlite-connection.js";
import { emptyWorkflowContent } from "../../../../apps/server/src/features/canvas/workflow-canvas-service.js";
import { readMp4Metadata } from "../../../../apps/server/src/features/jobs/executors/async-video.js";
import { createJobService } from "../../../../apps/server/src/features/jobs/job-service.js";
import { createLocalClient } from "../../../../apps/server/src/local-client.js";
import {
  readLocalAsset,
  writeLocalAsset,
} from "../../../../apps/server/src/storage/local-assets.js";

async function smoke() {
  const { RUNNINGHUB_LIVE_CONFIG: config, RUNNINGHUB_LIVE_WEBAPP: webappId } =
    process.env;
  assert(
    config && webappId && /^\d{19}$/.test(webappId),
    "Pass the configured data directory and the application ID",
  );
  const addons = JSON.parse(
    await readFile(join(config, "addons.json"), "utf8"),
  );
  const stored = JSON.parse(
    await readFile(join(config, "provider_connections.json"), "utf8"),
  );
  assert(
    addons.runninghub !== false &&
      stored.some(
        (item: { connectionId: string; enabled: boolean }) =>
          item.connectionId === "runninghub" && item.enabled,
      ),
    "RunningHub is disabled",
  );
  const key = parseEnv(
    await readFile(join(config, ".env"), "utf8"),
  ).LOOMIC_PROVIDER_RUNNINGHUB_RUNNINGHUB_API_KEY;
  assert(key, "RunningHub credential is missing");
  const root = await mkdtemp(join(tmpdir(), "zora-rh-live-"));
  console.log({ isolatedDataRoot: root, webappId });
  const configStore = createRuntimeProviderConfigStore(root);
  await configStore.initialize([]);
  const configured = [
    {
      ...connection,
      capabilities: [...connection.capabilities],
      models: [],
      enabled: true,
      apiKey: key,
    },
  ];
  const store = {
    ...configStore,
    getConnections: () => configured,
    getActiveConnections: () => configured,
  };
  const env = loadServerEnv(
    { dataRoot: root, providerConnections: configured },
    {},
  );
  const app = buildApp({ env, providerSettingsStore: store });
  const client = createLocalClient(env);
  const jobs = createJobService({
    createUserClient: () => client,
    getAdminClient: () => client,
  });
  const fetchReal = globalThis.fetch;
  const cancelWhenRunning = process.env.RUNNINGHUB_LIVE_CANCEL === "1";
  let remoteStatus: string | undefined;
  if (cancelWhenRunning)
    globalThis.fetch = async (input, init) => {
      const response = await fetchReal(input, init);
      const url = new URL(input instanceof Request ? input.url : input);
      if (
        url.origin === connection.baseUrl &&
        url.pathname === "/openapi/v2/query"
      ) {
        const { status, errorCode } = await response.clone().json();
        if (status !== remoteStatus)
          console.log({
            remoteStatus: status,
            ...(/^\d{1,10}$/.test(String(errorCode)) ? { errorCode } : {}),
          });
        remoteStatus = status;
      }
      if (
        url.origin === connection.baseUrl &&
        url.pathname === "/task/openapi/cancel"
      ) {
        const { code } = await response
          .clone()
          .json()
          .catch(() => ({}));
        console.log({
          cancelHttpStatus: response.status,
          cancelCode: typeof code === "number" ? code : undefined,
        });
      }
      return response;
    };
  try {
    const inject = async (
      method: "POST" | "PUT" | "GET",
      url: string,
      payload?: object,
    ) => {
      const response = await app.inject({ method, url, payload });
      assert(
        response.statusCode < 300,
        `${method} ${url} returned ${response.statusCode}: ${response.json().message ?? ""}`,
      );
      return response.json();
    };
    const project = (
      await inject("POST", "/api/projects", {
        name: "RunningHub isolated live smoke",
      })
    ).project;
    const preview: Preview = await inject("POST", "/api/runninghub/preview", {
      sourceType: "app",
      source: webappId,
    });
    assert(!preview.unsupportedFields?.length);
    const definition: Definition = await inject(
      "POST",
      "/api/runninghub/definitions",
      { ...preview, name: preview.title, revision: 0 },
    );
    const png = await sharp({
      create: { width: 512, height: 512, channels: 3, background: "skyblue" },
    })
      .png()
      .toBuffer();
    const assetId = randomUUID();
    const path = `${project.workspace.id}/inputs/${assetId}.png`;
    const { error } = await client
      .from("asset_objects")
      .insert({
        id: assetId,
        workspace_id: project.workspace.id,
        project_id: project.id,
        bucket: "project-assets",
        object_path: path,
        mime_type: "image/png",
      })
      .select()
      .single();
    assert(!error, "Could not save source asset");
    await writeLocalAsset(env.localStorageRoot, "project-assets", path, png);
    const canvasPath = `/api/workflow-canvases/${project.primaryCanvas.id}`;
    const runKey = randomUUID();
    const node = {
      id: "run",
      type: "runninghub-workflow",
      position: { x: 280, y: 0 },
      data: {
        label: definition.name,
        definitionId: definition.id,
        revision: definition.revision,
        workflowFields: definition.fields,
        runKey,
        status: "queued",
        jobId: undefined as string | undefined,
        outputs: [],
      },
    };
    const edges = definition.fields.filter(isMedia).map((field) => ({
      id: field.slotId,
      source: "input",
      target: node.id,
      sourceHandle: "image",
      targetHandle: field.slotId,
    }));
    assert(edges.length === 1, "Live smoke requires exactly one image input");
    await inject("PUT", canvasPath, {
      content: {
        ...emptyWorkflowContent,
        nodes: [
          {
            id: "input",
            type: "image-input",
            position: { x: 0, y: 0 },
            data: { label: "Fixture image", assetId },
          },
          node,
        ],
        edges,
      },
    });
    const body = {
      definitionId: definition.id,
      revision: definition.revision,
      node_id: node.id,
      project_id: project.id,
      canvas_id: project.primaryCanvas.id,
      inputs: Object.fromEntries(
        edges.map(({ targetHandle }) => [targetHandle, assetId]),
      ),
      idempotency_key: runKey,
    };
    const { job } = await inject("POST", "/api/runninghub/run", body);
    console.log({ localJobId: job.id });
    node.data.jobId = job.id;
    assert.equal(
      (await inject("POST", "/api/runninghub/run", body)).job.id,
      job.id,
    );
    await jobs.markRunning(job.id);
    const ctx = {
      env,
      getAdminClient: () => client,
      renewVt: async () => {},
      readMp4Metadata,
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
    };
    let reportedId: string | undefined;
    let cancelRequested = false;
    for (let poll = 0; poll < 80; poll++) {
      try {
        const result = await executeWorkflow(job.id, {}, ctx);
        await jobs.markSucceeded(job.id, result);
        const succeeded = await jobs.getJobAdmin(job.id);
        if (cancelWhenRunning && succeeded.status === "canceled") {
          console.log({
            taskId: succeeded.vendor_prediction_id,
            finalStatus: succeeded.status,
            notice: succeeded.error_message,
          });
          return;
        }
        let backfill: Record<string, unknown> = {};
        await settleRunningHubJob(
          {
            nodesRef: { current: [node] },
            updateNodeData: (_id: string, data: Record<string, unknown>) => {
              backfill = data;
            },
          },
          node.id,
          succeeded,
          true,
        );
        assert(
          backfill.currentOutputId,
          "Canvas did not select the generated result",
        );
        const outputs = result.outputs;
        assert(
          outputs?.length && outputs.every((output) => output.asset_id),
          "Missing stored output",
        );
        console.log({
          taskId: succeeded.vendor_prediction_id,
          status: succeeded.status,
          outputs,
          canvasOutputId: backfill.currentOutputId,
          ...(cancelWhenRunning
            ? { cancelRequested, notice: backfill.resultNotice }
            : {}),
        });
        return;
      } catch (error) {
        const remoteId = (await jobs.getJobAdmin(job.id)).vendor_prediction_id;
        if (remoteId && !reportedId) {
          reportedId = remoteId;
          console.log({ taskId: remoteId, status: "accepted" });
        }
        if (
          cancelWhenRunning &&
          remoteId &&
          error instanceof Error &&
          "code" in error &&
          error.code === "provider_generation_failed"
        ) {
          await jobs.markDeadLetter(job.id, error.code, error.message);
          const failed = await jobs.getJobAdmin(job.id);
          console.log({
            taskId: remoteId,
            finalStatus: failed.status,
            notice: failed.error_message,
          });
          return;
        }
        // Never reenter the executor before it has persisted a remote task ID.
        if (
          !remoteId ||
          !(error instanceof Error) ||
          !("code" in error) ||
          error.code !== "workflow_pending"
        )
          throw error;
        if (
          cancelWhenRunning &&
          !cancelRequested &&
          ["QUEUED", "RUNNING"].includes(remoteStatus ?? "")
        ) {
          const cancel = await inject("POST", `/api/jobs/${job.id}/cancel`);
          console.log({
            statusBeforeCancel: remoteStatus,
            localCancelStatus: cancel.job.status,
          });
          cancelRequested = true;
          continue;
        }
        await setTimeout(4000);
      }
    }
    throw new Error("Polling window ended with the remote ID persisted");
  } finally {
    globalThis.fetch = fetchReal;
    await app.close();
    closeSqlite(root);
  }
}

it.skipIf(!process.env.RUNNINGHUB_LIVE_WEBAPP)(
  "runs one real application and verifies the persisted media and canvas result",
  smoke,
  360000,
);
