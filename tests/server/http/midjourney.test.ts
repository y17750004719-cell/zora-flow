import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LOCAL_USER_ID, mjParamsSchema } from "@zora/shared";
import { afterEach, expect, it, vi } from "vitest";
import { buildApp } from "../../../apps/server/src/app.js";
import { loadServerEnv } from "../../../apps/server/src/config/env.js";
import { createRuntimeProviderConfigStore } from "../../../apps/server/src/config/runtime-provider-config.js";
import { closeSqlite } from "../../../apps/server/src/database/sqlite-connection.js";
import {
  midjourneyEndpointIdentity,
  midjourneyRecoveryKey,
} from "../../../apps/server/src/features/jobs/executors/midjourney-generation.js";
import { MidjourneyClient } from "../../../apps/server/src/features/midjourney/client.js";
import { createLocalClient } from "../../../apps/server/src/local-client.js";
let root = "";
let app: ReturnType<typeof buildApp>;
afterEach(async () => {
  await app?.close();
  if (root) {
    closeSqlite(root);
    await rm(root, { recursive: true, force: true });
  }
  vi.restoreAllMocks();
});
it("persists model-free MJ CRUD with isolated 0600 secrets and zero discovery requests", async () => {
  root = await mkdtemp(join(tmpdir(), "mj-route-"));
  const store = createRuntimeProviderConfigStore(root);
  await store.initialize([]);
  app = buildApp({
    env: {
      dataRoot: root,
      localStorageRoot: join(root, "storage"),
      providerConnections: [],
      port: 43311,
    },
    providerSettingsStore: store,
  });
  const response = await app.inject({
    method: "POST",
    url: "/api/provider-settings/connections",
    payload: {
      providerId: "mj-test",
      protocol: "midjourney-proxy",
      baseUrl: "https://proxy.example",
      apiKey: "test-secret",
      models: [],
      capabilities: ["image"],
      midjourneyConfig: { authMode: "mj-api-secret", defaultSpeedMode: "fast" },
    },
  });
  expect(response.statusCode, response.body).toBe(201);
  const c = response.json().connection;
  const diagnostic = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(new Response(null, { status: 200 }));
  for (const draft of [
    { baseUrl: "https://changed.example" },
    { protocol: "chat-completions" },
    { midjourneyConfig: { authMode: "bearer", defaultSpeedMode: "fast" } },
  ]) {
    const rejected = await app.inject({
      method: "POST",
      url: "/api/provider-settings/test-connection",
      payload: { connectionId: c.connectionId, ...draft },
    });
    expect(rejected.statusCode, rejected.body).toBe(400);
    expect(rejected.json().message).toContain("重新输入 API Key");
  }
  const draftProbe = (newProvider: boolean) =>
    app.inject({
      method: "POST",
      url: "/api/provider-settings/test-connection",
      payload: {
        connectionId: "draft-fixture",
        providerId: "draft-fixture",
        newProvider,
        protocol: "chat-completions",
        baseUrl: "http://127.0.0.1:43312",
        apiKey: "draft-only",
        proxy: { mode: "direct" },
      },
    });
  expect((await draftProbe(false)).statusCode).toBe(404);
  const newDraft = await draftProbe(true);
  expect(newDraft.statusCode, newDraft.body).toBe(200);
  expect(newDraft.json()).toMatchObject({
    ok: false,
    category: "network_error",
  });
  expect(diagnostic).not.toHaveBeenCalled();
  diagnostic.mockRestore();

  expect(c.connectionId).toMatch(/^conn-[\da-f-]{36}$/);
  expect(response.body).not.toContain("test-secret");
  expect((await stat(join(root, ".env"))).mode & 0o777).toBe(0o600);
  expect(
    await readFile(join(root, "provider_connections.json"), "utf8"),
  ).not.toContain("test-secret");
  expect(store.getActiveConnections()).toHaveLength(1);
  const fetch = vi.spyOn(globalThis, "fetch");
  const discovery = await app.inject({
    method: "GET",
    url: "/api/provider-settings/models",
  });
  expect(discovery.statusCode).toBe(400);
  expect(fetch).not.toHaveBeenCalled();
  const models = await app.inject({ method: "GET", url: "/api/models" });
  expect(models.body).not.toContain(c.connectionId);
  expect(
    (
      await app.inject({ method: "GET", url: "/api/midjourney/connections" })
    ).json().connections,
  ).toMatchObject([{ connectionId: c.connectionId, defaultSpeedMode: "fast" }]);
  vi.spyOn(MidjourneyClient.prototype, "testConnection").mockResolvedValue({
    ok: true,
  });
  expect(
    (
      await app.inject({
        method: "POST",
        url: "/api/midjourney/test-connection",
        payload: { connectionId: c.connectionId },
      })
    ).statusCode,
  ).toBe(200);
  const update = await app.inject({
    method: "PUT",
    url: "/api/provider-settings",
    payload: {
      providers: [
        {
          connectionId: c.connectionId,
          baseUrl: c.baseUrl,
          protocol: "midjourney-proxy",
          midjourneyConfig: { authMode: "bearer", defaultSpeedMode: "turbo" },
        },
      ],
    },
  });
  expect(update.statusCode, update.body).toBe(200);
  expect(store.getActiveConnections()[0]?.midjourneyConfig?.authMode).toBe(
    "bearer",
  );
  const invalid = await app.inject({
    method: "POST",
    url: "/api/provider-settings/connections",
    payload: {
      providerId: "invalid-mj",
      protocol: "gemini",
      baseUrl: "https://proxy.example",
      apiKey: "fixture",
      capabilities: ["image"],
      models: [],
      midjourneyConfig: { authMode: "bearer", defaultSpeedMode: "default" },
    },
  });
  expect(invalid.statusCode, invalid.body).toBe(400);
  expect(
    (
      await app.inject({
        method: "PUT",
        url: "/api/provider-settings",
        payload: {
          providers: [
            {
              connectionId: c.connectionId,
              baseUrl: c.baseUrl,
              protocol: "gemini",
            },
          ],
        },
      })
    ).statusCode,
  ).toBe(200);
  expect(
    store.getConnections().find((item) => item.connectionId === c.connectionId)
      ?.midjourneyConfig,
  ).toBeUndefined();
  expect(
    (
      await app.inject({
        method: "DELETE",
        url: `/api/provider-settings/${c.connectionId}`,
      })
    ).statusCode,
  ).toBe(200);
  expect(store.getActiveConnections()).toHaveLength(0);
});
it("rejects malformed payloads, foreign canvas assets and arbitrary action identifiers", async () => {
  root = await mkdtemp(join(tmpdir(), "mj-auth-"));
  const store = createRuntimeProviderConfigStore(root);
  await store.initialize([]);
  app = buildApp({
    env: {
      dataRoot: root,
      localStorageRoot: join(root, "storage"),
      providerConnections: [],
    },
    providerSettingsStore: store,
  });
  for (const [url, payload] of [
    [
      "imagine",
      {
        canvasId: "missing",
        nodeId: "missing",
        mjRunKey: "x",
        prompt: "x",
        params: {},
      },
    ],
    [
      "action",
      {
        canvasId: "00000000-0000-4000-8000-000000000001",
        nodeId: "missing",
        mjRunKey: "00000000-0000-4000-8000-000000000002",
        sourceNodeId: "missing",
        customId: "injected",
      },
    ],
  ] as const) {
    const r = await app.inject({
      method: "POST",
      url: `/api/midjourney/jobs/${url}`,
      payload,
    });
    expect(r.statusCode).toBeGreaterThanOrEqual(400);
  }
});
it("rejects forged result actions and foreign image references before queueing", async () => {
  root = await mkdtemp(join(tmpdir(), "mj-trust-"));
  const store = createRuntimeProviderConfigStore(root);
  await store.initialize([]);
  app = buildApp({
    env: {
      dataRoot: root,
      localStorageRoot: join(root, "storage"),
      providerConnections: [],
    },
    providerSettingsStore: store,
  });
  const project = (
    await app.inject({
      method: "POST",
      url: "/api/projects",
      payload: { name: "MJ trust" },
    })
  ).json().project;
  const created = await app.inject({
    method: "POST",
    url: "/api/provider-settings/connections",
    payload: {
      providerId: "mj",
      protocol: "midjourney-proxy",
      baseUrl: "https://proxy.example",
      apiKey: "fixture",
      models: [],
      capabilities: ["image"],
    },
  });
  expect(created.statusCode, created.body).toBe(201);
  const connectionId = created.json().connection.connectionId;
  const mjRunKey = "00000000-0000-4000-8000-000000000010";
  const content = {
    format: "loomic-workflow",
    version: 1,
    viewport: { x: 0, y: 0, zoom: 1 },
    nodes: [
      {
        id: "source",
        type: "midjourney-generator",
        position: { x: 0, y: 0 },
        data: {
          label: "MJ",
          mjRunKey: mjRunKey,
          mjResult: {
            taskId: "forged-task",
            connectionId,
            speedMode: "default",
            action: "IMAGINE",
            resultKind: "grid",
            finalPrompt: "forged",
            buttons: [{ label: "U1", customId: "forged", emoji: "" }],
          },
        },
      },
      {
        id: "child",
        type: "midjourney-result",
        position: { x: 400, y: 0 },
        data: { label: "MJ result", mjRunKey: mjRunKey },
      },
    ],
    edges: [
      {
        id: "lineage",
        source: "source",
        sourceHandle: "image",
        target: "child",
        targetHandle: "lineage",
      },
    ],
  };
  const saved = await app.inject({
    method: "PUT",
    url: `/api/workflow-canvases/${project.primaryCanvas.id}`,
    payload: { content },
  });
  expect(saved.statusCode, saved.body).toBe(200);
  const action = await app.inject({
    method: "POST",
    url: "/api/midjourney/jobs/action",
    payload: {
      canvasId: project.primaryCanvas.id,
      nodeId: "child",
      sourceNodeId: "source",
      customId: "forged",
      mjRunKey,
    },
  });
  expect(action.statusCode, action.body).toBe(400);
  const imagine = await app.inject({
    method: "POST",
    url: "/api/midjourney/jobs/imagine",
    payload: {
      canvasId: project.primaryCanvas.id,
      nodeId: "source",
      prompt: "safe",
      mjRunKey,
      params: {
        connectionId,
        imageRefs: ["00000000-0000-4000-8000-000000000099"],
      },
    },
  });
  expect(imagine.statusCode, imagine.body).toBe(403);
  const sourceNode = content.nodes[0];
  if (!sourceNode) throw new Error("Expected source node fixture");
  sourceNode.type = "image-generator";
  const merged = await app.inject({
    method: "PUT",
    url: `/api/workflow-canvases/${project.primaryCanvas.id}`,
    payload: { content },
  });
  expect(merged.statusCode, merged.body).toBe(200);
  const mergedImagine = await app.inject({
    method: "POST",
    url: "/api/midjourney/jobs/imagine",
    payload: {
      canvasId: project.primaryCanvas.id,
      nodeId: "source",
      prompt: "merged image generator",
      mjRunKey,
      params: { connectionId },
    },
  });
  expect(mergedImagine.statusCode, mergedImagine.body).toBe(201);
  const client = createLocalClient(
    loadServerEnv(
      { dataRoot: root, localStorageRoot: join(root, "storage") },
      {},
    ),
  );
  const sourceJobId = "00000000-0000-4000-8000-000000000033";
  const c = store.getActiveConnections()[0];
  if (!c) throw new Error("Missing connection fixture");
  const mjResult = content.nodes[0]?.data.mjResult;
  client.database.sqlite
    .prepare("INSERT INTO background_jobs(_key,data) VALUES(?,?)")
    .run(
      sourceJobId,
      JSON.stringify({
        id: sourceJobId,
        workspace_id: project.workspace.id,
        project_id: project.id,
        canvas_id: project.primaryCanvas.id,
        created_by: LOCAL_USER_ID,
        job_type: "midjourney_generation",
        queue_name: "midjourney_generation_jobs",
        status: "succeeded",
        attempt_count: 1,
        max_attempts: 1,
        created_at: new Date().toISOString(),
        vendor_recovery_key: midjourneyRecoveryKey(c),
        payload: {
          node_id: "source",
          connection_id: c.connectionId,
          params: mjParamsSchema.parse({}),
        },
        result: { mj_result: mjResult },
      }),
    );
  const source = content.nodes[0];
  if (!source) throw new Error("Missing source fixture");
  const updatedContent = {
    ...content,
    nodes: [
      { ...source, data: { ...source.data, originJobId: sourceJobId } },
      ...content.nodes.slice(1),
    ],
  };
  expect(
    (
      await app.inject({
        method: "PUT",
        url: `/api/workflow-canvases/${project.primaryCanvas.id}`,
        payload: { content: updatedContent },
      })
    ).statusCode,
  ).toBe(200);
  const seed = vi
    .spyOn(MidjourneyClient.prototype, "fetchImageSeed")
    .mockResolvedValue(12345);
  for (let index = 0; index < 2; index++) {
    const response = await app.inject({
      method: "POST",
      url: "/api/midjourney/seed",
      payload: { canvasId: project.primaryCanvas.id, nodeId: "source" },
    });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toEqual({ seed: 12345 });
  }
  expect(seed).toHaveBeenCalledOnce();
  const child = content.nodes[1];
  if (!child) throw new Error("Missing child fixture");
  const actionRunKey = "00000000-0000-4000-8000-000000000011";
  const actionBinding = {
    sourceNodeId: "source",
    sourceJobId,
    customId: "forged",
  };
  const newerSourceId = mergedImagine.json().job.id;
  const changedParent = await app.inject({
    method: "PUT",
    url: `/api/workflow-canvases/${project.primaryCanvas.id}`,
    payload: {
      content: {
        ...content,
        nodes: [
          { ...source, data: { ...source.data, originJobId: newerSourceId } },
          {
            ...child,
            data: {
              ...child.data,
              mjRunKey: actionRunKey,
              mjAction: actionBinding,
            },
          },
        ],
      },
    },
  });
  expect(changedParent.statusCode, changedParent.body).toBe(200);
  const retry = (jobId: string) =>
    app.inject({
      method: "POST",
      url: "/api/midjourney/jobs/action",
      payload: {
        ...actionBinding,
        sourceJobId: jobId,
        canvasId: project.primaryCanvas.id,
        nodeId: "child",
        mjRunKey: actionRunKey,
      },
    });
  expect((await retry(newerSourceId)).statusCode).toBe(400);
  const historical = await retry(sourceJobId);
  expect(historical.statusCode, historical.body).toBe(201);
  expect(historical.json().job.payload).toMatchObject({
    source_job_id: sourceJobId,
    parent_mj_task_id: "forged-task",
    params: { speedMode: "default" },
  });
  expect((await retry(sourceJobId)).json().job.id).toBe(
    historical.json().job.id,
  );

  client.database.sqlite
    .prepare("UPDATE background_jobs SET data=json_patch(data,?) WHERE id=?")
    .run(
      JSON.stringify({
        status: "running",
        vendor_prediction_id: "modal-task",
        vendor_recovery_key: midjourneyRecoveryKey(c),
        payload: {
          node_id: "source",
          connection_id: c.connectionId,
          params: mjParamsSchema.parse({}),
        },
      }),
      sourceJobId,
    );
  vi.spyOn(MidjourneyClient.prototype, "fetchTask").mockResolvedValue({
    status: "MODAL",
  });
  const modal = vi
    .spyOn(MidjourneyClient.prototype, "submitModal")
    .mockResolvedValue({ code: 1, result: "modal-task" });
  const replies = await Promise.all(
    [0, 1].map(() =>
      app.inject({
        method: "POST",
        url: `/api/midjourney/jobs/${sourceJobId}/modal`,
        payload: { prompt: "human confirmation" },
      }),
    ),
  );
  expect(replies.map((reply) => reply.statusCode).sort()).toEqual([200, 409]);
  expect(modal).toHaveBeenCalledOnce();
});

