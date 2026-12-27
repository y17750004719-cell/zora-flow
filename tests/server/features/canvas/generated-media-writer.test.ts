import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  LOCAL_USER_ID,
  LOCAL_WORKSPACE_ID,
  type MediaPlacementContext,
  type WorkflowCanvasContent,
  workflowCanvasContentSchema,
} from "@zora/shared";
import { expect, it } from "vitest";
import {
  collectImages,
  loadImageScope,
} from "../../../../apps/server/src/agent/tools/image-catalog.js";
import { runInspectCanvas } from "../../../../apps/server/src/agent/tools/inspect-canvas.js";
import { loadServerEnv } from "../../../../apps/server/src/config/env.js";
import { closeSqlite } from "../../../../apps/server/src/database/sqlite-connection.js";
import {
  insertExternalGeneratedMedia,
  insertGeneratedMedia,
} from "../../../../apps/server/src/features/canvas/generated-media-writer.js";
import { createGeneratedWorkflowNode } from "../../../../apps/server/src/features/canvas/generated-workflow-node.js";
import { emptyWorkflowContent } from "../../../../apps/server/src/features/canvas/workflow-canvas-service.js";
import { createJobService } from "../../../../apps/server/src/features/jobs/job-service.js";
import { createLocalClient } from "../../../../apps/server/src/local-client.js";

const oldImage = (id: string, x: number, y: number) => ({
  id,
  type: "image-input",
  position: { x, y },
  data: { label: id, assetId: id },
});

function place(
  nodes: WorkflowCanvasContent["nodes"],
  placement?: MediaPlacementContext,
  viewport = emptyWorkflowContent.viewport,
) {
  return createGeneratedWorkflowNode(
    { ...emptyWorkflowContent, nodes, viewport },
    "job",
    {
      asset_id: "generated",
      signed_url: "https://fixture.invalid/generated.png",
      object_path: "generated.png",
      mime_type: "image/png",
      width: 400,
      height: 400,
    },
    { placement },
  ).position;
}

it("prefers the first matching reference, with active outputs ahead of historical ones", () => {
  const output = {
    id: "current",
    assetId: "generator-output",
    width: 400,
    height: 400,
    mimeType: "image/png",
    createdAt: new Date(0).toISOString(),
    jobId: "previous",
  };
  const nodes = [
    oldImage("image-ref", 0, 0),
    { ...oldImage("image-ref", 0, 1000), id: "copy" },
    {
      ...oldImage("video", 2000, 0),
      type: "video-generator",
      data: { label: "video", currentOutputId: output.id, outputs: [output] },
    },
    {
      ...oldImage("image-generator", 4000, 0),
      type: "image-generator",
      data: { label: "generator", outputs: [output] },
    },
  ];
  expect(
    place(nodes, { reference_asset_ids: ["image-ref", "generator-output"] }),
  ).toEqual({ x: 464, y: 1000 });
  expect(
    place(nodes, { reference_asset_ids: ["missing", "generator-output"] }),
  ).toEqual({ x: 2464, y: 0 });
  expect(
    place(
      nodes.filter(({ id }) => id !== "video"),
      { reference_asset_ids: ["generator-output"] },
    ),
  ).toEqual({ x: 4464, y: 0 });
});

it("searches near the reference when its right side is occupied", () => {
  const nodes = [
    oldImage("ref", 0, 0),
    oldImage("blocker", 464, 0),
    oldImage("distant", 8000, 8000),
  ];
  expect(
    place(nodes, {
      reference_asset_ids: ["ref"],
      visible_bounds: { x: 7500, y: 7500, width: 1400, height: 1000 },
    }),
  ).toEqual({ x: 928, y: 0 });
});

it("falls back from a chat-only reference to the live bounds even on an empty canvas", () => {
  const placement = {
    reference_asset_ids: ["chat-only"],
    visible_bounds: { x: 4000, y: 2000, width: 1200, height: 800 },
  };
  expect(place([], placement)).toEqual({ x: 4400, y: 2200 });
  expect(place([oldImage("old", 0, 0)], placement)).toEqual({
    x: 4400,
    y: 2200,
  });
  expect(
    place([oldImage("old", 0, 0)], undefined, { x: -4000, y: -2000, zoom: 1 }),
  ).toEqual({ x: 4280, y: 2120 });
});

