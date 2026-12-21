import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AIMessage,
  AIMessageChunk,
  type BaseMessage,
  HumanMessage,
} from "@langchain/core/messages";
import { ChatGenerationChunk } from "@langchain/core/outputs";
import { FakeListChatModel } from "@langchain/core/utils/testing";
import { ChatGoogleGenerativeAI } from "@langchain/google-genai";
import { MemorySaver } from "@langchain/langgraph";
import { ChatOpenAIResponses } from "@langchain/openai";
import { StateBackend } from "deepagents";
import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createLoomicDeepAgent } from "../../../apps/server/src/agent/deep-agent.js";
import { createImageVision } from "../../../apps/server/src/agent/image-vision.js";
import { estimateRequestMessage } from "../../../apps/server/src/agent/token-estimator.js";
import { createImageGenerateTool } from "../../../apps/server/src/agent/tools/image-generate.js";
import { loadServerEnv } from "../../../apps/server/src/config/env.js";
import {
  clearProviders,
  registerImageProvider,
} from "../../../apps/server/src/generation/providers/registry.js";
import { thenableQuery } from "../helpers/mock-db.js";

type Row = Record<string, unknown>;
const storageRoots: string[] = [];
afterEach(async () => {
  clearProviders();
  await Promise.all(
    storageRoots
      .splice(0)
      .map((root) => rm(root, { recursive: true, force: true })),
  );
});

async function fixture(useLocalStorage = false) {
  const png = await sharp({
    create: { width: 64, height: 32, channels: 3, background: "#fc0000" },
  })
    .png()
    .toBuffer();
  const dataUri = `data:image/png;base64,${png.toString("base64")}`;
  const localStorageRoot = await mkdtemp(join(tmpdir(), "zora-vision-"));
  storageRoots.push(localStorageRoot);
  await mkdir(join(localStorageRoot, "project-assets/workspace-1"), {
    recursive: true,
  });
  await writeFile(
    join(localStorageRoot, "project-assets/workspace-1/canvas.png"),
    png,
  );
  const tables: Record<string, Row[]> = {
    chat_sessions: [{ id: "session-1", canvas_id: "canvas-1" }],
    canvases: [
      {
        id: "canvas-1",
        project_id: "project-1",
        updated_at: "2026-10-23T00:00:00Z",
        content: {
          format: "loomic-workflow",
          version: 1,
          nodes: [
            {
              id: "node-1",
              type: "image-input",
              position: { x: 0, y: 0 },
              width: 10,
              height: 5,
              data: { label: "红色海报", assetId: "canvas-image" },
            },
          ],
          edges: [],
          viewport: { x: 0, y: 0, zoom: 1 },
        },
      },
    ],
    projects: [{ id: "project-1", workspace_id: "workspace-1" }],
    workspaces: [{ id: "workspace-1", owner_user_id: "user-1" }],
    asset_objects: [
      {
        id: "canvas-image",
        workspace_id: "workspace-1",
        bucket: "project-assets",
        object_path: "workspace-1/canvas.png",
      },
      {
        id: "upload-1",
        workspace_id: "workspace-1",
        bucket: "project-assets",
        object_path: "workspace-1/upload.png",
      },
    ],
    chat_messages: [
      {
        id: "old",
        session_id: "session-1",
        role: "user",
        content: "原图",
        created_at: "2026-10-20T00:00:00Z",
        content_blocks: [
          {
            type: "image",
            source: "upload",
            assetId: "upload-1",
            url: "https://expired.example/image",
            name: "原始红色海报",
          },
        ],
      },
      {
        id: "new",
        session_id: "session-1",
        role: "assistant",
        content: "生成完成",
        created_at: "2026-10-22T00:00:00Z",
        content_blocks: [
          {
            type: "tool",
            toolName: "generate_image",
            artifacts: [
              {
                type: "image",
                title: "新的蓝色海报",
                url: dataUri,
                width: 64,
                height: 32,
              },
            ],
          },
        ],
      },
      {
        id: "foreign",
        session_id: "other-session",
        content: "Secret",
        created_at: "2026-10-23T00:00:00Z",
        content_blocks: [
          { type: "image", source: "upload", assetId: "secret", url: dataUri },
        ],
      },
    ],
  };
  const download = vi.fn(async () => ({
    data: new Blob([new Uint8Array(png)]),
    error: null,
  }));
  const queries: Array<{ table: string; filters: Array<[string, unknown]> }> =
    [];
  const client = {
    from(table: string) {
      const filters: Array<[string, unknown]> = [];
      const ordering: Array<[string, boolean]> = [];
      let start = 0;
      let end = Number.POSITIVE_INFINITY;
      queries.push({ table, filters });
      const get = () => {
        const rows = (tables[table] ?? []).filter((row) =>
          filters.every(([key, value]) => row[key] === value),
        );
        rows.sort((a, b) => {
          for (const [key, ascending] of ordering) {
            const result = String(a[key]).localeCompare(String(b[key]));
            if (result) return ascending ? result : -result;
          }
          return 0;
        });
        return rows.slice(start, end + 1);
      };
      const query = {
        select: vi.fn(() => query),
        eq: vi.fn((key, value) => {
          filters.push([key, value]);
          return query;
        }),
        order: vi.fn((key, options) => {
          ordering.push([key, options.ascending]);
          return query;
        }),
        range: vi.fn((from, to) => {
          start = from;
          end = to;
          return query;
        }),
        maybeSingle: vi.fn(async () => ({
          data: get()[0] ?? null,
          error: null,
        })),
        ...thenableQuery(() => ({ data: get(), error: null })),
      };
      return query;
    },
    storage: { from: vi.fn(() => ({ download })) },
  };
  const configurable = {
    access_token: "local",
    session_id: "session-1",
    canvas_id: "canvas-1",
    user_id: "user-1",
    checkpoint_ns: "tools:node",
  };
  const config = { configurable };
  const createUserClient = () => client as never;
  const vision = createImageVision({
    createUserClient,
    ...(useLocalStorage ? { localStorageRoot } : {}),
  });
  const list = (input = {}) =>
    vision.tools[0].invoke(input, config) as Promise<{
      images: Array<{ imageRef: string; name: string; source: string }>;
      nextCursor: string | null;
      error?: string;
    }>;
  const view = (imageRefs: string[]) =>
    vision.tools[1].invoke({ imageRefs }, config) as Promise<{
      images: Array<{
        status: string;
        previewWidth: number;
        previewHeight: number;
      }>;
      error?: string;
    }>;
  return {
    tables,
    env: loadServerEnv({ localStorageRoot }, {}),
    dataUri,
    png,
    download,
    queries,
    config,
    createUserClient,
    vision,
    list,
    view,
  };
}

