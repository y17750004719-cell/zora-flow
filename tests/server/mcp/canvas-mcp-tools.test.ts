import { InMemoryStore } from "@langchain/langgraph-checkpoint";
import type { StreamEvent } from "@zora/shared";
import { tool } from "langchain";
import sharp from "sharp";
import { expect, it, vi } from "vitest";
import { z } from "zod/v4";
import { createImageGenerateTool } from "../../../apps/server/src/agent/tools/image-generate.js";
import type { createMainAgentTools } from "../../../apps/server/src/agent/tools/index.js";
import { loadServerEnv } from "../../../apps/server/src/config/env.js";
import {
  clearProviders,
  registerImageProvider,
} from "../../../apps/server/src/generation/providers/registry.js";
import { createCanvasMcpTools } from "../../../apps/server/src/mcp/canvas-mcp-tools.js";
import { structuredLogger } from "../../../apps/server/src/utils/structured-logger.js";

const { result, beforeInvoke, submit } = vi.hoisted(() => ({
  submit: vi.fn(async () => ({ jobId: "pending-job", pending: true })),
  beforeInvoke: vi.fn(),
  result: {
    generate_image: {
      imageRef: "asset:image",
      imageUrl: "/image.png",
      width: 4,
      height: 4,
      mimeType: "image/png",
      canvasNodeId: "node",
    },
  } as Record<string, Record<string, unknown>>,
}));
vi.mock("../../../apps/server/src/agent/tools/index.js", () => ({
  createMainAgentTools: (
    _backend: unknown,
    deps: Parameters<typeof createMainAgentTools>[1],
  ) =>
    [
      "inspect_canvas",
      "list_images",
      "view_images",
      "generate_image",
      "generate_video",
      "image_search",
      "link_preview",
      "project_search",
    ].map((name) =>
      name === "generate_image" &&
      deps.mediaPreferences?.imageGenerationPreference
        ? createImageGenerateTool({
            preference: deps.mediaPreferences.imageGenerationPreference,
            submitImageJob: submit,
          })
        : tool(
            async () => {
              beforeInvoke();
              return result[name] ?? { images: [{ proxyToken: "proxy" }] };
            },
            {
              name,
              schema: z.object({}).passthrough(),
            },
          ),
    ),
}));
vi.mock("../../../apps/server/src/agent/image-vision.js", () => ({
  contextKey: () => "context",
  createImageVision: () => ({
    dispose() {},
    clearPreviews() {},
    readPreviews: () => [{ dataUri: "data:image/png;base64,cG5n" }],
    async readImageBuffer() {
      return {
        buffer: await sharp({
          create: { width: 4, height: 4, channels: 3, background: "red" },
        })
          .png()
          .toBuffer(),
      };
    },
  }),
}));
vi.mock("../../../apps/server/src/agent/backends/index.js", () => ({
  createAgentBackend: () => ({ factory: vi.fn() }),
}));
vi.mock("../../../apps/server/src/agent/workspace-skills.js", () => ({
  loadWorkspaceSkills: async () => [
    {
      name: "poster",
      description: "Posters",
      content: "Skill",
      files: [{ path: "refs/layout.md", content: "Layout" }],
    },
  ],
}));