it("prefers a fully visible free spot and then looks outside when the viewport is full", () => {
  const frame = {
    ...oldImage("frame", 400, 300),
    type: "layer-frame",
    width: 600,
    height: 400,
  };
  expect(
    place([frame], {
      visible_bounds: { x: 0, y: 0, width: 1400, height: 1200 },
    }),
  ).toEqual({ x: 500, y: 764 });
  expect(
    place([oldImage("full", 0, 0)], {
      visible_bounds: { x: 0, y: 0, width: 400, height: 400 },
    }),
  ).toEqual({ x: 464, y: 0 });
});

async function fixture(content: WorkflowCanvasContent = emptyWorkflowContent) {
  const root = await mkdtemp(join(tmpdir(), "zora-agent-workflow-"));
  const env = loadServerEnv(
    { dataRoot: root, localStorageRoot: join(root, "storage") },
    {},
  );
  const client = createLocalClient(env);
  await client.operation("bootstrap_local_viewer");
  const created = await client.operation("create_project_with_canvas_local", {
    p_user_id: LOCAL_USER_ID,
    p_workspace_id: LOCAL_WORKSPACE_ID,
    p_name: "Agent workflow",
    p_slug: "agent-workflow",
    p_canvas_type: "workflow",
    p_canvas_content: content as never,
  });
  if (created.error) throw created.error;
  const { canvas } = created.data as { canvas: { id: string } };
  const service = createJobService({
    createUserClient: () => client,
    getAdminClient: () => client,
  });
  const job = async (video = false) =>
    service.createJob(
      { id: LOCAL_USER_ID, accessToken: "local", email: "", userMetadata: {} },
      {
        workspaceId: LOCAL_WORKSPACE_ID,
        canvasId: canvas.id,
        jobType: video ? "video_generation" : "image_generation",
        payload: { prompt: "test" },
      },
    );
  const media = async (video = false) => {
    const objectPath = `${LOCAL_WORKSPACE_ID}/generated/${crypto.randomUUID()}.${video ? "mp4" : "png"}`;
    const { data, error } = await client
      .from("asset_objects")
      .insert({
        workspace_id: LOCAL_WORKSPACE_ID,
        bucket: "project-assets",
        object_path: objectPath,
        mime_type: video ? "video/mp4" : "image/png",
        byte_size: 12,
        created_by: LOCAL_USER_ID,
      })
      .select("id")
      .single();
    if (error || !data) throw error ?? new Error("Missing asset");
    return {
      asset_id: data.id,
      object_path: objectPath,
      signed_url: `http://localhost:3001/api/assets/${data.id}`,
      width: 512,
      height: 512,
      mime_type: video ? "video/mp4" : "image/png",
      ...(video ? { duration_seconds: 4 } : {}),
    };
  };
  const load = async () => {
    const response = await client
      .from("canvases")
      .select("*")
      .eq("id", canvas.id)
      .single();
    if (response.error || !response.data)
      throw response.error ?? new Error("Missing canvas");
    return response.data;
  };
  return {
    client,
    canvasId: canvas.id,
    job,
    media,
    load,
    close: async () => {
      closeSqlite(root);
      await rm(root, { recursive: true, force: true });
    },
  };
}

it("inserts external media idempotently without a background job", async () => {
  const f = await fixture();
  try {
    const media = await f.media();
    const first = await insertExternalGeneratedMedia(
      f.client,
      f.canvasId,
      "external",
      media,
      { placement: { run_id: "run" } },
    );
    expect(first).toEqual({ canvas_node_id: "agent-external" });
    expect(
      await insertExternalGeneratedMedia(
        f.client,
        f.canvasId,
        "external",
        media,
        {},
      ),
    ).toEqual(first);
    const { nodes } = workflowCanvasContentSchema.parse(
      (await f.load()).content,
    );
    expect(nodes).toHaveLength(1);
    expect(nodes[0]?.data).toMatchObject({
      assetId: media.asset_id,
      originRunId: "run",
    });
  } finally {
    await f.close();
  }
});