it("queues only one scoped download for an existing Midjourney receipt after a proxy change", async () => {
  root = await mkdtemp(join(tmpdir(), "mj-download-"));
  const env = loadServerEnv(
    { dataRoot: root, localStorageRoot: join(root, "storage") },
    {},
  );
  const store = createRuntimeProviderConfigStore(root);
  await store.initialize([]);
  app = buildApp({ env, providerSettingsStore: store });
  const createProject = async (name: string) => {
    const response = await app.inject({
      method: "POST",
      url: "/api/projects",
      payload: { name },
    });
    expect(response.statusCode, response.body).toBe(201);
    const project = response.json().project;
    const saved = await app.inject({
      method: "PUT",
      url: `/api/workflow-canvases/${project.primaryCanvas.id}`,
      payload: {
        content: {
          format: "loomic-workflow",
          version: 1,
          viewport: { x: 0, y: 0, zoom: 1 },
          edges: [],
          nodes: ["image", "other"].map((id) => ({
            id,
            type: "image-generator",
            position: { x: 0, y: 0 },
            data: {},
          })),
        },
      },
    });
    expect(saved.statusCode, saved.body).toBe(200);
    return project;
  };
  const project = await createProject("Saved output");
  const other = await createProject("Other canvas");
  const created = await app.inject({
    method: "POST",
    url: "/api/provider-settings/connections",
    payload: {
      providerId: "mj",
      protocol: "midjourney-proxy",
      baseUrl: "https://proxy.example",
      apiKey: "fixture-key",
      models: [],
      capabilities: ["image"],
    },
  });
  expect(created.statusCode, created.body).toBe(201);
  const connection = store.getActiveConnections()[0];
  if (!connection) throw new Error("Missing connection fixture");
  const { connectionId } = connection;
  const canvasId = project.primaryCanvas.id;
  const database = createLocalClient(env).database;
  const id = "00000000-0000-4000-8000-000000000099";
  const failed = {
    id,
    canvas_id: canvasId,
    workspace_id: project.workspace.id,
    project_id: project.id,
    created_by: LOCAL_USER_ID,
    status: "failed",
    job_type: "midjourney_generation",
    queue_name: "midjourney_generation_jobs",
    created_at: new Date().toISOString(),
    attempt_count: 1,
    max_attempts: 1,
    vendor_prediction_id: "same-vendor-task",
    generation_completed_at: new Date().toISOString(),
    vendor_output: {
      url: "https://cdn.example/output.png",
      result: {
        taskId: "same-vendor-task",
        connectionId,
        speedMode: "default",
        action: "IMAGINE",
        resultKind: "grid",
        buttons: [],
        finalPrompt: "fixture",
      },
    },
    payload: {
      node_id: "image",
      connection_id: connectionId,
      connection_endpoint_identity: midjourneyEndpointIdentity(connection),
    },
  };
  const write = (patch: Record<string, unknown>) =>
    database.sqlite
      .prepare("INSERT OR REPLACE INTO background_jobs(_key,data) VALUES(?,?)")
      .run(id, JSON.stringify({ ...failed, ...patch }));
  const request = (canvas = canvasId, nodeId = "image") =>
    app.inject({
      method: "POST",
      url: `/api/midjourney/jobs/${id}/retry-download`,
      payload: { canvasId: canvas, nodeId },
    });
  const updateConnection = async (baseUrl: string, apiKey = "fixture-key") => {
    const response = await app.inject({
      method: "PUT",
      url: "/api/provider-settings",
      payload: {
        providers: [
          {
            connectionId,
            baseUrl,
            apiKey,
            protocol: "midjourney-proxy",
            proxy: { mode: "direct" },
          },
        ],
      },
    });
    expect(response.statusCode, response.body).toBe(200);
  };
  for (const [patch, status] of [
    [{ vendor_output: null }, 409],
    [{ status: "canceled" }, 409],
    [{ created_by: "foreign-user" }, 404],
  ] as const) {
    write(patch);
    expect((await request()).statusCode).toBe(status);
  }
  write({});
  expect((await request(other.primaryCanvas.id)).statusCode).toBe(404);
  expect((await request(canvasId, "other")).statusCode).toBe(404);
  for (const [baseUrl, apiKey] of [
    ["https://changed.example", "fixture-key"],
    [connection.baseUrl, "changed-key"],
  ] as const) {
    await updateConnection(baseUrl, apiKey);
    expect((await request()).statusCode).toBe(400);
  }
  expect(database.rows("queue_messages")).toHaveLength(0);
  await updateConnection(connection.baseUrl);
  expect(store.getActiveConnections()[0]?.proxy).toEqual({ mode: "direct" });
  for (const response of await Promise.all([request(), request()])) {
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json().job).toMatchObject({
      id,
      status: "queued",
      has_saved_output: true,
      result: { stage: "downloading" },
    });
    expect(response.json().job).not.toHaveProperty("vendor_output");
  }
  expect(database.rows("queue_messages")).toMatchObject([
    { queue: "midjourney_generation_jobs", message: { job_id: id } },
  ]);
  expect(database.rows("background_jobs", [id])[0]).toMatchObject({
    vendor_output: failed.vendor_output,
    vendor_prediction_id: failed.vendor_prediction_id,
    generation_completed_at: failed.generation_completed_at,
  });
});
