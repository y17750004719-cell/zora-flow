import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  AIMessage,
  AIMessageChunk,
  type BaseMessage,
} from "@langchain/core/messages";
import { ChatGenerationChunk } from "@langchain/core/outputs";
import { FakeListChatModel } from "@langchain/core/utils/testing";
import {
  LOCAL_USER_ID,
  LOCAL_WORKSPACE_ID,
  type OpenPencilDocument,
} from "@zora/shared";
import Fastify from "fastify";
import sharp from "sharp";
import { expect, it, vi } from "vitest";
import { createImageVision } from "../../../apps/server/src/agent/image-vision.js";
import { ZORA_SYSTEM_PROMPT } from "../../../apps/server/src/agent/prompts/zora-main.js";
import { buildUserMessage } from "../../../apps/server/src/agent/runners/builtin/index.js";
import type {
  ExternalAgentRunContext,
  ExternalAgentRunner,
} from "../../../apps/server/src/agent/runners/types.js";
import { createAgentRunService } from "../../../apps/server/src/agent/runtime.js";
import { createMainAgentTools } from "../../../apps/server/src/agent/tools/index.js";
import { loadServerEnv } from "../../../apps/server/src/config/env.js";
import { createRuntimeAgentRunnerConfigStore } from "../../../apps/server/src/config/runtime-agent-runner-config.js";
import {
  type RecordData,
  tableRows,
} from "../../../apps/server/src/database/file-store.js";
import { insertRecord } from "../../../apps/server/src/database/records.js";
import {
  closeSqlite,
  resolveSqliteDbPath,
} from "../../../apps/server/src/database/sqlite-connection.js";
import { stageDesignAsset } from "../../../apps/server/src/features/editors/design-document-assets.js";
import {
  extractFigThumbnailPng,
  validateFigBuffer,
} from "../../../apps/server/src/features/editors/fig-package.js";
import { createOpenPencilDocumentService } from "../../../apps/server/src/features/editors/open-pencil-document-service.js";
import { OpenPencilSessionManager } from "../../../apps/server/src/features/editors/open-pencil-session-manager.js";
import { createLocalClient } from "../../../apps/server/src/local-client.js";
import { registerCanvasMcpServer } from "../../../apps/server/src/mcp/canvas-mcp-server.js";
import { McpRunBridgeRegistry } from "../../../apps/server/src/mcp/mcp-run-bridge.js";

const integration = fileURLToPath(
  new URL("../../../integrations/open-pencil/", import.meta.url),
);
const timestamp = "2027-01-01T12:00:00.000Z";
const poster = `
<Frame name="海报画板" w={1080} h={1440} bg="#10182b" overflow="hidden">
  <Rectangle name="背景图片" x={0} y={0} w={1080} h={1440} />
  <Rectangle name="渐变遮罩" x={0} y={0} w={1080} h={1440} />
  <Text name="栏目" x={90} y={98} font="Noto Sans SC" weight={600} size={30} color="#FFF1CA">海岸艺术馆   /   视觉档案 07</Text>
  <Text name="标题" x={90} y={900} w={900} font="Noto Sans SC" weight={700} size={105} lineHeight={135} color="#FFF8E6">山海之间</Text>
  <Text name="副题" x={95} y={1070} font="Noto Sans SC" size={44} color="#F8DEC1">一场关于光线与潮汐的摄影展</Text>
  <Rectangle name="分隔线" x={95} y={1190} w={890} h={2} bg="#F2CDAE" />
  <Text name="展期" x={95} y={1240} font="Inter" size={31} color="#FFF8E6">01.16 — 02.28   ·   西岸二号展厅</Text>
</Frame>`;

class DesignModel extends FakeListChatModel {
  readonly inputs: BaseMessage[][] = [];
  private turn = 0;
  override bindTools() {
    return this.withConfig({});
  }
  override async *_streamResponseChunks(messages: BaseMessage[]) {
    this.inputs.push(messages);
    const message =
      [
        new AIMessage({
          content: "",
          tool_calls: [
            {
              id: "render-design",
              name: "design_render",
              args: {
                jsx: '<Frame w={300} h={400} bg="#112233"><Text x={25} y={28} font="Noto Sans SC" color="#ffffff">中文审图</Text></Frame>',
              },
            },
          ],
        }),
        new AIMessage({
          content: "",
          tool_calls: [
            {
              id: "preview-design",
              name: "design_export_image",
              args: {},
            },
          ],
        }),
        new AIMessage("设计稿已完成"),
      ][this.turn++] ?? new AIMessage("设计稿已完成");
    yield new ChatGenerationChunk({
      text: typeof message.content === "string" ? message.content : "",
      message: new AIMessageChunk({
        content: message.content,
        tool_calls: message.tool_calls ?? [],
      }),
    });
  }
}