it("finds a late image from its job after restart", async () => {
  const f = await fixture();
  const canvas = f.tables.canvases?.[0];
  assert(canvas);
  canvas.content = {
    format: "loomic-workflow",
    version: 1,
    nodes: [],
    edges: [],
    viewport: { x: 0, y: 0, zoom: 1 },
  };
  const tool = {
    toolName: "edit_image",
    toolCallId: "late-call",
    status: "completed",
    input: { prompt: "Late poster" },
    output: { jobId: "late-job", jobPending: true },
  };
  f.tables.chat_messages = [
    {
      id: "late",
      session_id: "session-1",
      role: "assistant",
      content: "",
      created_at: "2026-11-08T00:00:00Z",
      content_blocks: [{ type: "tool", ...tool }],
    },
  ];
  f.tables.background_jobs = [
    {
      id: "late-job",
      session_id: "session-1",
      job_type: "image_generation",
      status: "running",
      result: null,
    },
  ];
  expect((await f.list()).images).toEqual([]);
  const lateJob = f.tables.background_jobs[0];
  assert(lateJob);
  Object.assign(lateJob, {
    status: "succeeded",
    result: {
      asset_id: "upload-1",
      signed_url: "https://expired.example/image",
      mime_type: "image/png",
      width: 64,
      height: 32,
    },
  });
  f.tables.background_jobs.push({
    id: "foreign-job",
    session_id: "other-session",
    job_type: "image_generation",
    status: "succeeded",
    result: { asset_id: "secret" },
  });
  const restarted = createImageVision({
    createUserClient: f.createUserClient,
  });
  const result = (await restarted.tools[0].invoke({}, f.config)) as {
    images: Array<{ imageRef: string }>;
  };
  expect(result.images).toHaveLength(1);
  expect(result.images[0]?.imageRef).toBe("asset:upload-1");
  const viewed = (await restarted.tools[1].invoke(
    { imageRefs: ["asset:upload-1"] },
    f.config,
  )) as { images: Array<{ status: string }> };
  expect(viewed.images[0]?.status).toBe("viewed");
  expect(
    f.queries
      .filter((query) => query.table === "background_jobs")
      .every((query) =>
        query.filters.some(
          ([key, value]) => key === "session_id" && value === "session-1",
        ),
      ),
  ).toBe(true);
  expect(tool.output).toEqual({ jobId: "late-job", jobPending: true });
});