it("wraps all tools, returns native images and tracks generation lineage", async () => {
  const events: StreamEvent[] = [];
  const controller = new AbortController();
  const tools = await createCanvasMcpTools(
    {
      env: loadServerEnv({}, {}),
      createUserClient: vi.fn().mockReturnValue({}),
    },
    {
      runId: "run",
      prompt: "Poster",
      sessionId: "session",
      conversationId: "conversation",
      controller,
      consumed: false,
      expiresAt: 0,
      retainedForSocket: false,
      status: "running",
      canvasId: "canvas",
      accessToken: "local-token",
    },
    [],
    (event) => events.push(event),
    () => "2026-12-22T00:00:00.000Z",
  );
  try {
    expect(tools.list).toHaveLength(11);
    for (const { name } of tools.list) {
      const response = await tools.call(
        name,
        name === "read_skill"
          ? { slug: "poster", path: "refs/layout.md" }
          : { prompt: "Poster" },
      );
      expect(response.isError).toBeUndefined();
      if (name === "view_images" || name === "generate_image") {
        expect(response.content[1]).toMatchObject({
          type: "image",
          mimeType: "image/png",
        });
      }
      if (name === "image_search" || name === "link_preview") {
        expect(response.content[0]).toMatchObject({
          text: expect.stringContaining('"proxyToken":"proxy"'),
        });
      }
    }
    expect(events).toContainEqual(
      expect.objectContaining({ type: "canvas.sync" }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "tool.completed",
        toolName: "generate_image",
        artifacts: [expect.objectContaining({ type: "image" })],
      }),
    );
    const generationDetails = {
      version: 1,
      medium: "image",
      preferenceMode: "manual",
      modelSource: "manual_preference",
      model: "fixture-image",
      submission: "queued",
      selected: { aspectRatio: "1:1" },
      effective: { aspectRatio: "1:1" },
      task: { inputImageCount: 1, hasInputVideo: false },
    };
    result.generate_image = {
      jobPending: true,
      jobId: "job",
      generationDetails,
    };
    const pending = await tools.call("generate_image", {
      prompt: "Update",
      inputImages: ["asset:image"],
    });
    expect(pending.content).toHaveLength(1);
    expect(pending.content[0]).toMatchObject({
      text: expect.stringContaining('"ledgerRev":2'),
    });
    expect(events.at(-1)).toMatchObject({
      type: "tool.completed",
      output: { jobPending: true, jobId: "job", generationDetails },
    });
    for (const path of [
      "../layout.md",
      "/etc/passwd",
      "refs/../layout.md",
      "refs\\layout.md",
    ]) {
      expect(
        await tools.call("read_skill", { slug: "poster", path }),
      ).toMatchObject({ isError: true });
    }
    const warn = vi
      .spyOn(structuredLogger, "warn")
      .mockImplementation(() => {});
    try {
      beforeInvoke.mockImplementationOnce(() => controller.abort());
      await expect(tools.call("inspect_canvas", {})).rejects.toMatchObject({
        name: "AbortError",
      });
      expect(events.at(-1)).toMatchObject({
        type: "tool.started",
        toolName: "inspect_canvas",
      });
      expect(warn).not.toHaveBeenCalledWith(
        "mcp_tool_call_failed",
        expect.anything(),
      );
    } finally {
      warn.mockRestore();
    }
  } finally {
    await tools.dispose();
  }
});

it("bridges the real manual image schema, saved params, overrides and failure summary", async () => {
  const model = "openai/locked:gpt-image-1";
  registerImageProvider({
    name: "openai/locked",
    models: [
      {
        id: model,
        displayName: "Locked GPT Image",
        description: "Fixture",
        imageCapabilities: {
          inputModes: ["text-to-image"],
          maxOutputs: 1,
          outputFormats: ["jpg", "png"],
          backgrounds: ["transparent"],
          qualities: [],
          resolutions: [],
        },
      },
    ],
    generate: vi.fn(),
  });
  submit.mockClear();
  const params = { outputFormat: "jpg" as const, aspectRatio: "auto" };
  const tools = await createCanvasMcpTools(
    {
      env: loadServerEnv({}, {}),
      createUserClient: vi.fn().mockReturnValue({}),
    },
    {
      runId: "manual-run",
      prompt: "Poster",
      sessionId: "session",
      conversationId: "conversation",
      controller: new AbortController(),
      consumed: false,
      expiresAt: 0,
      retainedForSocket: false,
      status: "running",
      imageGenerationPreference: { mode: "manual", models: [model], params },
    },
    [],
    () => {},
    () => "2026-12-24T00:00:00.000Z",
  );
  try {
    const models = await tools.call("list_image_models", {});
    const listing = models.content[0];
    if (listing?.type !== "text") throw new Error("Missing model listing");
    expect(JSON.parse(listing.text)).toMatchObject({
      preferences: { image: { mode: "manual", models: [model], params } },
    });
    const schema = tools.list.find(
      ({ name }) => name === "generate_image",
    )?.inputSchema;
    expect(schema).toHaveProperty("properties.background");
    expect(schema).toHaveProperty("properties.outputFormat");
    expect(schema).not.toHaveProperty("properties.model");
    const input = {
      title: "Poster",
      prompt: "A poster",
      background: "transparent",
    };
    expect((await tools.call("generate_image", input)).isError).toBeUndefined();
    expect(submit).toHaveBeenCalledWith(
      expect.objectContaining({
        model,
        background: "transparent",
        outputFormat: "png",
      }),
      "manual_preference",
    );
    const failed = await tools.call("generate_image", {
      ...input,
      resolution: "4k",
    });
    expect(failed).toMatchObject({
      isError: true,
      content: [
        expect.objectContaining({
          text: expect.stringMatching(
            /unsupported_option.*summary.*锁定模型 Locked GPT Image.*不会自动切换模型.*设置偏好/,
          ),
        }),
      ],
    });
    expect(submit).toHaveBeenCalledTimes(1);
    expect(params.outputFormat).toBe("jpg");
  } finally {
    await tools.dispose();
    clearProviders();
  }
});

