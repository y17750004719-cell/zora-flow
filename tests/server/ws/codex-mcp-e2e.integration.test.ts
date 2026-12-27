import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { imageSearchOutputSchema } from "@zora/shared";
import { tool } from "langchain";
import sharp from "sharp";
import { expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { z } from "zod/v4";
import { buildApp } from "../../../apps/server/src/app.js";
import { loadServerEnv } from "../../../apps/server/src/config/env.js";
import { closeSqlite } from "../../../apps/server/src/database/sqlite-connection.js";
import { createLocalRequestAuthenticator } from "../../../apps/server/src/database/user.js";
import { createViewerService } from "../../../apps/server/src/features/bootstrap/ensure-user-foundation.js";
import { createChatService } from "../../../apps/server/src/features/chat/chat-service.js";
import { createThreadService } from "../../../apps/server/src/features/chat/thread-service.js";
import { createProjectService } from "../../../apps/server/src/features/projects/project-service.js";
import {
  createLocalClient,
  createLocalClientFactory,
} from "../../../apps/server/src/local-client.js";
import { writeMockCodex } from "../agent/runners/mock-codex.js";

vi.mock(
  "../../../apps/server/src/agent/workspace-skills.js",
  async (original) => ({
    ...(await original<
      typeof import("../../../apps/server/src/agent/workspace-skills.js")
    >()),
    loadWorkspaceSkills: async () => [
      {
        name: "poster",
        description: "Poster fixture",
        content: "Poster skill instructions",
        files: [],
      },
    ],
  }),
);

vi.mock("../../../apps/server/src/agent/tools/index.js", () => ({
  createMainAgentTools: () =>
    ["inspect_canvas", "generate_image", "image_search"].map((name) =>
      tool(
        async (_input, config) => {
          if (name === "generate_image") {
            expect(config.configurable?.user_attachments).toEqual([
              {
                assetId: "fixture-one",
                name: "Front & top",
                dataUri: expect.stringMatching(/^data:image\/png;base64,/),
              },
              {
                assetId: "fixture-two",
                name: "Back",
                dataUri: expect.stringMatching(/^data:image\/png;base64,/),
              },
            ]);
          }
          if (name === "image_search")
            return {
              query: "Poster",
              summary: "One image",
              images: [
                {
                  id: "fixture",
                  title: "Poster",
                  proxyToken: "fixture-proxy",
                  imageUrl: "https://example.invalid/preview.png",
                },
              ],
            };
          if (name === "generate_image")
            return {
              imageRef: "asset:image",
              imageUrl: "/image.png",
              width: 4,
              height: 4,
              mimeType: "image/png",
              canvasNodeId: "node",
              generationDetails: {
                version: 1,
                medium: "image",
                preferenceMode: "manual",
                modelSource: "manual_preference",
                model: "fixture-image",
                submission: "queued",
                selected: { aspectRatio: "1:1" },
                effective: { aspectRatio: "1:1" },
                task: { inputImageCount: 0, hasInputVideo: false },
              },
            };
          return { nodes: [] };
        },
        { name, schema: z.object({}).passthrough() },
      ),
    ),
}));

async function allocatePort() {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (!address || typeof address === "string")
    throw new Error("Loopback port unavailable");
  return address.port;
}

it("streams MCP media, context and quota failure over WebSocket and revokes the run token", async () => {
  const root = await mkdtemp(join(tmpdir(), "codex-mcp-e2e-"));
  const port = await allocatePort();
  const env = loadServerEnv(
    {
      port,
      dataRoot: root,
      localStorageRoot: join(root, "storage"),
      authMode: "local",
      agentBackendMode: "state",
      providerConnections: [],
    },
    {},
  );
  vi.stubEnv("CODEX_HOME", root);
  vi.stubEnv("HOME", root);
  const app = buildApp({ env });
  const sockets: WebSocket[] = [];
  const interruptFile = join(root, "interrupt-received");
  const tokenFile = join(root, "test-token");
  const endpoint = `http://127.0.0.1:${port}/api/mcp/canvas`;
  try {
    const codexHome = join(root, ".codex");
    await mkdir(codexHome);
    await writeFile(
      join(codexHome, "config.toml"),
      '[mcp_servers.zora_canvas]\ncommand="/usr/bin/false"\n[mcp_servers.zora_canvas_2]\ncommand="/usr/bin/false"\n',
    );
    const nativePng = await sharp({
      create: { width: 4, height: 4, channels: 3, background: "red" },
    })
      .png()
      .toBuffer();
    const binaryPath = await writeMockCodex(
      root,
      `
      if (request.method === "initialize") reply({});
      if (request.method === "account/read") reply({ account: { type: "chatgpt" } });
      if (request.method === "thread/start") {
        if (!request.params.developerInstructions?.includes("使用 zora_canvas_3 工具")) process.exit(13);
        reply({ thread: { id: "mock-thread" } });
      }
      if (request.method === "thread/resume") send({ id: request.id, error: { code: -32602, message: "Expired mock thread" } });
      if (request.method === "turn/interrupt") {
        await new Promise((resolve) => setTimeout(resolve, 40));
        require("node:fs").writeFileSync(${JSON.stringify(interruptFile)}, request.params.turnId);
        reply({});
      }
      if (request.method === "turn/start") {
        reply({ turn: { id: "mock-turn" } });
        const token = process.env.ZORA_MCP_TOKEN;
        require("node:fs").writeFileSync(${JSON.stringify(tokenFile)}, token, { mode: 0o600 });
        notify("account/rateLimits/updated", { rateLimits: { primary: { usedPercent: 100, resetsAt: 1797951742 } } });
        if (request.params.input[0].text.endsWith("Native fixture")) {
          if (process.argv.includes("image_generation")) process.exit(31);
          notify("item/started", { item: { type: "imageGeneration", id: "native", status: "in_progress", revisedPrompt: "a cat" } });
          notify("item/completed", { item: { type: "imageGeneration", id: "native", status: "completed", revisedPrompt: "a cat", result: ${JSON.stringify(nativePng.toString("base64"))} } });
          notify("turn/completed", { turn: { status: "completed" } });
          return;
        }
        if (request.params.input[0].text.endsWith("Quota fixture")) {
          const text = request.params.input[0].text;
          if (!text.includes("<conversation_handoff_context>") || !text.includes("Poster")) process.exit(10);
          notify("turn/completed", { turn: { status: "failed", error: { codexErrorInfo: "usageLimitExceeded" } } });
          return;
        }
        const [inputText, ...images] = request.params.input;
        if (inputText.text.endsWith("Poster") && request.params.effort !== "persistent") process.exit(12);
        if (inputText.text.endsWith("Stop fixture")) {
          notify("item/agentMessage/delta", { itemId: "message", delta: "Ready to stop" });
          return;
        }
        const expectTexts = [
          '<input_images count="2">',
          'index="1" asset_id="fixture-one" mime_type="image/png" name="Front &amp; top"',
          'index="2" asset_id="fixture-two" mime_type="image/png" name="Back"',
          '<human_skill_mentions', 'slug="poster"', 'Call read_skill',
          '<human_image_model_mentions', 'id="fixture-image"',
          '<human_brand_kit_mentions', 'id="fixture-brand"', 'text_content="#fff"'
        ];
        if (!expectTexts.every((part) => inputText.text.includes(part)) || images.length !== 2 ||
            !images.every(({type,path}) => type === "localImage" && require("node:fs").existsSync(path))) process.exit(11);
        notify("item/reasoning/summaryTextDelta", { itemId: "reason", delta: "Check canvas" });
        const urlArg = process.argv.find((arg) => arg.startsWith("mcp_servers.zora_canvas_3.url="));
        const url = JSON.parse(urlArg.slice(urlArg.indexOf("=") + 1));
        if (url !== ${JSON.stringify(endpoint)}) process.exit(7);
        for (const name of ["inspect_canvas", "read_skill", "generate_image", "image_search"]) {
          const response = await fetch(url, { method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
            body: JSON.stringify({ jsonrpc: "2.0", id: name, method: "tools/call", params: { name, arguments: name === "read_skill" ? { slug: "poster" } : { prompt: "Poster" } } }) });
          const result = (await response.json()).result;
          if (!response.ok || !result || result.isError !== undefined) process.exit(8);
          if (name === "read_skill" && !result.content[0].text.includes("Poster skill instructions")) process.exit(12);
          notify("item/completed", { item: { type: "mcpToolCall", server: "zora_canvas_3", tool: name, id: name } });
        }
        const usage = { inputTokens: 10, outputTokens: 5, totalTokens: 15 };
        notify("thread/tokenUsage/updated", { tokenUsage: { last: usage, total: usage, modelContextWindow: 100 } });
        notify("item/agentMessage/delta", { itemId: "message", delta: "Finished" });
        notify("turn/completed", { turn: { status: "completed" } });
      }
    `,
    );
    const admin = createLocalClient(env);
    const user = await createLocalRequestAuthenticator().authenticate({
      headers: {},
    });
    if (!user) throw new Error("Local user unavailable");
    const createUserClient = createLocalClientFactory(env);
    const viewerService = createViewerService({ getAdminClient: () => admin });
    await viewerService.ensureViewer(user);
    const project = await createProjectService({
      createUserClient,
      viewerService,
      localStorageRoot: env.localStorageRoot,
    }).createProject(user, { name: "Codex mock" });
    const canvasId = project.primaryCanvas?.id;
    if (!canvasId) throw new Error("Canvas unavailable");
    const threadService = createThreadService({ createUserClient });
    const chat = createChatService({ createUserClient, threadService });
    await app.listen({ host: "127.0.0.1", port });
    expect(
      (
        await app.inject({
          method: "PUT",
          url: "/api/agent-runners/codex/config",
          payload: { enabled: true, binaryPath },
        })
      ).statusCode,
    ).toBe(200);

    const session = await chat.createSession(
      user,
      canvasId,
      "Codex mock session",
    );
    const png = await sharp({
      create: { width: 4, height: 4, channels: 3, background: "red" },
    })
      .png()
      .toBuffer();
    const url = `data:image/png;base64,${png.toString("base64")}`;
    const stream = async (prompt: string) => {
      await chat.createMessage(user, session.id, {
        role: "user",
        content: prompt,
      });
      const socket = new WebSocket(
        `ws://127.0.0.1:${port}/api/ws?connectionId=${session.id}-${sockets.length}`,
      );
      sockets.push(socket);
      return new Promise<Array<Record<string, unknown>>>((resolve, reject) => {
        const events: Array<Record<string, unknown>> = [];
        const timer = setTimeout(
          () => reject(new Error("Codex stream timed out")),
          8000,
        );
        socket.once("error", (error) => {
          clearTimeout(timer);
          reject(error);
        });
        socket.once("open", () =>
          socket.send(
            JSON.stringify({
              type: "command",
              action: "agent.run",
              payload: {
                agentEngine: "codex",
                sessionId: session.id,
                conversationId: canvasId,
                canvasId,
                prompt,
                ...(prompt === "Native fixture"
                  ? {
                      imageGenerationPreference: {
                        mode: "agent-native",
                        models: [],
                      },
                    }
                  : {}),
                ...(prompt === "Poster"
                  ? {
                      thinkingEffort: "persistent",
                      attachments: [
                        {
                          assetId: "fixture-one",
                          mimeType: "image/png",
                          name: "Front & top",
                          url,
                        },
                        {
                          assetId: "fixture-two",
                          mimeType: "image/png",
                          name: "Back",
                          url,
                        },
                      ],
                      mentions: [
                        {
                          mentionType: "skill",
                          id: "fixture-skill",
                          label: "Poster skill",
                          slug: "poster",
                        },
                        {
                          mentionType: "image-model",
                          id: "fixture-image",
                          label: "Fixture image",
                        },
                        {
                          mentionType: "brand-kit-asset",
                          assetType: "color",
                          id: "fixture-brand",
                          label: "White",
                          textContent: "#fff",
                        },
                      ],
                    }
                  : {}),
              },
            }),
          ),
        );
        socket.on("message", (raw) => {
          const message = JSON.parse(raw.toString());
          if (message.type !== "event") return;
          events.push(message.event);
          if (message.event.delta === "Ready to stop")
            socket.send(
              JSON.stringify({
                type: "command",
                action: "agent.cancel",
                payload: { runId: message.event.runId },
              }),
            );
          if (
            ["run.completed", "run.failed", "run.canceled"].includes(
              message.event.type,
            )
          ) {
            clearTimeout(timer);
            resolve(events);
          }
        });
      });
    };
    const events = await stream("Poster");
    expect(events[0]).toMatchObject({
      type: "run.started",
      sessionId: session.id,
      conversationId: canvasId,
    });
    expect(events.at(-1)).toMatchObject({
      type: "run.completed",
      usage: { totalTokens: 15 },
    });
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "thinking.delta" }),
        expect.objectContaining({
          type: "context.updated",
          status: expect.objectContaining({ tokens: 15, capacity: 100 }),
        }),
        expect.objectContaining({ type: "message.delta", delta: "Finished" }),
        expect.objectContaining({ type: "canvas.sync" }),
        expect.objectContaining({
          type: "tool.completed",
          toolName: "generate_image",
          artifacts: [expect.objectContaining({ type: "image" })],
          output: expect.objectContaining({
            generationDetails: expect.objectContaining({
              model: "fixture-image",
            }),
          }),
        }),
        expect.objectContaining({
          type: "tool.completed",
          toolName: "image_search",
        }),
      ]),
    );
    expect(
      events
        .filter(({ type }) => type === "tool.started")
        .map(({ toolName }) => toolName),
    ).toEqual([
      "inspect_canvas",
      "read_skill",
      "generate_image",
      "image_search",
    ]);
    const imageSearch = events.find(
      ({ type, toolName }) =>
        type === "tool.completed" && toolName === "image_search",
    );
    expect(
      imageSearchOutputSchema.parse(imageSearch?.output).images[0]?.proxyToken,
    ).toBe("fixture-proxy");
    const token = await readFile(tokenFile, "utf8");
    expect(
      (
        await fetch(endpoint, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
        })
      ).status,
    ).toBe(401);
    const nativeEvents = await stream("Native fixture");
    expect(nativeEvents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "tool.started",
          toolName: "generate_image",
          input: expect.objectContaining({ prompt: "a cat" }),
        }),
        expect.objectContaining({
          type: "tool.completed",
          toolName: "generate_image",
          output: expect.objectContaining({
            source: "Codex CLI",
            revisedPrompt: "a cat",
          }),
          artifacts: [
            expect.objectContaining({ type: "image", width: 4, height: 4 }),
          ],
        }),
        expect.objectContaining({ type: "canvas.sync" }),
      ]),
    );
    expect((await stream("Quota fixture")).at(-1)).toMatchObject({
      type: "run.failed",
      error: {
        code: "agent_runner_rate_limited",
        message: expect.stringContaining("切回 Zora 内置"),
      },
    });
    expect((await stream("Stop fixture")).at(-1)).toMatchObject({
      type: "run.canceled",
    });
    await expect(readFile(interruptFile, "utf8")).resolves.toBe("mock-turn");
  } finally {
    for (const socket of sockets) socket.terminate();
    await app.close();
    closeSqlite(root);
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
}, 25_000);
