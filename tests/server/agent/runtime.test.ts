import { AIMessageChunk } from "@langchain/core/messages";
import { InMemoryStore, MemorySaver } from "@langchain/langgraph-checkpoint";
import type { RunCreateRequest } from "@zora/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { LoomicAgent } from "../../../apps/server/src/agent/deep-agent.js";
import {
  buildAttachmentDataMap,
  buildUserMessage,
  createAgentRunService,
} from "../../../apps/server/src/agent/runtime.js";
import * as workspaceSkillsModule from "../../../apps/server/src/agent/workspace-skills.js";
import { loadServerEnv } from "../../../apps/server/src/config/env.js";
import { structuredLogger } from "../../../apps/server/src/utils/structured-logger.js";

vi.mock("../../../apps/server/src/agent/backends/index.js", () => ({
  createAgentBackend: vi.fn(() => ({ factory: vi.fn() })),
}));

vi.mock("../../../apps/server/src/ws/logger.js", () => ({
  createPipelineLogger: () => ({ lap: vi.fn() }),
}));

const fixedNow = () => "2026-10-18T00:00:00.000Z";
const baseInput: RunCreateRequest = {
  conversationId: "conversation-1",
  prompt: "Create a poster",
  sessionId: "session-1",
};
type TestStreamEvents = (
  input: unknown,
  options: unknown,
) => AsyncIterable<unknown>;

