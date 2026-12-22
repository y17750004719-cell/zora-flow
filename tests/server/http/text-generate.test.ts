import { request as httpRequest } from "node:http";
import { AIMessage } from "@langchain/core/messages";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadServerEnv } from "../../../apps/server/src/config/env.js";
import type { ViewerService } from "../../../apps/server/src/features/bootstrap/ensure-user-foundation.js";
import { registerTextGenerateRoutes } from "../../../apps/server/src/http/text-generate.js";
import { createFastifyFixture } from "../helpers/fastify-fixture.js";

const { createModel, invoke, readAsset } = vi.hoisted(() => ({
  createModel: vi.fn(),
  invoke: vi.fn(),
  readAsset: vi.fn(),
}));
vi.mock("../../../apps/server/src/agent/deep-agent.js", () => ({
  createStreamingChatModel: createModel,
}));
vi.mock("../../../apps/server/src/features/jobs/image-erase.js", () => ({
  readImageToolAsset: readAsset,
}));

const model = "relay/chat:creative";
const assetId = "54a285ea-4ceb-41ae-8eea-36f49d1b8950";
const user = {
  id: "user-1",
  email: "test@example.com",
  accessToken: "token",
  userMetadata: {},
};
const fixture = createFastifyFixture();

function setup({ vision = true, authorized = true, gemini = false } = {}) {
  const app = fixture.open();
  const env = loadServerEnv(
    {
      agentModel: model,
      providerConnections: [
        {
          providerId: "relay",
          connectionId: "chat",
          protocol: gemini ? "gemini" : "chat-completions",
          enabled: true,
          apiKey: "test-key",
          baseUrl: "https://relay.example/v1",
          models: ["creative"],
          capabilities: ["chat"],
          modelRules: { creative: { supportsVision: vision } },
        },
      ],
    },
    {},
  );
  registerTextGenerateRoutes(app, {
    auth: { authenticate: async () => (authorized ? user : null) },
    env,
    createUserClient: vi.fn(),
    viewerService: {
      ensureViewer: async () =>
        ({ workspace: { id: "workspace-1" } }) as Awaited<
          ReturnType<ViewerService["ensureViewer"]>
        >,
    },
    settingsService: {
      getWorkspaceSettings: async () => ({ defaultModel: "obsolete" }),
    },
  });
  return {
    app,
    submit: (payload: object) =>
      app.inject({ method: "POST", url: "/api/generate/text", payload }),
  };
}