async function background() {
  return sharp(
    Buffer.from(`
<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1440" viewBox="0 0 1080 1440">
  <defs><linearGradient id="d" x2="0" y2="1"><stop stop-color="#1f394a"/><stop offset=".58" stop-color="#cc7851"/><stop offset="1" stop-color="#182947"/></linearGradient></defs>
  <rect width="1080" height="1440" fill="url(#d)"/><circle cx="720" cy="495" r="202" fill="#ffd194"/>
  <path d="M0 950 290 680 414 750 632 579 854 810 1080 722V1440H0Z" fill="#335269"/>
  <path d="M0 956 190 890 388 936 597 832 829 1012 1080 919V1440H0Z" fill="#19334b"/>
  <path d="M0 1122 304 1014 572 1145 885 1005 1080 1088V1440H0Z" fill="#10223c"/>
</svg>`),
  )
    .png()
    .toBuffer();
}

it("runs real MCP tools against SQLite, flushes before completion, and round-trips editable Chinese .fig cards", async () => {
  const root = await mkdtemp(join(tmpdir(), "zora-design-mcp-"));
  const storage = join(root, "storage");
  const client = createLocalClient({
    dataRoot: root,
    localStorageRoot: storage,
    port: 43131,
  });
  const server = Fastify();
  const bridge = new McpRunBridgeRegistry();
  registerCanvasMcpServer(server, bridge);
  const documents = createOpenPencilDocumentService(
    client.database,
    integration,
    (error) => {
      throw error;
    },
  );
  const configStore = createRuntimeAgentRunnerConfigStore(root);
  const env = loadServerEnv(
    {
      authMode: "local",
      dataRoot: root,
      localStorageRoot: storage,
      openPencilRoot: integration,
      providerConnections: [],
      agentBackendMode: "state",
    },
    {},
  );
  let driver: (context: ExternalAgentRunContext) => Promise<void> =
    async () => {
      throw new Error("Missing MCP integration test action");
    };
  const runner: ExternalAgentRunner = {
    id: "codex",
    displayName: "Codex",
    description: "",
    validateConfig: vi.fn(),
    probe: vi.fn(),
    readRateLimits: vi.fn(),
    testConnection: vi.fn(),
    dispose: vi.fn(),
    async *run(context) {
      yield {
        type: "run.started",
        runId: context.runId,
        timestamp,
        sessionId: context.request.sessionId,
        conversationId: context.request.conversationId,
      };
      await driver(context);
      yield { type: "run.completed", runId: context.runId, timestamp };
    },
  };
  const model = new DesignModel({ responses: ["unused"] });
  const runtime = createAgentRunService({
    env,
    model,
    openPencilDocuments: documents,
    createUserClient: () => client,
    externalRunners: [runner],
    runnerConfigStore: configStore,
    mcpRunBridge: bridge,
  });

  try {
    await configStore.updateRunnerConfig("codex", { enabled: true });
    await client.operation("bootstrap_local_viewer");
    const created = await client.operation("create_project_with_canvas_local", {
      p_user_id: LOCAL_USER_ID,
      p_workspace_id: LOCAL_WORKSPACE_ID,
      p_name: "Design",
      p_slug: "design",
    });
    expect(created.error).toBeNull();
    const { project, canvas } = created.data as {
      project: RecordData;
      canvas: RecordData;
    };
    const canvasId = String(canvas.id);
    const image = await background();
    let sessionId = "";
    const assetId = await client.database.transaction(
      async (state, moves) => {
        const asset = await stageDesignAsset(
          client.database,
          state,
          moves,
          join(storage, "fixture-bg"),
          project,
          LOCAL_USER_ID,
          image,
          "image/png",
        );
        const row = tableRows(state, "canvases").find(
          (item) => item.id === canvasId,
        );
        if (!row) throw new Error("Missing canvas");
        row.content = {
          ...(row.content as object),
          nodes: [
            {
              id: "poster-bg",
              type: "image-input",
              position: { x: 0, y: 0 },
              data: { label: "合成风景素材", assetId: asset.id },
            },
          ],
        };
        sessionId = String(
          insertRecord(state, "chat_sessions", {
            canvas_id: canvasId,
            title: "海报设计",
            created_by: LOCAL_USER_ID,
          }).id,
        );
        return asset.id;
      },
      ["asset_objects", "canvases", "chat_sessions", "workspaces", "projects"],
    );

    const start = async (
      action: typeof driver,
      activeDesignDocument?: {
        mode: "project-document";
        documentId: string;
        revision: number;
      },
    ) => {
      driver = action;
      const accepted = runtime.createRun(
        {
          agentEngine: "codex",
          canvasId,
          prompt: "创建海报",
          sessionId,
          conversationId: "design-conversation",
          ...(activeDesignDocument ? { activeDesignDocument } : {}),
        },
        { userId: LOCAL_USER_ID, accessToken: "local-token" },
      );
      const events = [];
      for await (const event of runtime.streamRun(accepted.runId))
        events.push(event);
      expect(events.at(-1)).toMatchObject({ type: "run.completed" });
      return events;
    };
    type RpcContent =
      | { type: "text"; text: string }
      | { type: "image"; data: string; mimeType: "image/png" };
    function forRun(context: ExternalAgentRunContext) {
      const rpc = async (method: string, params?: object) => {
        const response = await server.inject({
          method: "POST",
          url: "/api/mcp/canvas",
          headers: { authorization: `Bearer ${context.canvasMcp?.token}` },
          payload: { jsonrpc: "2.0", method, params, id: 1 },
        });
        expect(response.statusCode).toBe(200);
        return response.json().result;
      };
      const call = async (name: string, args: Record<string, unknown> = {}) => {
        const result: { isError?: boolean; content: RpcContent[] } = await rpc(
          "tools/call",
          { name, arguments: args },
        );
        const text = result.content[0];
        if (text?.type !== "text") throw new Error("Missing tool result");
        return {
          output: JSON.parse(text.text),
          content: result.content,
          isError: result.isError,
        };
      };
      return { call, rpc };
    }
    const evidence = process.env.ZORA_OPEN_PENCIL_EVIDENCE_DIR;
    let createdId = "";
    let copyId = "";
    let initialPng: Buffer | undefined;
    let initialThumbnail: Buffer | null = null;
    let extendedPng: Buffer | undefined;
    let registered: {
      name: string;
      inputSchema: { properties?: Record<string, unknown> };
    }[] = [];
    const creation = await start(async (context) => {
      const { call, rpc } = forRun(context);
      registered = (await rpc("tools/list", {})).tools;
      const listed = registered.filter(({ name }) =>
        name.startsWith("design_"),
      );
      const vision = createImageVision({ createUserClient: () => client });
      const sessions = new OpenPencilSessionManager(
        documents,
        integration,
        LOCAL_USER_ID,
        { canvasId, runId: context.runId },
        context.signal,
        undefined,
        () => {},
      );
      try {
        const builtin = createMainAgentTools(
          () => {
            throw new Error("Unexpected backend access");
          },
          {
            imageVision: vision,
            createUserClient: () => client,
            openPencilSessions: sessions,
          },
        ).filter(({ name }) => name.startsWith("design_"));
        expect(listed.map(({ name }) => name)).toEqual(
          builtin.map(({ name }) => name),
        );
        expect(listed).toHaveLength(27);
        expect(new Set(registered.map(({ name }) => name)).size).toBe(
          registered.length,
        );
        expect(registered.map(({ name }) => name)).not.toEqual(
          expect.arrayContaining(["eval"]),
        );
        for (const entry of listed) {
          expect(entry.inputSchema.properties ?? {}).not.toHaveProperty("path");
          expect(entry.inputSchema.properties ?? {}).not.toHaveProperty(
            "image_data",
          );
        }
      } finally {
        await sessions.dispose();
        vision.dispose();
      }
      createdId = (await call("design_create_document", { title: "山海之间" }))
        .output.id;
      expect(createdId).toBeTruthy();
      const render = await call("design_render", {
        documentId: createdId,
        jsx: poster,
      });
      expect(render.isError, JSON.stringify(render.output)).toBeUndefined();
      const find = async (name: string) =>
        (await call("design_find_nodes", { documentId: createdId, name }))
          .output.nodes[0].id;
      const denied = await call("design_export_image", {
        documentId: createdId,
        path: "../escape.png",
      });
      expect(denied).toMatchObject({
        isError: true,
        output: {
          error: expect.stringMatching(/path|unrecognized|additional/i),
        },
      });
      const unauthorized = await call("design_set_image_fill", {
        documentId: createdId,
        assetId: "missing",
        id: await find("背景图片"),
      });
      expect(unauthorized.isError).toBe(true);
      const fill = await call("design_set_image_fill", {
        documentId: createdId,
        assetId,
        id: await find("背景图片"),
      });
      expect(fill.isError, JSON.stringify(fill.output)).toBeUndefined();
      await call("design_set_fill", {
        documentId: createdId,
        id: await find("渐变遮罩"),
        color: "#14243910",
        color_end: "#08131BE8",
        gradient: "top-bottom",
      });
      expect(
        (
          await call("design_analyze_overlaps", {
            documentId: createdId,
            category: "parent-overflow",
          })
        ).isError,
      ).toBeUndefined();
      const preview = await call("design_export_image", {
        documentId: createdId,
        ids: [render.output.id],
        maxEdge: 1440,
      });
      expect(preview.isError, JSON.stringify(preview.output)).toBeUndefined();
      const block = preview.content[1];
      if (block?.type !== "image") throw new Error("MCP PNG preview missing");
      initialPng = Buffer.from(block.data, "base64");
      expect(await sharp(initialPng).metadata()).toMatchObject({
        width: 1080,
        height: 1440,
        format: "png",
      });
      expect(documents.getDocument(LOCAL_USER_ID, createdId).revision).toBe(1);
    });
    expect(creation.slice(-3).map(({ type }) => type)).toEqual([
      "design_document.updated",
      "canvas.sync",
      "run.completed",
    ]);
    const initial = documents.getDocument(LOCAL_USER_ID, createdId);
    expect(initial).toMatchObject({
      revision: 2,
      previewRevision: 2,
      previewAssetId: expect.any(String),
    });

    if (initial.previewAssetId) {
      const { stream } = await documents.openDocumentSource(
        LOCAL_USER_ID,
        createdId,
      );
      const chunks: Buffer[] = [];
      for await (const chunk of stream) chunks.push(chunk);
      const source = Buffer.concat(chunks);
      await validateFigBuffer(source);
      initialThumbnail = await extractFigThumbnailPng(source);
    }

    await start(
      async (context) => {
        const { call } = forRun(context);
        const catalog = await call("list_images");
        expect(catalog.output.images).toContainEqual(
          expect.objectContaining({
            imageRef: `asset:${initial.previewAssetId}`,
          }),
        );
        const viewed = await call("view_images", {
          imageRefs: [`asset:${initial.previewAssetId}`],
        });
        expect(viewed.content[1]).toMatchObject({
          type: "image",
          mimeType: "image/png",
        });
        const inspect = await call("inspect_canvas");
        expect(inspect.output.nodes).toContainEqual(
          expect.objectContaining({
            type: "open-pencil",
            designDocumentId: createdId,
            sourceRevision: 2,
            previewAssetId: initial.previewAssetId,
            previewRevision: 2,
            aspectRatio: "384:512",
          }),
        );
        const title = (await call("design_find_nodes", { name: "标题" })).output
          .nodes[0];
        const edit = await call("design_set_text", {
          id: title.id,
          text: "潮汐新章",
        });
        expect(edit.isError, JSON.stringify(edit.output)).toBeUndefined();
        const frame = (await call("design_find_nodes", { name: "海报画板" }))
          .output.nodes[0];
        const pasted = await call("design_clone_nodes", { ids: [frame.id] });
        const clone = pasted.output.clones[0].id;
        const moved = await call("design_update_node", {
          id: clone,
          name: "横版延展",
          x: 1160,
          width: 1200,
          height: 900,
          clips_content: true,
        });
        expect(moved.isError, JSON.stringify(moved.output)).toBeUndefined();
        const layers = await call("design_get_node", { id: clone, depth: 1 });
        const positions: Record<string, number> = {
          标题: 507,
          副题: 655,
          分隔线: 750,
          展期: 794,
        };
        for (const layer of layers.output.children as {
          id: string;
          name: string;
        }[]) {
          const position = positions[layer.name];
          const shape = layer.name === "背景图片" || layer.name === "渐变遮罩";
          if (position === undefined && !shape) continue;
          const update = await call("design_update_node", {
            id: layer.id,
            ...(shape ? { width: 1200, height: 900 } : { y: position }),
          });
          expect(update.isError, JSON.stringify(update.output)).toBeUndefined();
          if (layer.name === "标题") {
            const editClone = await call("design_set_text", {
              id: layer.id,
              text: "向海而行",
            });
            expect(
              editClone.isError,
              JSON.stringify(editClone.output),
            ).toBeUndefined();
          }
        }
        copyId = (
          await call("design_duplicate_document", {
            fromCurrentSession: true,
            title: "潮汐系列 · 双联版",
          })
        ).output.id;
        expect(copyId).toBeTruthy();
        const preview = await call("design_export_image", {
          ids: [frame.id, clone],
          maxEdge: 2360,
        });
        const block = preview.content[1];
        if (block?.type !== "image")
          throw new Error("Extended preview missing");
        extendedPng = Buffer.from(block.data, "base64");
        expect(await sharp(extendedPng).metadata()).toMatchObject({
          width: 2360,
          height: 1440,
        });
      },
      { mode: "project-document", documentId: createdId, revision: 2 },
    );

    const bytesFor = async (document: OpenPencilDocument) => {
      const { stream } = await documents.openDocumentSource(
        LOCAL_USER_ID,
        document.id,
      );
      const chunks: Buffer[] = [];
      for await (const chunk of stream) chunks.push(chunk);
      const bytes = Buffer.concat(chunks);
      await validateFigBuffer(bytes);
      expect(await extractFigThumbnailPng(bytes)).toBeInstanceOf(Buffer);
      return bytes;
    };
    const updated = documents.getDocument(LOCAL_USER_ID, createdId);
    const duplicate = documents.getDocument(LOCAL_USER_ID, copyId);
    expect(updated.revision).toBe(3);
    expect(duplicate.revision).toBe(1);
    const [originalBytes, duplicateBytes] = await Promise.all([
      bytesFor(updated),
      bytesFor(duplicate),
    ]);
    const builtinDoc = await documents.createBlankDocument(
      LOCAL_USER_ID,
      String(project.id),
      "内置 Agent 审图",
    );
    const builtin = runtime.createRun(
      {
        agentEngine: "builtin",
        canvasId,
        prompt: "创建并检查设计",
        sessionId,
        conversationId: "design-conversation",
        activeDesignDocument: {
          mode: "project-document",
          documentId: builtinDoc.id,
          revision: 1,
        },
      },
      { userId: LOCAL_USER_ID, accessToken: "local-token" },
    );
    const builtinEvents = [];
    for await (const event of runtime.streamRun(builtin.runId))
      builtinEvents.push(event);
    expect(builtinEvents.slice(-3).map(({ type }) => type)).toEqual([
      "design_document.updated",
      "canvas.sync",
      "run.completed",
    ]);
    expect(JSON.stringify(model.inputs.at(-1))).toContain(
      "data:image/png;base64",
    );
    expect(JSON.stringify(builtinEvents)).not.toContain(
      "data:image/png;base64",
    );
    expect(documents.getDocument(LOCAL_USER_ID, builtinDoc.id)).toMatchObject({
      revision: 2,
      previewRevision: 2,
      previewAssetId: expect.any(String),
    });

    if (evidence && initialPng && extendedPng && initialThumbnail) {
      await Promise.all([
        writeFile(join(evidence, "poster-created.png"), initialPng),
        writeFile(
          join(evidence, "poster-created-thumbnail.png"),
          initialThumbnail,
        ),
        writeFile(join(evidence, "poster-extended.png"), extendedPng),
        writeFile(join(evidence, "poster-edited.fig"), originalBytes),
        writeFile(join(evidence, "poster-duplicate.fig"), duplicateBytes),
        writeFile(
          join(evidence, "mcp-tools-list.json"),
          JSON.stringify(registered, null, 2),
        ),
        writeFile(
          join(evidence, "runtime-result.json"),
          JSON.stringify(
            {
              sqliteBytes: (await readFile(resolveSqliteDbPath(root)))
                .byteLength,
              registration: {
                design: 27,
                total: registered.length,
                upstreamAllowed: 23,
              },
              sqliteQuickCheck: client.database.sqlite.pragma("quick_check", {
                simple: true,
              }),
              created: initial,
              updated,
              duplicate,
              terminalOrder: creation.map(({ type }) => type).slice(-3),
              builtinTerminalOrder: builtinEvents
                .map(({ type }) => type)
                .slice(-3),
            },
            null,
            2,
          ),
        ),
      ]);
    }
  } finally {
    runtime.dispose();
    await server.close();
    closeSqlite(root);
    await rm(root, { recursive: true, force: true });
  }
}, 45_000);

it("keeps request-specific design context out of the static cached prefix", () => {
  const prompt = buildUserMessage("请改封面", [], [], "mcp", {
    mode: "project-document",
    documentId: "draft-abc",
    revision: 12,
    title: '封面 "秋"',
  }).text;
  expect(prompt).toContain(
    '<active_design_document mode="project-document" documentId="draft-abc" revision="12" title="封面 &quot;秋&quot;" />',
  );
  expect(ZORA_SYSTEM_PROMPT).not.toContain("draft-abc");
  for (const rule of [
    "lineHeight",
    "Noto Sans SC",
    "6%–8%",
    "design_analyze_overlaps",
    "design_export_image",
  ])
    expect(ZORA_SYSTEM_PROMPT).toContain(rule);
});