async function injectedMessages(
  vision: ReturnType<typeof createImageVision>,
  config: unknown,
  messages: BaseMessage[] = [],
) {
  const handler = vi.fn(async (request) => new AIMessage("Done"));
  const wrapModelCall = vision.middleware.wrapModelCall;
  assert(wrapModelCall);
  await wrapModelCall({ messages, runtime: config } as never, handler);
  const call = handler.mock.calls[0];
  assert(call);
  return call[0].messages as BaseMessage[];
}

describe("scoped historical image access", () => {
  it("reuses image dimensions when model calls recreate the same attachment blocks", async () => {
    const png = await sharp({
      create: { width: 321, height: 237, channels: 3, background: "#20a54d" },
    })
      .png()
      .toBuffer();
    const createUserClient = vi.fn(() => {
      throw new Error("Unexpected database access");
    });
    const vision = createImageVision({ createUserClient });
    const config = {
      configurable: {
        user_attachment_map: {
          upload: `data:image/png;base64,${png.toString("base64")}`,
        },
      },
    };
    const metadata = vi.spyOn(sharp.prototype, "metadata");
    try {
      const first = (await injectedMessages(vision, config)).at(-1);
      const second = (await injectedMessages(vision, config)).at(-1);
      assert(first && second);
      expect(first.content).not.toBe(second.content);
      expect(
        await estimateRequestMessage(first, {
          imageTokenCalculation: "gemini-tiles",
        }),
      ).toBe(
        await estimateRequestMessage(second, {
          imageTokenCalculation: "gemini-tiles",
        }),
      );
      expect(metadata).toHaveBeenCalledTimes(1);
      expect(createUserClient).not.toHaveBeenCalled();
    } finally {
      metadata.mockRestore();
      vision.dispose();
    }
  });

  it("finds uploads, generated artifacts and workflow nodes without exposing URLs or pixels", async () => {
    const f = await fixture();
    const result = await f.list();
    expect(result.images.map((image) => image.source)).toEqual([
      "generated",
      "upload",
      "canvas",
    ]);
    expect(result.images.map((image) => image.imageRef)).toContain(
      "asset:canvas-image",
    );
    expect(result.images).toEqual([
      expect.objectContaining({ conversationImageIndex: 2 }),
      expect.objectContaining({ conversationImageIndex: 1 }),
      expect.not.objectContaining({
        conversationImageIndex: expect.any(Number),
      }),
    ]);
    expect(
      result.images.some(
        (image) =>
          image.imageRef.includes("secret") ||
          image.imageRef.includes("deleted"),
      ),
    ).toBe(false);
    expect(JSON.stringify(result)).not.toMatch(/data:image|https:|assetId/);
    expect((await f.list({ query: "原始红色" })).images).toHaveLength(1);
    expect(
      f.queries.find((query) => query.table === "workspaces")?.filters,
    ).toContainEqual(["owner_user_id", "user-1"]);
  });

  it("paginates past the database row limit and survives a fresh run", async () => {
    const f = await fixture();
    f.tables.chat_messages = Array.from({ length: 105 }, (_, i) => ({
      id: `m${String(i).padStart(3, "0")}`,
      session_id: "session-1",
      role: "user",
      created_at: "2026-10-23T00:00:00Z",
      content_blocks: [
        {
          type: "image",
          source: "canvas-ref",
          assetId: `element-${i}`,
          url: f.dataUri,
          name: `Picture ${i}`,
        },
      ],
    }));
    f.tables.asset_objects?.push(
      ...Array.from({ length: 105 }, (_, i) => ({
        id: `element-${i}`,
        workspace_id: "workspace-1",
        bucket: "project-assets",
        object_path: "workspace-1/canvas.png",
      })),
    );
    const first = await f.list();
    expect(first.images).toHaveLength(20);
    expect(first.nextCursor).toBe("20");
    expect((await f.list({ cursor: "100" })).images).toHaveLength(6);
    const restarted = createImageVision({
      createUserClient: f.createUserClient,
    });
    const firstImage = first.images[0];
    assert(firstImage);
    const result = await restarted.tools[1].invoke(
      { imageRefs: [firstImage.imageRef] },
      f.config,
    );
    expect(result).toMatchObject({ images: [{ status: "viewed" }] });
  });

  it("uses stored files for expired URLs and resolves workflow and uploaded asset ids", async () => {
    const f = await fixture();
    const result = await f.view([
      "asset:upload-1",
      "asset:canvas-image",
      "asset:foreign",
    ]);
    expect(result.images.map((image) => image.status)).toEqual([
      "viewed",
      "viewed",
      "error",
    ]);
    expect(f.download).toHaveBeenCalledWith("workspace-1/upload.png");
    expect(
      await f.vision.resolveReference("asset:canvas-image", f.config),
    ).toBe(f.dataUri);
    expect(await f.view(["web:missing", "asset:upload-1"])).toMatchObject({
      images: [{ status: "error" }, { status: "viewed" }],
    });
    expect(JSON.stringify(result)).not.toContain("base64");
    f.tables.asset_objects = [];
    expect((await f.view(["asset:upload-1"])).error).toBeDefined();
  });

  it("does not expose another user, mismatched session/canvas or arbitrary URL/path", async () => {
    const f = await fixture();
    f.config.configurable.user_id = "other-user";
    expect((await f.list()).error).toMatch(/not permitted/);
    expect(f.queries.filter((q) => q.table === "chat_messages")).toHaveLength(
      0,
    );
    f.config.configurable.user_id = "user-1";
    f.config.configurable.canvas_id = "other-canvas";
    expect((await f.list()).error).toMatch(/session/);
    f.config.configurable.canvas_id = "canvas-1";
    const result = await f.view(["https://127.0.0.1/secret", "/etc/passwd"]);
    expect(result.images.every((image) => image.status === "error")).toBe(true);
    expect(f.download).not.toHaveBeenCalled();
  });

  it("reads workflow assets from storage and rejects another workspace's path", async () => {
    const f = await fixture();
    const asset = f.tables.asset_objects?.find(
      (row) => row.id === "canvas-image",
    );
    assert(asset);
    asset.object_path = "workspace-1/canvas-files/canvas-1/image.png";
    expect((await f.view(["asset:canvas-image"])).error).toBeUndefined();
    expect(f.download).toHaveBeenLastCalledWith(
      "workspace-1/canvas-files/canvas-1/image.png",
    );
    asset.object_path = "other-workspace/private.png";
    expect((await f.view(["asset:canvas-image"])).error).toBeDefined();
  });

  it("restores recorded image assets and rejects cyclic or unstored remote references", async () => {
    const f = await fixture();
    f.tables.assets = [
      {
        id: "legacy-asset",
        workspace_id: "workspace-1",
        url: "oss://project-assets/workspace-1/generated/legacy.png",
      },
    ];
    f.tables.chat_messages = [
      {
        id: "legacy",
        session_id: "session-1",
        role: "assistant",
        created_at: "2026-10-23T00:00:00Z",
        content_blocks: [
          {
            type: "tool",
            toolName: "generate_image",
            input: { prompt: "Legacy forest" },
            output: {
              assetId: "legacy-asset",
              imageUrl: "https://expired.example/legacy.png",
              title: "Legacy output",
            },
          },
        ],
      },
    ];
    const result = await f.list({ query: "forest" });
    expect(result.images).toHaveLength(1);
    expect((await f.view(["asset:legacy-asset"])).images[0]?.status).toBe(
      "viewed",
    );
    expect(f.download).toHaveBeenLastCalledWith(
      "workspace-1/generated/legacy.png",
    );
    const asset = f.tables.assets[0];
    assert(asset);
    asset.url = "oss://legacy-asset";
    expect((await f.view(["asset:legacy-asset"])).error).toBeDefined();
    f.tables.assets = [];
    const legacyMessage = f.tables.chat_messages[0];
    assert(legacyMessage);
    legacyMessage.content_blocks = [
      {
        type: "tool",
        toolName: "generate_image",
        output: { imageUrl: "https://127.0.0.1/secret", title: "Remote image" },
      },
    ];
    const remote = (await f.list()).images[0];
    assert(remote);
    expect((await f.view([remote.imageRef])).error).toBeDefined();
  });

  it("limits preview size without enlarging small images and keeps original bytes for generation", async () => {
    const f = await fixture();
    const big = await sharp({
      create: { width: 4096, height: 2048, channels: 3, background: "white" },
    })
      .png()
      .toBuffer();
    f.vision.rememberGenerated(f.config, {
      imageUrl: `data:image/png;base64,${big.toString("base64")}`,
    });
    const latest = (await f.list()).images[0];
    assert(latest);
    const result = await f.view([latest.imageRef, "asset:canvas-image"]);
    expect(result.images[0]).toMatchObject({
      previewWidth: 2048,
      previewHeight: 1024,
    });
    expect(result.images[1]).toMatchObject({
      previewWidth: 64,
      previewHeight: 32,
    });
    const original = await f.vision.resolveReference(latest.imageRef, f.config);
    expect(
      Buffer.from(original.slice(original.indexOf(",") + 1), "base64"),
    ).toEqual(big);
  });

  it("views a stored 8K PNG above 30 MiB and rejects files above 100 MiB", async () => {
    const f = await fixture(true);
    const imagePath = join(
      f.env.localStorageRoot,
      "project-assets/workspace-1/canvas.png",
    );
    const image = await sharp({
      create: { width: 8192, height: 8192, channels: 3, background: "white" },
    })
      .toColourspace("b-w")
      .png({ compressionLevel: 0 })
      .toBuffer();
    expect(image.length).toBeGreaterThan(30 * 1024 * 1024);
    expect(image.length).toBeLessThanOrEqual(100 * 1024 * 1024);
    await writeFile(imagePath, image);
    expect((await f.view(["asset:canvas-image"])).images).toMatchObject([
      { status: "viewed", previewWidth: 2048, previewHeight: 2048 },
    ]);

    await truncate(imagePath, 100 * 1024 * 1024 + 1);
    expect((await f.view(["asset:canvas-image"])).images).toMatchObject([
      { status: "error", error: "Image exceeds the 100 MB viewing limit." },
    ]);
    expect(f.download).not.toHaveBeenCalled();
  });

  it("injects request-only visual content, caps the cache at four, and isolates executions", async () => {
    const f = await fixture();
    const messages = [new HumanMessage("Compare the previous images")];
    expect(await injectedMessages(f.vision, f.config, messages)).toEqual(
      messages,
    );
    const refs = Array.from({ length: 5 }, (_, i) =>
      f.vision.rememberGenerated(f.config, {
        imageUrl: f.dataUri,
        title: `image-${i}`,
      }),
    );
    await f.view(refs.slice(0, 4));
    await f.view(refs.slice(4));
    f.config.configurable.checkpoint_ns = "model:next";
    const injected = await injectedMessages(f.vision, f.config, messages);
    const visual = injected.at(-1);
    assert(visual);
    const blocks = visual.content as Array<{
      type: string;
      text?: string;
    }>;
    expect(blocks.filter((block) => block.type === "image_url")).toHaveLength(
      4,
    );
    expect(JSON.stringify(blocks)).not.toContain(refs[0]);
    expect(JSON.stringify(messages)).not.toContain("data:image");
    f.config.configurable.checkpoint_ns = "tools:parent|model:subagent";
    expect(await injectedMessages(f.vision, f.config, messages)).toEqual(
      messages,
    );
    f.config.configurable.checkpoint_ns = "model:next";
    f.config.configurable.user_id = "another-user";
    expect(await injectedMessages(f.vision, f.config, messages)).toEqual(
      messages,
    );
    f.config.configurable.user_id = "user-1";
    f.vision.dispose();
    expect(await injectedMessages(f.vision, f.config, messages)).toEqual(
      messages,
    );
  });

  it.each([false, true])(
    "keeps four preview executions per context, including failed reads: %s",
    async (failLastRead) => {
      const f = await fixture();
      f.tables.chat_sessions?.push({
        id: "session-2",
        canvas_id: "canvas-1",
      });
      const otherContext = {
        configurable: { ...f.config.configurable, session_id: "session-2" },
      };
      await f.vision.tools[1].invoke(
        { imageRefs: ["asset:canvas-image"] },
        otherContext,
      );
      const executions = Array.from({ length: 5 }, (_, index) => ({
        configurable: {
          ...f.config.configurable,
          checkpoint_ns: `agent-${index}|tools:view`,
        },
      }));
      for (const [index, config] of executions.entries()) {
        await f.vision.tools[1].invoke(
          {
            imageRefs: [
              failLastRead && index === 4 ? "missing" : "asset:canvas-image",
            ],
          },
          config,
        );
      }
      expect(await injectedMessages(f.vision, executions[0])).toEqual([]);
      for (const config of executions.slice(1, failLastRead ? 4 : 5)) {
        expect(await injectedMessages(f.vision, config)).toHaveLength(1);
      }
      if (failLastRead) {
        expect(await injectedMessages(f.vision, executions[4])).toEqual([]);
      }
      expect(await injectedMessages(f.vision, otherContext)).toHaveLength(1);
    },
  );

  it("keeps the latest twenty generated images per context and clears all caches on dispose", async () => {
    const f = await fixture();
    const initialRefs = (await f.list()).images.map((image) => image.imageRef);
    f.tables.chat_sessions?.push({ id: "session-2", canvas_id: "canvas-1" });
    const otherContext = {
      configurable: { ...f.config.configurable, session_id: "session-2" },
    };
    const otherRef = f.vision.rememberGenerated(otherContext, {
      imageUrl: f.dataUri,
    });
    const refs = Array.from({ length: 30 }, () =>
      f.vision.rememberGenerated(f.config, { imageUrl: f.dataUri }),
    );
    expect((await f.list()).images.map((image) => image.imageRef)).toEqual(
      refs.slice(-20).reverse(),
    );
    await expect(
      f.vision.resolveReference(refs[0] ?? "", f.config),
    ).rejects.toThrow("unavailable");
    expect(await f.vision.resolveReference(otherRef, otherContext)).toBe(
      f.dataUri,
    );
    await f.view(refs.slice(-1));
    f.vision.dispose();
    expect(await injectedMessages(f.vision, f.config)).toEqual([]);
    expect((await f.list()).images.map((image) => image.imageRef)).toEqual(
      initialRefs,
    );
    await expect(
      f.vision.resolveReference(otherRef, otherContext),
    ).rejects.toThrow("unavailable");
  });

  it("lets generate_image immediately view and reuse a just-generated original", async () => {
    const f = await fixture();
    const submitImageJob = vi.fn(async () => ({
      jobId: "j1",
      imageUrl: f.dataUri,
      width: 64,
      height: 32,
    }));
    registerImageProvider({
      name: "fixture-image",
      models: [
        { id: "test-image:model", displayName: "Image", description: "Image" },
      ],
      generate: vi.fn(),
    });
    const generate = createImageGenerateTool({
      imageVision: f.vision,
      submitImageJob,
    });
    const result = (await generate.invoke(
      {
        title: "New result",
        prompt: "red poster",
      },
      f.config,
    )) as { imageRef: string };
    expect(result.imageRef).toMatch(/^generated:/);
    expect((await f.view([result.imageRef])).images[0]?.status).toBe("viewed");
    await generate.invoke(
      {
        title: "Edit",
        prompt: "add blue",
        inputImages: [result.imageRef],
      },
      f.config,
    );
    expect(submitImageJob).toHaveBeenLastCalledWith(
      expect.objectContaining({ inputImages: [f.dataUri] }),
      "auto_default_fallback",
    );
    const callCount = submitImageJob.mock.calls.length;
    expect(
      await generate.invoke(
        { title: "Edit", prompt: "edit", inputImages: ["canvas:foreign"] },
        f.config,
      ),
    ).toMatchObject({ error: "missing_input_images" });
    expect(submitImageJob).toHaveBeenCalledTimes(callCount);
  });
});