describe("POST /api/generate/text", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    createModel.mockReturnValue({ invoke });
    invoke.mockResolvedValue(
      new AIMessage({
        content: [
          { type: "reasoning", reasoning: "private" },
          { type: "text", text: "# 正文" },
        ],
      }),
    );
  });
  afterEach(fixture.close);

  it("conveys ordered context and returns only Markdown", async () => {
    const reply = await setup().submit({
      currentText: "old",
      instruction: "revise",
      upstreamTexts: [{ label: "Brief", text: "first" }, { text: "second" }],
    });
    expect(reply.statusCode).toBe(200);
    expect(reply.json()).toEqual({ text: "# 正文" });
    expect(createModel).toHaveBeenCalledWith(model, expect.any(Object), {
      maxRetries: 0,
    });
    expect(invoke.mock.calls[0]?.[0][1].content).toMatch(
      /Brief\]\nfirst[\s\S]*second[\s\S]*已有文本\]\nold[\s\S]*需求\]\nrevise/,
    );
    expect(invoke.mock.calls[0]?.[1].signal.aborted).toBe(false);
  });

  it("loads authorized images by ID, rescales them and supports an empty instruction", async () => {
    readAsset.mockResolvedValue(
      await sharp({
        create: { width: 2050, height: 12, channels: 3, background: "red" },
      })
        .png()
        .toBuffer(),
    );
    const { submit } = setup();
    const reply = await submit({
      inputImageAssetIds: [assetId],
      upstreamTexts: [{ label: "Brief", text: "use the reference" }],
    });
    expect(reply.statusCode).toBe(200);
    expect(readAsset).toHaveBeenCalledWith(
      undefined,
      expect.any(Object),
      assetId,
      { workspaceId: "workspace-1", userId: "user-1" },
    );
    const blocks = invoke.mock.calls[0]?.[0][1].content;
    expect(blocks[0].text).toContain("详细描述图片内容");
    expect(blocks[0].text).toContain("Brief]\nuse the reference");
    const encoded = blocks[1].image_url.url.split(",")[1];
    expect((await sharp(Buffer.from(encoded, "base64")).metadata()).width).toBe(
      2048,
    );
    readAsset.mockResolvedValueOnce(
      await sharp({
        create: {
          width: 12,
          height: 10,
          channels: 4,
          background: { r: 0, g: 0, b: 255, alpha: 0 },
        },
      })
        .png()
        .toBuffer(),
    );
    expect((await submit({ inputImageAssetIds: [assetId] })).statusCode).toBe(
      200,
    );
    const transparent = invoke.mock.calls[1]?.[0][1].content[1].image_url.url;
    const { data, info } = await sharp(
      Buffer.from(transparent.split(",")[1], "base64"),
    )
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect(info).toMatchObject({ width: 12, height: 10, channels: 3 });
    expect(data.every((channel) => channel >= 250)).toBe(true);
    readAsset.mockRejectedValueOnce(new Error("private disk path"));
    const rejected = await submit({ inputImageAssetIds: [assetId] });
    expect(rejected.statusCode).toBe(400);
    expect(rejected.body).not.toContain("private");
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it("validates authentication, input, budget, available models and vision support", async () => {
    expect(
      (await setup({ authorized: false }).submit({ instruction: "hello" }))
        .statusCode,
    ).toBe(401);
    const { submit } = setup({ vision: false });
    for (const payload of [
      {},
      { model: "disabled/chat:x", instruction: "hello" },
      { inputImageAssetIds: [assetId] },
      { inputImageAssetIds: ["bad-id"] },
      { inputImageAssetIds: Array(9).fill(assetId) },
      {
        currentText: "x".repeat(100_000),
        upstreamTexts: [
          { text: "x".repeat(50_000) },
          { text: "x".repeat(10_001) },
        ],
      },
    ]) {
      expect((await submit(payload)).statusCode).toBe(400);
    }
    expect(invoke).not.toHaveBeenCalled();
    expect(readAsset).not.toHaveBeenCalled();
    expect(
      (await submit({ upstreamTexts: [{ text: "example" }] })).statusCode,
    ).toBe(200);
    expect(invoke.mock.calls[0]?.[0][1].content).toContain("整理并润色");
  });

  it("accepts 100,000 characters per node and enforces the independent 160,000-character budget", async () => {
    const { submit } = setup();
    const maximum = "x".repeat(100_000);
    expect(
      (
        await submit({
          upstreamTexts: [{ text: maximum }],
          currentText: "y".repeat(60_000),
        })
      ).statusCode,
    ).toBe(200);
    expect(invoke.mock.calls[0]?.[0][1].content).toContain(maximum);
    expect((await submit({ currentText: maximum })).statusCode).toBe(200);
    for (const payload of [
      { upstreamTexts: [{ text: `${maximum}x` }] },
      { currentText: `${maximum}x` },
    ]) {
      const rejected = await submit(payload);
      expect(rejected.statusCode).toBe(400);
      expect(rejected.body).toContain("超出长度限制");
    }
    const overBudget = await submit({
      upstreamTexts: [{ label: "x", text: maximum }],
      currentText: "y".repeat(60_000),
    });
    expect(overBudget.statusCode).toBe(400);
    expect(overBudget.body).toContain("160,000");
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it("passes timeout abort to the model and responds with 504", async () => {
    const controller = new AbortController();
    const timeout = vi
      .spyOn(AbortSignal, "timeout")
      .mockReturnValue(controller.signal);
    try {
      invoke.mockImplementationOnce(
        (_messages, { signal }: { signal: AbortSignal }) => {
          controller.abort(new DOMException("timer expired", "TimeoutError"));
          signal.throwIfAborted();
        },
      );
      const reply = await setup().submit({ instruction: "generate" });
      expect(timeout).toHaveBeenCalledWith(120_000);
      expect(invoke.mock.calls[0]?.[1].signal.aborted).toBe(true);
      expect(reply.statusCode).toBe(504);
      expect(reply.body).toContain("文本生成超时");
    } finally {
      timeout.mockRestore();
    }
  });

  it("maps context overflow to 400 and an empty answer to 502", async () => {
    const { submit } = setup();
    invoke.mockRejectedValueOnce(
      Object.assign(new Error("private details"), {
        code: "context_length_exceeded",
      }),
    );
    const overflow = await submit({ instruction: "generate" });
    expect(overflow.statusCode).toBe(400);
    expect(overflow.body).toContain("内容超出模型上下文");
    expect(overflow.body).not.toContain("private details");
    invoke.mockResolvedValueOnce(new AIMessage("  \n"));
    const empty = await submit({ instruction: "generate" });
    expect(empty.statusCode).toBe(502);
    expect(empty.body).toContain("正文为空或过长");
  });

  it("aborts the model and removes the response listener when the client disconnects", async () => {
    const { app } = setup();
    let onInvoke!: (signal: AbortSignal) => void;
    const waiting = new Promise<AbortSignal>((resolve) => {
      onInvoke = resolve;
    });
    let onAbort!: () => void;
    const aborted = new Promise<void>((resolve) => {
      onAbort = resolve;
    });
    let response: import("node:http").ServerResponse | undefined;
    app.addHook("onRequest", async (_request, reply) => {
      response = reply.raw;
    });
    invoke.mockImplementationOnce(
      (_messages, { signal }: { signal: AbortSignal }) => {
        onInvoke(signal);
        return new Promise((_resolve, reject) => {
          signal.addEventListener(
            "abort",
            () => {
              onAbort();
              reject(signal.reason);
            },
            { once: true },
          );
        });
      },
    );
    const base = await app.listen({ host: "127.0.0.1", port: 0 });
    const client = httpRequest(`${base}/api/generate/text`, {
      method: "POST",
      headers: { "content-type": "application/json" },
    });
    client.on("error", () => undefined);
    try {
      client.end(JSON.stringify({ instruction: "generate" }));
      const signal = await waiting;
      expect(signal.aborted).toBe(false);
      expect(
        response?.listeners("close").map((listener) => listener.name),
      ).toContain("onClose");
      client.destroy();
      await aborted;
      expect(signal.aborted).toBe(true);
      expect(response?.destroyed).toBe(true);
      expect(
        response?.listeners("close").map((listener) => listener.name),
      ).not.toContain("onClose");
    } finally {
      client.destroy();
    }
  });

  it("reports cancellations and redacts provider errors", async () => {
    const { submit } = setup();
    invoke.mockRejectedValueOnce(
      new DOMException("private details", "AbortError"),
    );
    expect((await submit({ instruction: "hello" })).statusCode).toBe(499);
    invoke.mockRejectedValueOnce(new Error("API key or private URL"));
    const failed = await submit({ instruction: "hello" });
    expect(failed.statusCode).toBe(502);
    expect(failed.body).not.toContain("private");
  });
});

it("routes native Gemini canvas text through the normalized streaming model", async () => {
  const { createStreamingChatModel } = await vi.importActual<
    typeof import("../../../apps/server/src/agent/deep-agent.js")
  >("../../../apps/server/src/agent/deep-agent.js");
  createModel.mockImplementationOnce(createStreamingChatModel);
  const fetchMock = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(
      async () =>
        new Response(
          `data: ${JSON.stringify({ candidates: [{ content: { role: "model", parts: [{ text: "Fixture text" }] } }] })}\n\n`,
          { headers: { "content-type": "text/event-stream" } },
        ),
    );
  try {
    const { submit } = setup({ gemini: true });
    const result = await submit({
      instruction: "Summarize this",
      currentText: "Fixture",
    });
    expect(result.statusCode, result.body).toBe(200);
    expect(result.json()).toMatchObject({ text: "Fixture text" });
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain(
      "https://relay.example/v1beta/models/creative:",
    );
  } finally {
    fetchMock.mockRestore();
    await fixture.close();
  }
});
