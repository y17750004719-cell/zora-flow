import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WorkflowCanvasContent } from "@zora/shared";
import { expect, it } from "vitest";
import { getNodeDescriptors } from "../../../../apps/server/src/addons/registry.js";
import { loadServerEnv } from "../../../../apps/server/src/config/env.js";
import { closeSqlite } from "../../../../apps/server/src/database/sqlite-connection.js";
import { recoverWorkflowJobs } from "../../../../apps/server/src/features/canvas/workflow-job-recovery.js";
import { createLocalClient } from "../../../../apps/server/src/local-client.js";

it.each(["expand", "upscale"] as const)(
  "uses an index to recover the latest task per unresolved node without loading historical payloads for %s",
  verifyRecovery,
);

it("restores only the matching Midjourney run on an image generator", async () => {
  const root = await mkdtemp(join(tmpdir(), "zora-mj-recovery-"));
  try {
    const client = createLocalClient(
      loadServerEnv(
        { dataRoot: root, localStorageRoot: join(root, "storage") },
        {},
      ),
    );
    const insert = client.database.sqlite.prepare(
      "INSERT INTO background_jobs(_key, data) VALUES (?, ?)",
    );
    const mjRunKey = "00000000-0000-4000-8000-000000000001";
    for (const [id, type, key] of [
      ["mj-current", "midjourney_generation", mjRunKey],
      ["mj-other", "midjourney_generation", "other"],
      ["ordinary", "image_generation", mjRunKey],
    ]) {
      insert.run(
        id,
        JSON.stringify({
          id,
          canvas_id: "canvas",
          job_type: type,
          idempotency_key: key,
          payload: { node_id: "image" },
        }),
      );
    }
    const content: WorkflowCanvasContent = {
      format: "zora-workflow",
      version: 1,
      edges: [],
      viewport: { x: 0, y: 0, zoom: 1 },
      nodes: [
        {
          id: "image",
          type: "image-generator",
          position: { x: 0, y: 0 },
          data: { label: "image", status: "queued", mjRunKey },
        },
      ],
    };
    await recoverWorkflowJobs(client, "canvas", content);
    expect(content.nodes[0]?.data.jobId).toBe("mj-current");
  } finally {
    closeSqlite(root);
    await rm(root, { recursive: true, force: true });
  }
});