class VisionModel extends FakeListChatModel {
  readonly inputs: BaseMessage[][] = [];
  readonly toolNames: string[][] = [];
  private cursor = 0;
  constructor(private readonly replies: AIMessage[]) {
    super({ responses: ["unused"] });
  }
  override bindTools(tools: Parameters<FakeListChatModel["bindTools"]>[0]) {
    this.toolNames.push(tools.map((tool) => tool.name));
    return this.withConfig({});
  }
  override async _generate(messages: BaseMessage[]) {
    this.inputs.push(messages);
    const message = this.replies[this.cursor++] ?? new AIMessage("Done");
    return {
      generations: [
        {
          message,
          text: typeof message.content === "string" ? message.content : "",
        },
      ],
    };
  }
  override async *_streamResponseChunks(messages: BaseMessage[]) {
    const { generations } = await this._generate(messages);
    const generation = generations[0];
    assert(generation);
    const { message, text } = generation;
    yield new ChatGenerationChunk({
      message: new AIMessageChunk({
        content: message.content,
        ...(message.tool_calls ? { tool_calls: message.tool_calls } : {}),
      }),
      text,
    });
  }
}

describe("vision in the real agent graph", () => {
  it("keeps parallel subagent previews separate while both agents are active", async () => {
    const f = await fixture();
    let previewReady = () => {};
    let secondBranchReady = () => {};
    const waitForPreview = new Promise<void>((resolve) => {
      previewReady = resolve;
    });
    const waitForSecondBranch = new Promise<void>((resolve) => {
      secondBranchReady = resolve;
    });
    class ParallelModel extends VisionModel {
      constructor() {
        super([]);
      }
      override async _generate(messages: BaseMessage[]) {
        this.inputs.push(messages);
        const hasToolResult = messages.some(
          (message) => message.getType() === "tool",
        );
        let message: AIMessage;
        if (messages.some((m) => m.content === "VIEW branch-A")) {
          if (!hasToolResult) {
            message = new AIMessage({
              content: "",
              tool_calls: [
                {
                  id: "view-A",
                  name: "view_images",
                  args: { imageRefs: ["asset:canvas-image"] },
                },
              ],
            });
          } else {
            previewReady();
            await waitForSecondBranch;
            message = new AIMessage("Image analyzed");
          }
        } else if (messages.some((m) => m.content === "LIST branch-B")) {
          if (!hasToolResult) {
            await waitForPreview;
            message = new AIMessage({
              content: "",
              tool_calls: [{ id: "list-B", name: "list_images", args: {} }],
            });
          } else {
            secondBranchReady();
            message = new AIMessage("Images listed");
          }
        } else {
          message = hasToolResult
            ? new AIMessage("Done")
            : new AIMessage({
                content: "",
                tool_calls: [
                  {
                    id: "task-A",
                    name: "task",
                    args: {
                      description: "VIEW branch-A",
                      subagent_type: "general-purpose",
                    },
                  },
                  {
                    id: "task-B",
                    name: "task",
                    args: {
                      description: "LIST branch-B",
                      subagent_type: "general-purpose",
                    },
                  },
                ],
              });
        }
        return {
          generations: [
            {
              message,
              text: typeof message.content === "string" ? message.content : "",
            },
          ],
        };
      }
    }
    const model = new ParallelModel();
    const agent = createLoomicDeepAgent({
      model,
      createUserClient: f.createUserClient,
      env: f.env,
      backendResult: { factory: (runtime) => new StateBackend(runtime) },
    });
    for await (const _update of await agent.stream(
      { messages: [new HumanMessage("Parallel check")] },
      f.config,
    )) {
    }
    const a = model.inputs.filter((input) =>
      input.some((m) => m.content === "VIEW branch-A"),
    );
    const b = model.inputs.filter((input) =>
      input.some((m) => m.content === "LIST branch-B"),
    );
    expect(a).toHaveLength(2);
    expect(b).toHaveLength(2);
    expect(JSON.stringify(a[1])).toContain("data:image");
    expect(JSON.stringify(b)).not.toContain("data:image");
    agent.dispose?.();
  });

  it("shows current attachments only in the current request, without checkpointing their pixels", async () => {
    const f = await fixture();
    const model = new VisionModel([
      new AIMessage("看到了附件"),
      new AIMessage("继续"),
    ]);
    const checkpointer = new MemorySaver();
    const agent = createLoomicDeepAgent({
      model,
      checkpointer,
      createUserClient: f.createUserClient,
      env: f.env,
      backendResult: { factory: (runtime) => new StateBackend(runtime) },
    });
    const configurable = {
      ...f.config.configurable,
      checkpoint_ns: "",
      thread_id: "attachment-test",
    };
    for await (const _event of agent.streamEvents(
      {
        messages: [
          new HumanMessage(
            '<input_images><image index="1" asset_id="10" /><image index="2" asset_id="2" /></input_images>分析附件',
          ),
        ],
      },
      {
        configurable: {
          ...configurable,
          user_attachment_map: {
            "2": "data:image/png;base64,c2Vjb25k",
            "10": f.dataUri,
          },
          user_attachments: [
            { assetId: "10", dataUri: f.dataUri },
            { assetId: "2", dataUri: "data:image/png;base64,c2Vjb25k" },
          ],
        },
        version: "v2",
      },
    )) {
    }
    expect(JSON.stringify(model.inputs[0])).toContain(f.dataUri);
    expect(model.inputs[0]?.at(-1)?.content).toEqual([
      { type: "text", text: expect.stringContaining("Attached image #1 (10)") },
      { type: "image_url", image_url: { url: f.dataUri } },
      { type: "text", text: expect.stringContaining("Attached image #2 (2)") },
      {
        type: "image_url",
        image_url: { url: "data:image/png;base64,c2Vjb25k" },
      },
    ]);
    expect(
      JSON.stringify(await checkpointer.getTuple({ configurable })),
    ).not.toContain("base64");
    for await (const _event of agent.streamEvents(
      { messages: [new HumanMessage("继续")] },
      { configurable, version: "v2" },
    )) {
    }
    expect(JSON.stringify(model.inputs[1])).not.toContain("base64");
    agent.dispose?.();
  });

  it("shows the image to the main model but never checkpoints or streams the preview", async () => {
    const f = await fixture();
    const model = new VisionModel([
      new AIMessage({
        content: "",
        tool_calls: [
          {
            id: "v1",
            name: "view_images",
            args: { imageRefs: ["asset:canvas-image"] },
          },
        ],
      }),
      new AIMessage("I can see the red image"),
    ]);
    const checkpointer = new MemorySaver();
    const agent = createLoomicDeepAgent({
      model,
      checkpointer,
      createUserClient: f.createUserClient,
      env: f.env,
      backendResult: { factory: (runtime) => new StateBackend(runtime) },
    });
    const config = {
      configurable: {
        ...f.config.configurable,
        checkpoint_ns: "",
        thread_id: "vision-test",
      },
    };
    const events = [];
    for await (const event of agent.streamEvents(
      { messages: [new HumanMessage("分析画布上的图片")] },
      { ...config, version: "v2" },
    )) {
      if (event.event === "on_tool_end") events.push(event.data.output);
    }
    expect(JSON.stringify(model.inputs.at(-1))).toContain('"type":"image_url"');
    expect(model.toolNames.flat()).toContain("list_images");
    expect(model.toolNames.flat()).not.toContain("execute");
    const checkpoint = await checkpointer.getTuple(config);
    expect(JSON.stringify(checkpoint?.checkpoint.channel_values)).not.toContain(
      "data:image",
    );
    expect(JSON.stringify(events)).not.toContain("data:image");
    agent.dispose?.();
  });

  it("lets a general-purpose subagent see images without leaking its previews to the parent", async () => {
    const f = await fixture();
    const model = new VisionModel([
      new AIMessage({
        content: "",
        tool_calls: [
          {
            id: "task1",
            name: "task",
            args: {
              description: "Inspect asset:canvas-image",
              subagent_type: "general-purpose",
            },
          },
        ],
      }),
      new AIMessage({
        content: "",
        tool_calls: [
          {
            id: "view1",
            name: "view_images",
            args: { imageRefs: ["asset:canvas-image"] },
          },
        ],
      }),
      new AIMessage("The image is red"),
      new AIMessage("The analysis is ready"),
    ]);
    const agent = createLoomicDeepAgent({
      model,
      createUserClient: f.createUserClient,
      env: f.env,
      backendResult: { factory: (runtime) => new StateBackend(runtime) },
    });
    for await (const _update of await agent.stream(
      { messages: [new HumanMessage("Delegate image analysis")] },
      f.config,
    )) {
    }
    expect(model.inputs).toHaveLength(4);
    expect(JSON.stringify(model.inputs[2])).toContain('"type":"image_url"');
    expect(JSON.stringify(model.inputs[3])).not.toContain("data:image");
    agent.dispose?.();
  });
});

