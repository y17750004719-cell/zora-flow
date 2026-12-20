import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_AGENT_AVATAR_CONFIG } from "@zora/shared";
import { expect, it } from "vitest";

import { buildApp } from "../../../../apps/server/src/app.js";
import { loadServerEnv } from "../../../../apps/server/src/config/env.js";
import { closeSqlite } from "../../../../apps/server/src/database/sqlite-connection.js";
import { emptyWorkflowContent } from "../../../../apps/server/src/features/canvas/workflow-canvas-service.js";
import { writeLocalAsset } from "../../../../apps/server/src/features/uploads/upload-service.js";
import { createLocalClient } from "../../../../apps/server/src/local-client.js";

it("serves the saved workflow's first image as its project thumbnail and clears it when removed", async () => {
  const root = await mkdtemp(join(tmpdir(), "zora-workflow-thumbnail-"));
  const env = loadServerEnv(
    {
      dataRoot: join(root, "database"),
      localStorageRoot: join(root, "storage"),
    },
    {},
  );
  const app = buildApp({ env });
  try {
    const created = await app.inject({
      method: "POST",
      url: "/api/projects",
      payload: { name: "Thumbnail" },
    });
    const project = created.json().project;
    const client = createLocalClient(env);
    const objectPath = `${project.workspace.id}/${project.id}/image.png`;
    const inserted = await client
      .from("asset_objects")
      .insert({
        workspace_id: project.workspace.id,
        project_id: project.id,
        bucket: "project-assets",
        object_path: objectPath,
      })
      .select()
      .single();
    if (inserted.error) throw inserted.error;
    await writeLocalAsset(
      env.localStorageRoot,
      "project-assets",
      objectPath,
      Buffer.from("pixels"),
    );
    const url = `/api/workflow-canvases/${project.primaryCanvas.id}`;
    const content = {
      ...emptyWorkflowContent,
      nodes: [
        {
          id: "image",
          type: "image-input",
          position: { x: 0, y: 0 },
          data: { label: "Image", assetId: inserted.data.id },
        },
      ],
    };
    expect(
      (await app.inject({ method: "PUT", url, payload: { content } }))
        .statusCode,
    ).toBe(200);
    const listed = (
      await app.inject({ method: "GET", url: "/api/projects" })
    ).json().projects[0];
    expect(listed.thumbnailUrl).toContain(
      `/api/uploads/${inserted.data.id}/file`,
    );
    const image = await app.inject({
      method: "GET",
      url: new URL(listed.thumbnailUrl).pathname,
    });
    expect(image.statusCode).toBe(200);
    expect(image.rawPayload).toEqual(Buffer.from("pixels"));
    expect(
      (
        await app.inject({
          method: "PUT",
          url,
          payload: { content: emptyWorkflowContent },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (await app.inject({ method: "GET", url: "/api/projects" })).json()
        .projects[0].thumbnailUrl,
    ).toBeUndefined();
  } finally {
    await app.close();
    closeSqlite(env.dataRoot);
    await rm(root, { recursive: true, force: true });
  }
});

it("creates workflow projects by default and recovers an enqueued workflow task after reopening", async () => {
  const root = await mkdtemp(join(tmpdir(), "zora-workflow-"));
  const env = loadServerEnv(
    {
      dataRoot: join(root, "database"),
      localStorageRoot: join(root, "storage"),
      providerConnections: [
        {
          providerId: "openai",
          connectionId: "test-image",
          protocol: "openai-image",
          apiKey: "test-key",
          baseUrl: "https://api.openai.com/v1",
          capabilities: ["image"],
          models: ["gpt-image-2.6-flare"],
          enabled: true,
        },
        {
          providerId: "ZHENZHEN",
          connectionId: "z-video",
          protocol: "openai-video",
          apiKey: "test-key",
          baseUrl: "https://api.seedance.nz/v1",
          capabilities: ["video"],
          models: ["zhenzhen-video-v31-fast"],
          enabled: true,
        },
      ],
    },
    {},
  );
  let app = buildApp({ env });
  try {
    const legacyResponse = await app.inject({
      method: "POST",
      url: "/api/projects",
      payload: { name: "Legacy" },
    });
    const workflowResponse = await app.inject({
      method: "POST",
      url: "/api/projects",
      payload: { name: "Workflow", canvasType: "workflow" },
    });
    expect(legacyResponse.statusCode, legacyResponse.body).toBe(201);
    expect(workflowResponse.statusCode, workflowResponse.body).toBe(201);
    const legacy = legacyResponse.json().project;
    const workflow = workflowResponse.json().project;
    expect(legacy.primaryCanvas.canvasType).toBe("workflow");
    expect(workflow.primaryCanvas.canvasType).toBe("workflow");
    const canvasId = workflow.primaryCanvas.id;
    const url = `/api/workflow-canvases/${canvasId}`;
    const loaded = await app.inject({ method: "GET", url });
    expect(loaded.statusCode, loaded.body).toBe(200);
    const initial = loaded.json().canvas;
    expect(initial.content).toEqual(emptyWorkflowContent);
    const graph = {
      ...emptyWorkflowContent,
      nodes: [
        {
          id: "generator",
          type: "image-generator",
          width: 520,
          height: 320,
          position: { x: 10, y: 20 },
          data: {
            label: "生成",
            prompt: "test image",
            outputs: [],
            status: "queued",
          },
        },
        {
          id: "preview",
          type: "image-preview",
          position: { x: 400, y: 20 },
          data: { label: "预览" },
        },
        {
          id: "video",
          type: "video-generator",
          position: { x: 800, y: 20 },
          data: {
            label: "视频",
            prompt: "animate the penguin",
            status: "queued",
            outputs: [],
            duration: 4,
            resolution: "720p",
          },
        },
      ],
      edges: [
        {
          id: "edge",
          source: "generator",
          target: "preview",
          sourceHandle: "image",
          targetHandle: "image",
        },
        {
          id: "video-edge",
          source: "generator",
          target: "video",
          sourceHandle: "image",
          targetHandle: "image",
        },
      ],
      viewport: { x: 30, y: 40, zoom: 0.75 },
    };
    const saved = await app.inject({
      method: "PUT",
      url,
      payload: { content: graph, expectedVersion: initial.version },
    });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(
      (
        await app.inject({
          method: "PUT",
          url,
          payload: { content: graph, expectedVersion: initial.version },
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (await app.inject({ method: "GET", url: `/api/canvases/${canvasId}` }))
        .statusCode,
    ).toBe(404);
    expect(
      (
        await app.inject({
          method: "PUT",
          url: `/api/canvases/${canvasId}`,
          payload: { content: graph },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await app.inject({
          method: "PUT",
          url,
          payload: { content: { elements: [], files: {}, appState: {} } },
        })
      ).statusCode,
    ).toBe(400);

    const request = {
      project_id: workflow.id,
      canvas_id: canvasId,
      node_id: "generator",
      prompt: "test image",
      model: "openai/test-image:gpt-image-2.6-flare",
      idempotency_key: "workflow-integration-run",
    };
    const queued = await app.inject({
      method: "POST",
      url: "/api/jobs/image-generation",
      payload: request,
    });
    expect(queued.statusCode, queued.body).toBe(201);
    const job = queued.json().job;
    const duplicate = await app.inject({
      method: "POST",
      url: "/api/jobs/image-generation",
      payload: request,
    });
    expect(duplicate.statusCode, duplicate.body).toBe(201);
    expect(duplicate.json().job.id).toBe(job.id);
    const videoRequest = {
      ...request,
      node_id: "video",
      model: "ZHENZHEN/z-video:zhenzhen-video-v31-fast",
      duration: 8,
      resolution: "720p",
      idempotency_key: "workflow-video-run",
      input_images: [
        "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==",
      ],
    };
    const videoQueued = await app.inject({
      method: "POST",
      url: "/api/jobs/video-generation",
      payload: videoRequest,
    });
    expect(videoQueued.statusCode, videoQueued.body).toBe(201);
    const videoJob = videoQueued.json().job;
    expect(videoJob.payload).toMatchObject({
      node_id: "video",
      model: "ZHENZHEN/z-video:zhenzhen-video-v31-fast",
      duration: 8,
      resolution: "720p",
    });
    const videoDuplicate = await app.inject({
      method: "POST",
      url: "/api/jobs/video-generation",
      payload: videoRequest,
    });
    expect(videoDuplicate.statusCode, videoDuplicate.body).toBe(201);
    expect(videoDuplicate.json().job.id).toBe(videoJob.id);
    await app.close();
    closeSqlite(env.dataRoot);
    app = buildApp({ env });
    const plain = await app.inject({ method: "GET", url });
    expect(plain.json().canvas.content.nodes[0].data.jobId).toBeUndefined();
    expect(
      (await app.inject({ method: "GET", url: `${url}?recoverJobs=invalid` }))
        .statusCode,
    ).toBe(400);
    const reopened = await app.inject({
      method: "GET",
      url: `${url}?recoverJobs=true`,
    });
    expect(reopened.statusCode, reopened.body).toBe(200);
    expect(reopened.json().canvas).toMatchObject({
      version: saved.json().version,
      content: { edges: graph.edges, viewport: graph.viewport },
    });
    expect(reopened.json().canvas.content.nodes[0].data.jobId).toBe(job.id);
    expect(reopened.json().canvas.content.nodes[0]).toMatchObject({
      width: 520,
      height: 320,
    });
    expect(reopened.json().canvas.content.nodes[2].data.jobId).toBe(
      videoJob.id,
    );

    const admin = createLocalClient(env);
    const result = {
      asset_id: "00000000-0000-4000-8000-000000000099",
      width: 64,
      height: 64,
      mime_type: "image/png",
    };
    expect(
      (
        await admin
          .from("background_jobs")
          .update({ status: "succeeded", result })
          .eq("id", job.id)
      ).error,
    ).toBeNull();
    const finished = await app.inject({
      method: "GET",
      url: `/api/jobs/${job.id}`,
    });
    expect(finished.statusCode, finished.body).toBe(200);
    expect(finished.json().job).toMatchObject({ status: "succeeded", result });
  } finally {
    await app.close();
    closeSqlite(env.dataRoot);
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);

it("round-trips canvas overrides, image options and chat content blocks", async () => {
  const root = await mkdtemp(join(tmpdir(), "zora-image-actions-"));
  const env = loadServerEnv({ dataRoot: root }, {});
  const app = buildApp({ env });
  const settingsUrl = "/api/workspace/settings";
  const cutout = {
    type: "runninghub",
    definitionId: "fixture",
    revision: 1,
    map: { image: "original" },
  };
  const imageActions = {
    erase: {
      type: "model",
      connectionId: "provider/image",
      modelId: "workspace",
    },
  };
  try {
    const created = await app.inject({
      method: "POST",
      url: "/api/projects",
      payload: { name: "Actions" },
    });
    expect(created.statusCode).toBe(201);
    const url = `/api/workflow-canvases/${created.json().project.primaryCanvas.id}`;
    const actions = {
      cutout,
      erase: { ...imageActions.erase, modelId: "canvas" },
    };
    const node = {
      id: "gen",
      type: "generation",
      position: { x: 0, y: 0 },
      data: { size: "1536x1024", inputFidelity: "high" },
    };
    const saved = await app.inject({
      method: "PUT",
      url,
      payload: { content: { ...emptyWorkflowContent, actions, nodes: [node] } },
    });
    expect(saved.statusCode).toBe(200);
    expect((await app.inject({ url })).json().canvas.content).toMatchObject({
      actions,
      nodes: [node],
    });
    expect(
      (await app.inject({ url: settingsUrl })).json().settings.imageActions,
    ).toEqual({});
    const canvasId = created.json().project.primaryCanvas.id;
    const session = await app.inject({
      method: "POST",
      url: `/api/canvases/${canvasId}/sessions`,
    });
    expect(session.statusCode).toBe(201);
    const messagesUrl = `/api/sessions/${session.json().session.id}/messages`;
    const contentBlocks = [{ type: "text", text: "Fixture reply" }];
    for (const payload of [
      { role: "user", content: "Fixture question" },
      { role: "assistant", content: "Fixture reply", contentBlocks },
    ]) {
      expect(
        (await app.inject({ method: "POST", url: messagesUrl, payload }))
          .statusCode,
      ).toBe(201);
    }
    const history = await app.inject({ url: messagesUrl });
    expect(history.statusCode).toBe(200);
    expect(history.json().messages).toMatchObject([
      {
        role: "user",
        contentBlocks: [{ type: "text", text: "Fixture question" }],
      },
      { role: "assistant", contentBlocks },
    ]);
    async function update(payload: Record<string, unknown>) {
      const response = await app.inject({
        method: "PUT",
        url: settingsUrl,
        payload,
      });
      expect(response.statusCode).toBe(200);
      return response.json().settings;
    }
    await update({ imageActions });
    expect(await update({ defaultModel: "new-agent" })).toEqual({
      defaultModel: "new-agent",
      imageActions,
      agentAvatar: DEFAULT_AGENT_AVATAR_CONFIG,
    });
    expect(await update({ imageActions: {} })).toEqual({
      defaultModel: "new-agent",
      imageActions: {},
      agentAvatar: DEFAULT_AGENT_AVATAR_CONFIG,
    });
    expect((await app.inject({ url: settingsUrl })).json().settings).toEqual({
      defaultModel: "new-agent",
      imageActions: {},
      agentAvatar: DEFAULT_AGENT_AVATAR_CONFIG,
    });
  } finally {
    await app.close();
    closeSqlite(root);
    await rm(root, { recursive: true, force: true });
  }
});