async function verifyRecovery(kind: "expand" | "upscale") {
  const root = await mkdtemp(join(tmpdir(), "zora-recovery-"));
  try {
    const client = createLocalClient(
      loadServerEnv(
        { dataRoot: root, localStorageRoot: join(root, "storage") },
        {},
      ),
    );
    const db = client.database.sqlite;
    const insert = db.prepare(
      "INSERT INTO background_jobs(_key, data) VALUES (?, ?)",
    );
    db.transaction(() => {
      for (let index = 0; index < 2000; index++) {
        const id = `historical-${index}`;
        insert.run(
          id,
          JSON.stringify({
            id,
            canvas_id: "canvas",
            job_type: "image_generation",
            created_at: `2026-01-${index}`,
            payload: {
              node_id: "other",
              input_images: ["large-historical-image"],
            },
          }),
        );
      }
      for (const [id, canvas, node, type, date] of [
        ["older", "canvas", "image", "image_generation", "2026-01-01"],
        ["latest", "canvas", "image", "image_generation", "2026-02-01"],
        [
          "wrong-canvas",
          "elsewhere",
          "image",
          "image_generation",
          "2026-03-01",
        ],
        ["wrong-type", "canvas", "image", "video_generation", "2026-03-01"],
        ["video-job", "canvas", "video", "video_generation", "2026-03-01"],
        ["already-stored", "canvas", "done", "image_generation", "2026-03-01"],
      ])
        insert.run(
          id,
          JSON.stringify({
            id,
            canvas_id: canvas,
            job_type: type,
            created_at: date,
            payload: { node_id: node },
          }),
        );
      for (const [id, key, date] of [
        ["rh-old", "old-run", "2026-02-01"],
        ["rh-current", "current-run", "2026-03-01"],
        ["rh-newer-other-run", "other-run", "2026-04-01"],
      ])
        insert.run(
          id,
          JSON.stringify({
            id,
            canvas_id: "canvas",
            job_type: "workflow_run",
            created_at: date,
            payload: { node_id: "runninghub" },
            idempotency_key: key,
          }),
        );
      for (const [id, key] of [
        ["cutout-current", "00000000-0000-4000-8000-000000000010"],
        ["cutout-other-run", "00000000-0000-4000-8000-000000000011"],
      ])
        insert.run(
          id,
          JSON.stringify({
            id,
            canvas_id: "canvas",
            job_type: "workflow_run",
            created_at: "2026-11-22",
            payload: { node_id: "cutout" },
            idempotency_key: key,
          }),
        );
    })();
    const content: WorkflowCanvasContent = {
      format: "zora-workflow",
      version: 1,
      edges: [],
      viewport: { x: 0, y: 0, zoom: 1 },
      nodes: [
        {
          id: "image",
          type: "image-generator",
          position: { x: 0, y: 0 },
          data: { label: "image", status: "queued" },
        },
        {
          id: "video",
          type: "video-generator",
          position: { x: 0, y: 0 },
          data: { label: "video", status: "running" },
        },
        {
          id: "no-task",
          type: "image-generator",
          position: { x: 0, y: 0 },
          data: { label: "not queued", status: "queued" },
        },
        {
          id: "known",
          type: "image-generator",
          position: { x: 0, y: 0 },
          data: { label: "known", status: "queued", jobId: "keep-me" },
        },
        {
          id: "idle",
          type: "image-generator",
          position: { x: 0, y: 0 },
          data: { label: "idle", status: "idle" },
        },
        {
          id: "done",
          type: "image-generator",
          position: { x: 0, y: 0 },
          data: {
            label: "done",
            status: "running",
            outputs: [
              {
                id: "output",
                assetId: "asset",
                jobId: "already-stored",
                width: 64,
                height: 64,
                mimeType: "image/png",
                createdAt: "2026-03-01",
              },
            ],
          },
        },
        {
          id: "runninghub",
          type: "runninghub-workflow",
          position: { x: 0, y: 0 },
          data: {
            label: "runninghub",
            status: "queued",
            runKey: "current-run",
          },
        },
        {
          id: "cutout",
          type: "image-input",
          position: { x: 0, y: 0 },
          data: {
            label: "cutout",
            status: "queued",
            imageAction: {
              kind: "cutout",
              sourceNodeId: "image",
              imageAssetId: "00000000-0000-4000-8000-000000000001",
              runKey: "00000000-0000-4000-8000-000000000010",
            },
          },
        },
      ],
    };
    const actionId = "00000000-0000-4000-8000-000000000020";
    for (const [source, jobType] of [
      ["model", "image_generation"],
      ["runninghub", "workflow_run"],
    ] as const) {
      const id = `${kind}-${source}`;
      content.nodes.push({
        id,
        type: "image-input",
        position: { x: 500, y: 0 },
        data: {
          label: id,
          status: "failed",
          imageAction: {
            kind,
            source: { type: source },
            sourceNodeId: "image",
            imageAssetId: actionId,
            ...(kind === "expand"
              ? { expand: { left: 1, right: 0, top: 0, bottom: 0 } }
              : {}),
            ...(source === "model"
              ? { requestId: actionId }
              : { runKey: actionId }),
          },
        },
      });
      const pending = content.nodes.at(-1);
      if (!pending?.data.imageAction) throw new Error("Missing expand fixture");
      content.nodes.push({
        ...pending,
        id: `${id}-missing`,
        data: {
          ...pending.data,
          status: "queued",
          imageAction: { ...pending.data.imageAction },
        },
      });
      const key = source === "model" ? `${kind}:${actionId}` : actionId;
      for (const [jobId, idempotency, date] of [
        [id, key, "2026-02-01"],
        [`${id}-other`, "other", "2026-03-01"],
      ])
        insert.run(
          jobId,
          JSON.stringify({
            id: jobId,
            canvas_id: "canvas",
            job_type: jobType,
            created_at: date,
            idempotency_key: idempotency,
            payload: { node_id: id },
          }),
        );
    }
    const hasRunningHub = getNodeDescriptors().some(
      ({ type }) => type === "runninghub-workflow",
    );
    await recoverWorkflowJobs(client, "canvas", content);
    expect(
      db.prepare("SELECT max(version) AS version FROM schema_migrations").get(),
    ).toEqual({ version: 2 });
    expect(
      content.nodes.map((node) => [node.data.jobId, node.data.status]),
    ).toEqual([
      ["latest", "queued"],
      ["video-job", "running"],
      [undefined, "idle"],
      ["keep-me", "queued"],
      [undefined, "idle"],
      [undefined, "idle"],
      [hasRunningHub ? "rh-current" : undefined, "queued"],
      ["cutout-current", "queued"],
      [`${kind}-model`, "failed"],
      [undefined, "failed"],
      [hasRunningHub ? `${kind}-runninghub` : undefined, "failed"],
      [undefined, hasRunningHub || kind === "upscale" ? "failed" : "queued"],
    ]);
    for (const node of content.nodes.filter(
      ({ id, data }) => id.endsWith("-missing") && data.status === "failed",
    )) {
      expect(node.data.error).toBe(
        kind === "expand"
          ? "扩图任务未能恢复，请重试。"
          : "高清任务未能恢复，请重试。",
      );
      expect(node.data.imageAction).toEqual({
        kind,
        sourceNodeId: "image",
        imageAssetId: actionId,
        ...(kind === "expand"
          ? { expand: { left: 1, right: 0, top: 0, bottom: 0 } }
          : {}),
      });
    }
    const plan = db
      .prepare(`EXPLAIN QUERY PLAN SELECT id FROM background_jobs
    WHERE canvas_id = ? AND json_extract(data, '$.payload.node_id') = ? AND job_type = ?
    AND coalesce(deleted_at, '') = '' ORDER BY created_at DESC, rowid DESC LIMIT 1`)
      .all("canvas", "image", "image_generation");
    expect(JSON.stringify(plan)).toContain(
      "USING INDEX idx_background_jobs_canvas_node_job_recovery",
    );
  } finally {
    closeSqlite(root);
    await rm(root, { recursive: true, force: true });
  }
}
it.each(["midjourney-generator", "midjourney-result"])(
  "recovers only the persisted MJ run for %s",
  async (type) => {
    const root = await mkdtemp(join(tmpdir(), "mj-recovery-"));
    try {
      const client = createLocalClient(
        loadServerEnv(
          { dataRoot: root, localStorageRoot: join(root, "storage") },
          {},
        ),
      );
      const insert = client.database.sqlite.prepare(
        "INSERT INTO background_jobs(_key,data) VALUES(?,?)",
      );
      for (const [id, key] of [
        ["saved-task", "current"],
        ["other-task", "other"],
      ])
        insert.run(
          id,
          JSON.stringify({
            id,
            canvas_id: "canvas",
            job_type: "midjourney_generation",
            idempotency_key: key,
            created_at: "2026-12-14",
            payload: { node_id: "mj" },
          }),
        );
      const content: WorkflowCanvasContent = {
        format: "zora-workflow",
        version: 1,
        nodes: [
          {
            id: "mj",
            type,
            position: { x: 0, y: 0 },
            data: { label: "MJ", status: "queued", mjRunKey: "current" },
          },
        ],
        edges: [],
        viewport: { x: 0, y: 0, zoom: 1 },
      };
      await recoverWorkflowJobs(client, "canvas", content);
      expect(content.nodes[0]?.data.jobId).toBe("saved-task");
    } finally {
      closeSqlite(root);
      await rm(root, { recursive: true, force: true });
    }
  },
);