it("shrinks active originalRefs when MCP generate_image submits a proper non-generated subset", async () => {
  const store = new InMemoryStore();
  let call = 0;
  const localResult = result.generate_image ?? {};
  const tools = await createCanvasMcpTools(
    {
      env: loadServerEnv({}, {}),
      agentPersistenceService: {
        getPersistence: async () => ({ store }),
      } as never,
      createUserClient: vi.fn().mockReturnValue({}),
    },
    {
      runId: "ledger-run",
      prompt: "Poster",
      sessionId: "session-ledger",
      threadId: "thread-ledger",
      conversationId: "conversation",
      controller: new AbortController(),
      consumed: false,
      expiresAt: 0,
      retainedForSocket: false,
      status: "running",
      canvasId: "canvas",
      accessToken: "local-token",
    },
    [],
    () => {},
    () => "2026-12-22T00:00:00.000Z",
  );
  try {
    for (const refs of [
      ["asset:a", "asset:b", "asset:c"],
      ["asset:a", "asset:a", "asset:a"],
    ]) {
      call++;
      result.generate_image = {
        imageRef: `asset:out${call}`,
        assetId: `out${call}`,
        imageUrl: "/image.png",
      };
      await tools.call("generate_image", {
        title: "Poster",
        prompt: `run ${call}`,
        inputImages: refs,
      });
    }
    const saved = await store.get(
      ["threads", "thread-ledger", "creative-ledger"],
      "v1",
    );
    expect(saved?.value).toMatchObject({
      tasks: [{ originalRefs: [{ imageRef: "asset:a" }] }],
    });
  } finally {
    result.generate_image = localResult;
    await tools.dispose();
  }
});

it("exposes ask_user and emits a paired lifecycle after the answer", async () => {
  const { PendingQuestionRegistry } = await import(
    "../../../apps/server/src/agent/pending-question-registry.js"
  );
  const pendingQuestions = new PendingQuestionRegistry();
  const events: StreamEvent[] = [];
  const controller = new AbortController();
  const tools = await createCanvasMcpTools(
    { env: loadServerEnv({}, {}), pendingQuestions },
    {
      runId: "run",
      sessionId: "session",
      canvasId: "canvas",
      userId: "user",
      conversationId: "conversation",
      prompt: "test",
      agentEngine: "codex",
      consumed: true,
      controller,
      expiresAt: Date.now() + 1000,
      retainedForSocket: false,
      status: "running",
    },
    [],
    (event) => events.push(event),
    () => new Date().toISOString(),
  );
  try {
    expect(tools.list.map((item) => item.name)).toContain("ask_user");
    const call = tools.call("ask_user", {
      questions: [{ id: "q", question: "Which?", options: [{ label: "A" }] }],
    });
    await vi.waitFor(() =>
      expect(
        pendingQuestions.listPendingForSession("user", "session"),
      ).toHaveLength(1),
    );
    const request = pendingQuestions.listPendingForSession(
      "user",
      "session",
    )[0];
    expect(
      pendingQuestions.resolveAnswer({
        userId: "user",
        sessionId: "session",
        runId: "run",
        questionId: request?.questionId ?? "",
        action: "submit",
        answers: [{ questionId: "q", selectedLabels: ["A"] }],
      }),
    ).toBe("ok");
    expect((await call).isError).toBeUndefined();
    expect(events.map((event) => event.type)).toEqual([
      "tool.started",
      "user_question.requested",
      "user_question.resolved",
      "tool.completed",
    ]);
  } finally {
    pendingQuestions.dispose();
    await tools.dispose();
  }
});