async function collect(stream: AsyncIterable<unknown>) {
  const events: unknown[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

function createService(streamEvents: TestStreamEvents, extra = {}) {
  const agent = {
    stream: vi.fn(),
    streamEvents: streamEvents as unknown as LoomicAgent["streamEvents"],
  } as unknown as LoomicAgent;

  return {
    agent,
    service: createAgentRunService({
      agentFactory: () => agent,
      env: loadServerEnv({}, {}),
      now: fixedNow,
      runIdFactory: () => "run-1",
      ...extra,
    }),
  };
}

describe("agent runtime", () => {
  beforeEach(() => vi.clearAllMocks());

  it("expires unconsumed inputs and bounds cancellation records", async () => {
    vi.useFakeTimers();
    let sequence = 0;
    const { service } = createService(async function* () {}, {
      runIdFactory: () => `run-${++sequence}`,
    });
    try {
      const runs = Array.from(
        { length: 1_000 },
        () => service.createRun(baseInput).runId,
      );
      for (const id of runs) service.cancelRun(id);
      expect(runs.filter((id) => service.hasRun(id))).toHaveLength(0);
      expect(service.cancelRun("run-1")).toBeNull();
      expect(service.cancelRun("run-1000")).toEqual({
        runId: "run-1000",
        status: "canceled",
      });
      expect(await collect(service.streamRun("run-1000"))).toEqual([
        expect.objectContaining({ type: "run.canceled" }),
      ]);
      const accepted = service.createRun(baseInput, {
        retainedForSocket: true,
      });
      service.cancelRun(accepted.runId);
      expect(service.hasRun(accepted.runId)).toBe(true);
      expect(await collect(service.streamRun(accepted.runId))).toEqual([
        expect.objectContaining({ type: "run.canceled" }),
      ]);
      expect(service.hasRun(accepted.runId)).toBe(false);
      const unused = service.createRun(baseInput);
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect(service.hasRun(unused.runId)).toBe(false);
      await expect(collect(service.streamRun(unused.runId))).rejects.toThrow(
        "Run not found",
      );
    } finally {
      service.dispose();
      vi.useRealTimers();
    }
  });

  it("releases the full record when the consumer ends the stream early", async () => {
    const { service } = createService(async function* () {});
    try {
      const { runId } = service.createRun(baseInput);
      const stream = service.streamRun(runId);
      await stream.next();
      await stream.return(undefined);
      expect(service.hasRun(runId)).toBe(false);
    } finally {
      service.dispose();
    }
  });

  it("builds escaped prompt metadata and attachment data URIs", () => {
    expect(
      buildUserMessage("Make it", [
        {
          assetId: 'asset"<&',
          mimeType: "image/png",
          name: "reference<&.png",
          url: "https://example.com/reference.png",
        },
      ]).text,
    ).toContain(
      '<image index="1" asset_id="asset&quot;&lt;&amp;" mime_type="image/png" name="reference&lt;&amp;.png" />',
    );

    expect(
      buildAttachmentDataMap([
        { assetId: "asset-1", base64: "aGVsbG8=", mimeType: "image/png" },
      ]),
    ).toEqual({ "asset-1": "data:image/png;base64,aGVsbG8=" });

    const enriched = buildUserMessage(
      "Use the references",
      [],
      [
        { mentionType: "image-model", id: "image-model", label: "Image" },
        {
          assetType: "color",
          id: "brand-asset",
          label: "Primary",
          mentionType: "brand-kit-asset",
          textContent: "#fff",
        },
        {
          id: "skill-1",
          label: "Design",
          mentionType: "skill",
          slug: "design",
        },
      ],
    ).text;
    expect(enriched).toContain("human_image_model_mentions");
    expect(enriched).toContain("human_brand_kit_mentions");
    expect(enriched).toContain("human_skill_mentions");
    expect(enriched).not.toContain("human_video_generation_preference");
  });

  it("creates a run and streams a single completed response with its auth context", async () => {
    const streamEvents = vi.fn((_input: unknown, _options: unknown) =>
      (async function* () {
        yield {
          data: {
            chunk: new AIMessageChunk({ content: "Done", id: "message-1" }),
          },
          event: "on_chat_model_stream",
        };
      })(),
    );
    const createMediaTasks = vi.fn(() => ({}));
    const { service, agent } = createService(streamEvents, {
      createMediaTasks,
    });
    const dispose = vi.fn();
    agent.dispose = dispose;
    const imageGenerationPreference = {
      mode: "manual" as const,
      models: ["image"],
      params: { resolution: "2k" },
    };
    const videoGenerationPreference = {
      mode: "manual" as const,
      models: ["video"],
      params: { duration: 8 },
    };
    const response = service.createRun(
      {
        ...baseInput,
        canvasVisibleBounds: { x: 400, y: 200, width: 900, height: 700 },
        imageGenerationPreference,
        videoGenerationPreference,
      },
      {
        accessToken: "secret-token",
        model: "provider:model",
        userId: "user-1",
      },
    );

    expect(response).toEqual({
      conversationId: baseInput.conversationId,
      runId: "run-1",
      sessionId: baseInput.sessionId,
      status: "accepted",
    });
    expect(service.hasRun(response.runId)).toBe(true);

    const events = await collect(service.streamRun(response.runId));
    expect(events.map((event) => (event as { type: string }).type)).toEqual([
      "run.started",
      "message.delta",
      "run.completed",
    ]);
    expect(streamEvents.mock.calls[0]?.[1]).toMatchObject({
      configurable: {
        access_token: "secret-token",
        imageGenerationPreference,
        videoGenerationPreference,
        session_id: "session-1",
        user_id: "user-1",
      },
      signal: expect.any(AbortSignal),
      version: "v2",
    });
    expect(createMediaTasks).toHaveBeenCalledWith(
      expect.objectContaining({
        imageGenerationPreference,
        videoGenerationPreference,
        canvasVisibleBounds: { x: 400, y: 200, width: 900, height: 700 },
      }),
    );
    expect(streamEvents.mock.calls[0]?.[1]).not.toHaveProperty(
      "configurable.canvasVisibleBounds",
    );
    expect(service.hasRun(response.runId)).toBe(false);
    expect(await collect(service.streamRun(response.runId))).toEqual([]);
    expect(dispose).toHaveBeenCalledOnce();
  });

  it("turns stream exceptions into a client-safe failure event", async () => {
    const streamEvents = vi.fn((_input: unknown, _options: unknown) =>
      (async function* () {
        yield await Promise.reject(new Error("private upstream credential"));
      })(),
    );
    const { service } = createService(streamEvents);
    const { runId } = service.createRun(baseInput);

    const events = await collect(service.streamRun(runId));
    const failure = events.at(-1) as {
      error: { message: string };
      type: string;
    };
    expect(failure.type).toBe("run.failed");
    expect(failure.error.message).not.toContain("private upstream credential");
  });

  it("keeps timeout diagnostics in the failure event and persisted run", async () => {
    const updateRun = vi.fn(async () => {});
    const { service } = createService(
      () =>
        (async function* () {
          yield Promise.reject(
            new TypeError("fetch failed", { cause: { code: "ETIMEDOUT" } }),
          );
        })(),
      {
        agentPersistenceService: {
          getPersistence: async () => ({
            checkpointer: new MemorySaver(),
            store: new InMemoryStore(),
          }),
        },
        agentRunMetadataService: { updateRun },
      },
    );
    const { runId } = service.createRun(baseInput, { threadId: "thread-1" });
    expect((await collect(service.streamRun(runId))).at(-1)).toMatchObject({
      type: "run.failed",
      error: { code: "run_failed", details: { errorCode: "timeout" } },
    });
    expect(updateRun).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: "failed", errorCode: "timeout" }),
    );
  });

  it("stores skill documents and supporting files in one batch before starting the agent", async () => {
    vi.spyOn(
      workspaceSkillsModule,
      "loadWorkspaceSkills",
    ).mockResolvedValueOnce([
      {
        name: "demo",
        description: "Demo",
        path: "/workspace-skills/demo/SKILL.md",
        content: "# Demo\nInstructions",
        files: [{ path: "scripts/run.py", content: "print(1)" }],
      },
    ]);
    const store = new InMemoryStore();
    const batch = vi.spyOn(store, "batch");
    const put = vi.spyOn(store, "put");
    const { service } = createService(() => (async function* () {})(), {
      createUserClient: vi.fn(),
      agentPersistenceService: {
        getPersistence: async () => ({
          checkpointer: new MemorySaver(),
          store,
        }),
      },
    });
    const { runId } = service.createRun(
      { ...baseInput, canvasId: "canvas-1" },
      { accessToken: "token", userId: "user-1", threadId: "thread-1" },
    );
    const events = await collect(service.streamRun(runId));
    expect(events.at(-1)).toMatchObject({ type: "run.completed" });
    expect(put).not.toHaveBeenCalled();
    expect(batch).toHaveBeenCalledExactlyOnceWith([
      {
        namespace: ["projects", "canvas-1", "workspace-skills"],
        key: "/demo/SKILL.md",
        value: {
          content: ["# Demo", "Instructions"],
          created_at: expect.any(String),
          modified_at: expect.any(String),
        },
      },
      {
        namespace: ["projects", "canvas-1", "workspace-skills"],
        key: "/demo/scripts/run.py",
        value: {
          content: ["print(1)"],
          created_at: expect.any(String),
          modified_at: expect.any(String),
        },
      },
    ]);
    expect(
      (
        await store.get(
          ["projects", "canvas-1", "workspace-skills"],
          "/demo/SKILL.md",
        )
      )?.value.content,
    ).toEqual(["# Demo", "Instructions"]);
  });

  it("cancels an active stream and returns null for unknown runs", async () => {
    const streamEvents = vi.fn((_input: unknown, _options: unknown) =>
      (async function* () {
        yield {
          data: {
            chunk: new AIMessageChunk({ content: "Working", id: "message-1" }),
          },
          event: "on_chat_model_stream",
        };
      })(),
    );
    const { service } = createService(streamEvents, { eventDelayMs: 1000 });
    const { runId } = service.createRun(baseInput);
    const stream = service.streamRun(runId);

    expect((await stream.next()).value).toMatchObject({ type: "run.started" });
    expect(service.cancelRun("missing")).toBeNull();
    expect(service.cancelRun(runId)).toEqual({ runId, status: "canceled" });
    expect((await stream.next()).value).toMatchObject({ type: "run.canceled" });
  });

  it("keeps attachment pixels in request configuration and out of persisted messages", async () => {
    const streamEvents = vi.fn((_input: unknown, _options: unknown) =>
      (async function* () {
        yield {
          data: { chunk: new AIMessageChunk({ content: "Done", id: "m-1" }) },
          event: "on_chat_model_stream",
        };
      })(),
    );
    const query = {
      eq: vi.fn(() => query),
      limit: vi.fn(() => query),
      maybeSingle: vi.fn(async () => ({ data: null, error: null })),
      select: vi.fn(() => query),
      single: vi.fn(async () => ({ data: null, error: null })),
    };
    const createUserClient = vi.fn(
      () => ({ from: vi.fn(() => query) }) as never,
    );
    const { service, agent } = createService(streamEvents, {
      createUserClient,
      viewerService: {
        ensureViewer: vi.fn(async () => ({
          workspace: { id: "workspace-1" },
        })),
      },
    });
    const { runId } = service.createRun(
      {
        ...baseInput,
        accessToken: "token",
        attachments: [
          {
            assetId: "asset-1",
            mimeType: "image/png",
            name: "reference",
            url: "data:image/png;base64,aGVsbG8=",
          },
        ],
        canvasId: "canvas-1",
      },
      { accessToken: "token", userId: "user-1" },
    );

    const events = await collect(service.streamRun(runId));
    expect(events.at(-1)).toMatchObject({ type: "run.completed" });
    expect(agent.streamEvents).toHaveBeenCalledWith(
      expect.objectContaining({ messages: expect.any(Array) }),
      expect.objectContaining({
        configurable: expect.objectContaining({
          user_attachment_map: { "asset-1": "data:image/png;base64,aGVsbG8=" },
        }),
      }),
    );
    expect(JSON.stringify(streamEvents.mock.calls[0]?.[0])).not.toContain(
      "base64",
    );
    expect(JSON.stringify(streamEvents.mock.calls[0]?.[0])).toContain(
      "asset-1",
    );
  });

  it.each([
    { source: "data URI", mime: "IMAGE/PNG", corrected: true },
    { source: "HTTP response", mime: "image/png", corrected: true },
    { source: "data URI", mime: "IMAGE/JPEG", corrected: false },
    {
      source: "HTTP response",
      mime: "IMAGE/JPEG; charset=binary",
      corrected: false,
    },
    {
      source: "HTTP response",
      mime: "application/octet-stream",
      corrected: false,
    },
  ])(
    "uses detected JPEG MIME for $source attachments declared as $mime",
    async ({ source, mime, corrected }) => {
      const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0x00]);
      const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
        new Response(jpeg, {
          headers: { "content-type": "image/png; charset=utf-8" },
        }),
      );
      const warn = vi
        .spyOn(structuredLogger, "warn")
        .mockImplementation(() => {});
      try {
        const streamEvents = vi.fn((_input: unknown, _options: unknown) =>
          (async function* () {})(),
        );
        const { service } = createService(streamEvents);
        const attachmentUrl =
          source === "data URI"
            ? `data:${mime};base64,${jpeg.toString("base64")}`
            : "https://images.example/reference.jpg";
        const { runId } = service.createRun({
          ...baseInput,
          attachments: [
            {
              assetId: "jpeg-asset",
              mimeType: source === "data URI" ? "image/png" : mime,
              url: attachmentUrl,
            },
          ],
        });

        await collect(service.streamRun(runId));
        expect(streamEvents.mock.calls[0]?.[0]).toMatchObject({
          messages: [
            expect.objectContaining({
              content: expect.stringContaining('mime_type="image/jpeg"'),
            }),
          ],
        });
        expect(streamEvents.mock.calls[0]?.[1]).toMatchObject({
          configurable: {
            user_attachment_map: {
              "jpeg-asset": `data:image/jpeg;base64,${jpeg.toString("base64")}`,
            },
          },
        });
        if (source === "data URI") expect(fetchMock).not.toHaveBeenCalled();
        else expect(fetchMock).toHaveBeenCalledOnce();
        expect(
          warn.mock.calls.filter(
            ([event]) => event === "agent_attachment_mime_corrected",
          ),
        ).toEqual(
          corrected
            ? [
                [
                  "agent_attachment_mime_corrected",
                  {
                    assetId: "jpeg-asset",
                    declaredMimeType: "image/png",
                    detectedMimeType: "image/jpeg",
                  },
                ],
              ]
            : [],
        );
      } finally {
        warn.mockRestore();
        fetchMock.mockRestore();
      }
    },
  );

  it("normalizes HTTP Content-Type before using the client MIME fallback", async () => {
    const bytes = Buffer.from("unrecognized image payload");
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(bytes, {
        headers: { "content-type": "image/jpeg; charset=utf-8" },
      }),
    );
    try {
      const streamEvents = vi.fn((_input: unknown, _options: unknown) =>
        (async function* () {})(),
      );
      const { service } = createService(streamEvents);
      const { runId } = service.createRun({
        ...baseInput,
        attachments: [
          {
            assetId: "header-mime",
            mimeType: "image/png",
            url: "https://images.example/unknown",
          },
        ],
      });
      await collect(service.streamRun(runId));
      expect(streamEvents.mock.calls[0]?.[1]).toMatchObject({
        configurable: {
          user_attachment_map: {
            "header-mime": `data:image/jpeg;base64,${bytes.toString("base64")}`,
          },
        },
      });
    } finally {
      fetchMock.mockRestore();
    }
  });

  it("keeps remote attachment fallback URLs request-only when the server cannot download them", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("Network unavailable"));
    try {
      const streamEvents = vi.fn((_input: unknown, _options: unknown) =>
        (async function* () {})(),
      );
      const { service } = createService(streamEvents);
      const { runId } = service.createRun({
        ...baseInput,
        attachments: [
          {
            assetId: "remote",
            mimeType: "image/png",
            url: "https://images.example/reference.png",
          },
        ],
      });
      expect((await collect(service.streamRun(runId))).at(-1)).toMatchObject({
        type: "run.completed",
      });
      expect(streamEvents.mock.calls[0]?.[1]).toMatchObject({
        configurable: {
          user_attachment_map: {
            remote: "https://images.example/reference.png",
          },
        },
      });
      expect(JSON.stringify(streamEvents.mock.calls[0]?.[0])).not.toContain(
        "https://images.example",
      );
    } finally {
      fetchMock.mockRestore();
    }
  });

  it("keeps the first slow HTTP attachment ahead of a fast canvas reference", async () => {
    const slow = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 40));
      return new Response("first", {
        headers: { "content-type": "image/png" },
      });
    });
    try {
      const stream = vi.fn((_input: unknown, _options: unknown) =>
        (async function* () {})(),
      );
      const { service } = createService(stream);
      const { runId } = service.createRun({
        ...baseInput,
        attachments: [
          {
            assetId: "10",
            url: "https://images.example/first.png",
            mimeType: "image/png",
            name: "first",
          },
          {
            assetId: "2",
            url: "data:image/png;base64,c2Vjb25k",
            mimeType: "image/png",
            name: "second",
          },
        ],
      });
      await collect(service.streamRun(runId));
      expect(stream.mock.calls[0]?.[0]).toMatchObject({
        messages: [
          {
            content: expect.stringMatching(
              /index="1" asset_id="10"[\s\S]*index="2" asset_id="2"/,
            ),
          },
        ],
      });
      expect(stream.mock.calls[0]?.[1]).toMatchObject({
        configurable: {
          user_attachments: [
            {
              assetId: "10",
              name: "first",
              dataUri: "data:image/png;base64,Zmlyc3Q=",
            },
            {
              assetId: "2",
              name: "second",
              dataUri: "data:image/png;base64,c2Vjb25k",
            },
          ],
        },
      });
    } finally {
      slow.mockRestore();
    }
  });

  it("persists failure when a requested thread has no persistence backend", async () => {
    const updateRun = vi.fn(async () => {});
    const { service } = createService(
      vi.fn((_input: unknown, _options: unknown) => (async function* () {})()),
      {
        agentPersistenceService: {
          getPersistence: async () => null,
        },
        agentRunMetadataService: {
          createAcceptedRun: vi.fn(async () => {}),
          updateRun,
        },
      },
    );
    const { runId } = service.createRun(baseInput, { threadId: "thread-1" });

    expect(await collect(service.streamRun(runId))).toEqual([
      expect.objectContaining({ type: "run.failed" }),
    ]);
    expect(updateRun).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ runId, status: "running" }),
    );
    expect(updateRun).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        runId,
        status: "failed",
        errorCode: "run_failed",
      }),
    );
  });
});