it.each([512, 256])(
  "wraps six %s px-wide results after four columns without overlap",
  async (width) => {
    const f = await fixture();
    try {
      const image = { ...(await f.media()), width };
      for (let i = 0; i < 6; i++) {
        const job = await f.job();
        expect(
          await insertGeneratedMedia(f.client, f.canvasId, job.id, image, {
            placement: { run_id: "run-batch" },
          }),
        ).toEqual({ canvas_node_id: `agent-${job.id}` });
      }
      const { nodes } = workflowCanvasContentSchema.parse(
        (await f.load()).content,
      );
      const nodeWidth = width === 512 ? 400 : 200;
      expect(nodes.map(({ position }) => position)).toEqual(
        Array.from({ length: 6 }, (_, index) => ({
          x: 160 + (index % 4) * (nodeWidth + 64),
          y: 160 + Math.floor(index / 4) * 464,
        })),
      );
      for (const [index, a] of nodes.entries()) {
        for (const b of nodes.slice(index + 1)) {
          expect(
            a.position.x + nodeWidth <= b.position.x ||
              b.position.x + nodeWidth <= a.position.x ||
              a.position.y + 400 <= b.position.y ||
              b.position.y + 400 <= a.position.y,
          ).toBe(true);
        }
      }
    } finally {
      await f.close();
    }
  },
);

it("keeps a run's generated images clustered at the visible center", async () => {
  const oldNode: WorkflowCanvasContent["nodes"][number] = {
    id: "old",
    type: "image-input",
    position: { x: 0, y: 0 },
    data: { label: "Old" },
  };
  const f = await fixture({ ...emptyWorkflowContent, nodes: [oldNode] });
  try {
    for (let i = 0; i < 5; i++) {
      const job = await f.job();
      await insertGeneratedMedia(
        f.client,
        f.canvasId,
        job.id,
        await f.media(),
        {
          placement: {
            run_id: "run",
            visible_bounds: { x: 4000, y: 2000, width: 1200, height: 800 },
          },
        },
      );
    }
    const nodes = workflowCanvasContentSchema.parse(
      (await f.load()).content,
    ).nodes;
    expect(nodes.slice(1).map((node) => node.position)).toEqual([
      { x: 4400, y: 2200 },
      { x: 4864, y: 2200 },
      { x: 5328, y: 2200 },
      { x: 5792, y: 2200 },
      { x: 4400, y: 2664 },
    ]);
    expect(
      nodes.slice(1).every((node) => node.data.originRunId === "run"),
    ).toBe(true);
  } finally {
    await f.close();
  }
});

it("places a generated image beside its canvas reference", async () => {
  const f = await fixture({
    ...emptyWorkflowContent,
    nodes: [
      {
        id: "ref",
        type: "image-input",
        position: { x: 100, y: 200 },
        width: 240,
        height: 160,
        data: { label: "Reference", assetId: "asset-ref" },
      },
    ],
  });
  try {
    const job = await f.job();
    await insertGeneratedMedia(f.client, f.canvasId, job.id, await f.media(), {
      placement: { run_id: "run", reference_asset_ids: ["asset-ref"] },
    });
    expect(
      workflowCanvasContentSchema.parse((await f.load()).content).nodes.at(-1)
        ?.position,
    ).toEqual({ x: 404, y: 200 });
  } finally {
    await f.close();
  }
});

it.each([
  { viewport: { x: 0, y: 0, zoom: 1 }, position: { x: 160, y: 160 } },
  { viewport: { x: -900, y: -360, zoom: 1 }, position: { x: 1180, y: 480 } },
  { viewport: { x: 0, y: 0, zoom: 0.5 }, position: { x: 760, y: 440 } },
])(
  "places the first image at $position for viewport $viewport",
  async ({ viewport, position }) => {
    const f = await fixture({ ...emptyWorkflowContent, viewport });
    try {
      const job = await f.job();
      await insertGeneratedMedia(
        f.client,
        f.canvasId,
        job.id,
        await f.media(),
        {},
      );
      expect((await f.load()).content).toMatchObject({
        viewport,
        nodes: [{ position }],
      });
    } finally {
      await f.close();
    }
  },
);