describe("provider vision payloads", () => {
  afterEach(() => vi.unstubAllGlobals());

  async function visualInput() {
    const f = await fixture();
    await f.view(["asset:canvas-image"]);
    f.config.configurable.checkpoint_ns = "model:next";
    return injectedMessages(f.vision, f.config, [
      new HumanMessage("What color is this image?"),
    ]);
  }

  it("sends input_image content through the installed OpenAI Responses adapter", async () => {
    const requests: Row[] = [];
    const model = new ChatOpenAIResponses({
      model: "gpt-test",
      apiKey: "test",
      maxRetries: 0,
      configuration: {
        fetch: async (_url, init) => {
          requests.push(JSON.parse(String(init?.body)));
          return new Response(
            JSON.stringify({
              id: "resp_test",
              object: "response",
              created_at: 0,
              status: "completed",
              output: [
                {
                  type: "message",
                  id: "msg_test",
                  role: "assistant",
                  status: "completed",
                  content: [
                    { type: "output_text", text: "red", annotations: [] },
                  ],
                },
              ],
            }),
            { headers: { "content-type": "application/json" } },
          );
        },
      },
    });
    await model.invoke(await visualInput());
    expect(requests).toHaveLength(1);
    expect(JSON.stringify(requests[0])).toContain('"type":"input_image"');
    expect(JSON.stringify(requests[0])).toContain("data:image/png;base64,");
  });

  it("sends inlineData through the installed Gemini adapter", async () => {
    const requests: Row[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, init) => {
        requests.push(JSON.parse(String(init?.body)));
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: { role: "model", parts: [{ text: "red" }] },
                finishReason: "STOP",
                index: 0,
              },
            ],
          }),
          { headers: { "content-type": "application/json" } },
        );
      }),
    );
    const model = new ChatGoogleGenerativeAI({
      model: "gemini-2.5-flash",
      apiKey: "test",
      maxRetries: 0,
    });
    await model.invoke(await visualInput());
    expect(requests).toHaveLength(1);
    const body = JSON.stringify(requests[0]);
    expect(body).toContain('"inlineData":{"data":');
    expect(body).toContain('"mimeType":"image/png"');
  });
});
