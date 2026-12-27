import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  LOCAL_USER_ID,
  LOCAL_WORKSPACE_ID,
  workflowCanvasContentSchema,
} from "@zora/shared";
import sharp from "sharp";
import { expect, it } from "vitest";
import { createMediaTaskAdapterFactory } from "../../../apps/server/src/agent/media-task-adapter.js";
import { formatToolCompletedEvent } from "../../../apps/server/src/agent/tool-stream-events.js";
import { loadServerEnv } from "../../../apps/server/src/config/env.js";
import { closeSqlite } from "../../../apps/server/src/database/sqlite-connection.js";
import { emptyWorkflowContent } from "../../../apps/server/src/features/canvas/workflow-canvas-service.js";
import { createUploadService } from "../../../apps/server/src/features/uploads/upload-service.js";
import { createLocalClient } from "../../../apps/server/src/local-client.js";
import { createCanvasMcpTools } from "../../../apps/server/src/mcp/canvas-mcp-tools.js";

it("persists native pixels and places one replay-safe canvas node", async () => {
  const root = await mkdtemp(join(tmpdir(), "native-persist-"));
  const env = loadServerEnv(
    { dataRoot: root, localStorageRoot: join(root, "storage") },
    {},
  );
  const client = createLocalClient(env);
  try {
    await client.operation("bootstrap_local_viewer");
    const created = await client.operation("create_project_with_canvas_local", {
      p_user_id: LOCAL_USER_ID,
      p_workspace_id: LOCAL_WORKSPACE_ID,
      p_name: "Test",
      p_slug: "test",
      p_canvas_type: "workflow",
      p_canvas_content: emptyWorkflowContent as never,
    });
    if (created.error) throw created.error;
    const { canvas } = created.data as { canvas: { id: string } };
    const createUserClient = () => client;
    const uploadService = createUploadService({
      createUserClient,
      localStorageRoot: env.localStorageRoot,
    });
    const tools = await createCanvasMcpTools(
      {
        env,
        createUserClient,
        createMediaTasks: createMediaTaskAdapterFactory({
          createUserClient,
          uploadService,
        }),
      },
      {
        runId: "run",
        prompt: "poster",
        sessionId: "session",
        conversationId: "conversation",
        canvasId: canvas.id,
        userId: LOCAL_USER_ID,
        accessToken: "local",
        controller: new AbortController(),
        consumed: false,
        expiresAt: 0,
        retainedForSocket: false,
        status: "running",
      },
      [],
      () => {},
      () => new Date().toISOString(),
    );
    try {
      const buffer = await sharp({
        create: { width: 5, height: 3, channels: 3, background: "red" },
      })
        .png()
        .toBuffer();
      const image = { buffer, width: 5, height: 3, mimeType: "image/png" };
      const first = await tools.ingestNativeImage(
        "external-id",
        image,
        "poster",
      );
      expect(first).toMatchObject({
        canvasNodeId: "agent-external-id",
        width: 5,
        height: 3,
        mimeType: "image/png",
      });
      const completed = formatToolCompletedEvent(
        {
          runId: "run",
          toolCallId: "item",
          toolName: "generate_image",
          timestamp: new Date().toISOString(),
        },
        first,
      );
      expect(completed).toMatchObject({
        output: { generationDetails: { modelDisplayName: "Codex 原生生图" } },
        artifacts: [
          {
            assetId: first.assetId,
            canvasNodeId: "agent-external-id",
            width: 5,
            height: 3,
            mimeType: "image/png",
            title: "poster",
          },
        ],
      });
      expect(
        (await tools.ingestNativeImage("external-id", image, "poster")).assetId,
      ).toBe(first.assetId);
      const loaded = await client
        .from("canvases")
        .select("content")
        .eq("id", canvas.id)
        .single();
      const nodes = workflowCanvasContentSchema.parse(
        loaded.data?.content,
      ).nodes;
      expect(nodes).toHaveLength(1);
      expect(nodes[0]?.data).toMatchObject({
        assetId: first.assetId,
        model: "codex/native-image",
      });
      const asset = await client
        .from("asset_objects")
        .select("id")
        .eq("id", first.assetId as string)
        .single();
      expect(asset.data?.id).toBe(first.assetId);
      const large = await sharp(randomBytes(2048 * 2048 * 3), {
        raw: { width: 2048, height: 2048, channels: 3 },
      })
        .png({ compressionLevel: 0 })
        .toBuffer();
      expect(large.length).toBeGreaterThan(10 * 1024 * 1024);
      expect(large.length).toBeLessThan(25 * 1024 * 1024);
      const largeResult = await tools.ingestNativeImage(
        "large-image",
        { buffer: large, width: 2048, height: 2048, mimeType: "image/png" },
        "poster",
      );
      expect(largeResult).toMatchObject({ canvasNodeId: "agent-large-image" });
    } finally {
      await tools.dispose();
    }
  } finally {
    closeSqlite(root);
    await rm(root, { recursive: true, force: true });
  }
});