it.each([
  { frameWidth: 500, expected: { x: 984, y: 0 } },
  { frameWidth: 1500, expected: { x: 0, y: 634 } },
])(
  "avoids a $frameWidth px layer frame while continuing a batch with a video",
  async ({ frameWidth, expected }) => {
    const nodes: WorkflowCanvasContent["nodes"] = [
      {
        id: "frame",
        type: "layer-frame",
        position: { x: 420, y: -80 },
        width: frameWidth,
        height: 650,
        data: { label: "Frame" },
      },
      {
        id: "other-row",
        type: "image-input",
        position: { x: 980, y: 1100 },
        data: { label: "Other row" },
      },
      {
        id: "anchor",
        type: "image-input",
        position: { x: 0, y: 0 },
        data: { label: "Anchor", originRunId: "run" },
      },
    ];
    const f = await fixture({ ...emptyWorkflowContent, nodes });
    try {
      const job = await f.job(true);
      await insertGeneratedMedia(
        f.client,
        f.canvasId,
        job.id,
        await f.media(true),
        { placement: { run_id: "run" } },
      );
      const saved = workflowCanvasContentSchema.parse((await f.load()).content);
      expect(saved.nodes.at(-1)).toMatchObject({
        type: "video-generator",
        position: expected,
      });
    } finally {
      await f.close();
    }
  },
);

it("places erase results 32 px right of the source and below every blocker", async () => {
  const nodes: WorkflowCanvasContent["nodes"] = [
    {
      id: "source",
      type: "image-input",
      position: { x: 80, y: 20 },
      data: { label: "Source" },
    },
    {
      id: "lower",
      type: "image-input",
      position: { x: 520, y: 360 },
      height: 100,
      data: { label: "Lower" },
    },
    {
      id: "upper",
      type: "image-input",
      position: { x: 500, y: 40 },
      height: 260,
      data: { label: "Upper" },
    },
  ];
  const f = await fixture({ ...emptyWorkflowContent, nodes });
  try {
    const job = await f.job();
    await insertGeneratedMedia(f.client, f.canvasId, job.id, await f.media(), {
      eraseSourceNodeId: "source",
    });
    const saved = workflowCanvasContentSchema.parse((await f.load()).content);
    expect(saved.nodes.at(-1)?.position).toEqual({ x: 512, y: 492 });
  } finally {
    await f.close();
  }
});

it("keeps a canceled job's late result off the canvas", async () => {
  const f = await fixture();
  try {
    const job = await f.job();
    const initial = await f.load();
    const { error } = await f.client
      .from("background_jobs")
      .update({ status: "canceled" })
      .eq("id", job.id);
    expect(error).toBeNull();
    await expect(
      insertGeneratedMedia(f.client, f.canvasId, job.id, await f.media(), {}),
    ).resolves.toEqual({});
    expect(await f.load()).toEqual(initial);
  } finally {
    await f.close();
  }
});

it("atomically appends concurrent image/video results once and exposes real image assets to Agent", async () => {
  const f = await fixture();
  try {
    const imageJob = await f.job();
    const videoJob = await f.job(true);
    const image = await f.media();
    const video = {
      ...(await f.media(true)),
      provider_metadata: { taskId: "draft-task" },
    };
    const sourceModel = "ZHENZHEN/z-video:seedance-2.5-standard-t2v";
    const providerOptions = { zhenzhen: { metadata: { draft: true } } };
    const initial = await f.load();
    const [a, b] = await Promise.all([
      insertGeneratedMedia(f.client, f.canvasId, imageJob.id, image, {
        prompt: "penguin",
        model: "test-model",
        ratio: "1:1",
      }),
      insertGeneratedMedia(f.client, f.canvasId, videoJob.id, video, {
        prompt: "dance",
        model: sourceModel,
        provider_options: providerOptions,
        duration: 4,
        resolution: "720p",
      }),
    ]);
    const saved = await f.load();
    expect(saved.version).toBe(initial.version + 2);
    expect(saved.content).toMatchObject({
      format: "zora-workflow",
      edges: [],
      nodes: [
        {
          id: a.canvas_node_id,
          type: "image-input",
          width: 400,
          height: 400,
          data: {
            assetId: image.asset_id,
            mimeType: "image/png",
            aspectRatio: "1:1",
            origin: "agent",
            status: "succeeded",
            prompt: "penguin",
            outputs: [
              {
                assetId: image.asset_id,
                jobId: imageJob.id,
                width: image.width,
                height: image.height,
                mimeType: "image/png",
                sourceModel: "test-model",
              },
            ],
          },
        },
        {
          id: b.canvas_node_id,
          type: "video-generator",
          data: {
            duration: 4,
            resolution: "720p",
            outputs: [
              {
                assetId: video.asset_id,
                durationSeconds: 4,
                sourceModel,
                providerOptions,
                providerMetadata: { taskId: "draft-task" },
              },
            ],
          },
        },
      ],
    });
    await insertGeneratedMedia(f.client, f.canvasId, imageJob.id, image, {
      prompt: "penguin",
    });
    expect(await f.load()).toEqual(saved);
    const inspected = await runInspectCanvas(f.client, f.canvasId);
    expect(inspected).toMatchObject({ canvasType: "workflow", nodeCount: 2 });
    const session = await f.client
      .from("chat_sessions")
      .insert({ canvas_id: f.canvasId, created_by: LOCAL_USER_ID })
      .select("id")
      .single();
    expect(session.error).toBeNull();
    if (!session.data) throw new Error("Missing session");
    const scope = await loadImageScope(f.client, {
      canvas_id: f.canvasId,
      session_id: session.data.id,
      user_id: LOCAL_USER_ID,
    });
    const catalog = await collectImages(f.client, scope);
    expect(catalog).toHaveLength(1);
    expect(catalog[0]).toMatchObject({
      imageRef: `asset:${image.asset_id}`,
      assetId: image.asset_id,
      source: "canvas",
      description: "penguin",
      width: image.width,
      height: image.height,
    });
    expect(f.client.database.rows("asset_references")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ asset_id: image.asset_id }),
        expect.objectContaining({ asset_id: video.asset_id }),
      ]),
    );
  } finally {
    await f.close();
  }
});

it("keeps the job receipt after node deletion so replay cannot restore deleted results", async () => {
  const f = await fixture();
  try {
    const job = await f.job();
    const image = await f.media();
    const placed = await insertGeneratedMedia(
      f.client,
      f.canvasId,
      job.id,
      image,
      {},
    );
    await f.client
      .from("canvases")
      .update({ content: emptyWorkflowContent })
      .eq("id", f.canvasId);
    expect(
      await insertGeneratedMedia(f.client, f.canvasId, job.id, image, {}),
    ).toEqual(placed);
    expect((await f.load()).content).toEqual(emptyWorkflowContent);
    expect((await f.load()).content).toEqual(emptyWorkflowContent);
  } finally {
    await f.close();
  }
});

it.each(["corrupt", "full"])(
  "preserves media and reports placement failure for a %s canvas",
  async (kind) => {
    const f = await fixture();
    try {
      const job = await f.job();
      const image = await f.media();
      const content =
        kind === "corrupt"
          ? { broken: true }
          : {
              ...emptyWorkflowContent,
              nodes: Array.from({ length: 500 }, (_, index) => ({
                id: `n-${index}`,
                type: "image-input",
                position: { x: index * 10, y: 0 },
                data: { label: "image" },
              })),
            };
      await f.client.from("canvases").update({ content }).eq("id", f.canvasId);
      const before = await f.load();
      const result = await insertGeneratedMedia(
        f.client,
        f.canvasId,
        job.id,
        image,
        {},
      );
      expect(result.canvas_insert_error).toContain("素材已保存");
      expect(await f.load()).toEqual(before);
      expect(
        (
          await f.client
            .from("background_jobs")
            .select("result")
            .eq("id", job.id)
            .single()
        ).data?.result,
      ).toMatchObject({
        asset_id: image.asset_id,
        canvas_insert_error: result.canvas_insert_error,
      });
      expect(f.client.database.rows("asset_objects")).toHaveLength(1);
    } finally {
      await f.close();
    }
  },
);
