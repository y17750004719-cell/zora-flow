import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import {
  FileDatabase,
  tableRows,
} from "../../../../apps/server/src/database/file-store.js";
import { createRepositoryClient } from "../../../../apps/server/src/database/repositories.js";
import { closeSqlite } from "../../../../apps/server/src/database/sqlite-connection.js";
import type { AuthenticatedUser } from "../../../../apps/server/src/database/user.js";
import { createChatService } from "../../../../apps/server/src/features/chat/chat-service.js";
import { createThreadService } from "../../../../apps/server/src/features/chat/thread-service.js";
import { WebImageProxyRegistry } from "../../../../apps/server/src/features/web-images/proxy-token-registry.js";

const user: AuthenticatedUser = {
  id: "user-1",
  email: "user@example.test",
  accessToken: "token",
  userMetadata: {},
};

function createClient(messages: unknown[], jobs: unknown[] = []) {
  const messageQuery = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    order: vi.fn().mockResolvedValue({ data: messages, error: null }),
  };
  const jobQuery = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
  };
  const jobsQuery = Object.assign(
    Promise.resolve({ data: jobs, error: null }),
    jobQuery,
  );
  jobsQuery.eq.mockReturnValue(jobsQuery);
  jobsQuery.select.mockReturnValue(jobsQuery);
  return {
    from: vi.fn((table: string) =>
      table === "chat_messages" ? messageQuery : jobsQuery,
    ),
  };
}

describe("chat service", () => {
  it("reconciles late video results while keeping retryable video jobs pending", async () => {
    const generationDetails = {
      version: 1,
      medium: "video",
      preferenceMode: "auto",
      modelSource: "agent_auto",
      model: "fixture-video",
      submission: "queued",
      effective: { duration: 8 },
      task: { inputImageCount: 0, hasInputVideo: false },
    };
    const client = createClient(
      [
        {
          id: "m-video",
          role: "assistant",
          content: "",
          content_blocks: ["complete", "retry", "failed"].map((id) => ({
            type: "tool",
            toolCallId: `call-${id}`,
            toolName: "generate_video",
            status: "completed",
            output: {
              jobId: id,
              jobType: "video_generation",
              jobPending: true,
              generationDetails,
            },
          })),
          created_at: "2026-11-09T00:00:00Z",
        },
      ],
      [
        {
          id: "complete",
          job_type: "video_generation",
          status: "succeeded",
          result: {
            signed_url: "https://cdn/video.mp4",
            width: 1280,
            height: 720,
            mime_type: "video/mp4",
            duration_seconds: 8,
          },
        },
        {
          id: "retry",
          job_type: "video_generation",
          status: "failed",
          attempt_count: 1,
          max_attempts: 3,
          error_message: "download interrupted",
        },
        {
          id: "failed",
          job_type: "video_generation",
          status: "dead_letter",
          error_message: "vendor rejected",
        },
      ],
    );
    const service = createChatService({
      createUserClient: () => client as never,
      threadService: { createThreadId: () => "thread-1" },
    });
    const [message] = await service.listMessages(user, "session-1");
    expect(
      message?.contentBlocks?.map((block) =>
        block.type === "tool" ? block.output?.generationDetails : null,
      ),
    ).toEqual([generationDetails, generationDetails, generationDetails]);
    expect(message?.contentBlocks).toEqual([
      expect.objectContaining({
        output: expect.objectContaining({
          success: true,
          jobPending: false,
          videoUrl: "https://cdn/video.mp4",
        }),
        artifacts: [
          expect.objectContaining({ type: "video", durationSeconds: 8 }),
        ],
      }),
      expect.objectContaining({
        output: expect.objectContaining({ jobPending: true, error: undefined }),
      }),
      expect.objectContaining({
        output: expect.objectContaining({
          success: false,
          jobPending: false,
          error: "vendor rejected",
        }),
      }),
    ]);
  });

  it("checks session access before reading statistics through the admin service", async () => {
    const getSessionStats = vi.fn();
    const single = vi
      .fn()
      .mockResolvedValue({ data: null, error: { code: "PGRST116" } });
    const query = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      single,
    };
    const service = createChatService({
      createUserClient: () => ({ from: () => query }) as never,
      getSessionStats,
      threadService: { createThreadId: () => "thread" },
    });
    await expect(
      service.getSessionStats(user, "missing"),
    ).rejects.toMatchObject({ statusCode: 404 });
    expect(getSessionStats).not.toHaveBeenCalled();
    single.mockResolvedValue({ data: { id: "owned" }, error: null });
    await service.getSessionStats(user, "owned");
    expect(getSessionStats).toHaveBeenCalledWith("owned");
  });
  it("preserves consecutive messages with identical text", async () => {
    const client = createClient([
      {
        id: "m-1",
        role: "assistant",
        content: "hello",
        content_blocks: [{ type: "text", text: "hello" }],
        created_at: "2026-10-18T00:00:00Z",
      },
      {
        id: "m-2",
        role: "assistant",
        content: "hello",
        content_blocks: [{ type: "text", text: "hello" }],
        created_at: "2026-10-18T00:00:01Z",
      },
    ]);
    const service = createChatService({
      createUserClient: () => client as never,
      threadService: { createThreadId: () => "thread-1" },
    });

    await expect(service.listMessages(user, "session-1")).resolves.toEqual([
      expect.objectContaining({
        id: "m-1",
        contentBlocks: [{ type: "text", text: "hello" }],
      }),
      expect.objectContaining({
        id: "m-2",
        contentBlocks: [{ type: "text", text: "hello" }],
      }),
    ]);
  });

  it("reconciles persisted image tool blocks from terminal background jobs", async () => {
    const client = createClient(
      [
        {
          id: "m-1",
          role: "assistant",
          content: "",
          content_blocks: [
            {
              type: "tool",
              toolCallId: "call-success",
              toolName: "generate_image",
              status: "completed",
              output: { jobId: "job-success", error: "Job timed out" },
            },
            {
              type: "tool",
              toolCallId: "call-failed",
              toolName: "generate_image",
              status: "completed",
              output: { jobId: "job-failed", error: "Job timed out" },
            },
          ],
          created_at: "2026-10-18T00:00:00Z",
        },
      ],
      [
        {
          id: "job-success",
          status: "succeeded",
          result: {
            asset_id: "asset-1",
            signed_url: "https://cdn.example/image.png",
            mime_type: "image/png",
            width: 512,
            height: 512,
            canvas_node_id: "node-1",
          },
        },
        {
          id: "job-failed",
          status: "failed",
          error_code: "image_download_failed",
          error_message: "Image download failed",
        },
      ],
    );
    const service = createChatService({
      createUserClient: () => client as never,
      threadService: { createThreadId: () => "thread-1" },
    });

    const [message] = await service.listMessages(user, "session-1");
    expect(message?.contentBlocks).toEqual([
      expect.objectContaining({
        output: expect.objectContaining({
          jobStatus: "succeeded",
          jobPending: false,
          success: true,
          imageUrl: "https://cdn.example/image.png",
          assetId: "asset-1",
        }),
        outputSummary: "生成完成",
        artifacts: [
          expect.objectContaining({
            type: "image",
            jobId: "job-success",
            assetId: "asset-1",
            canvasNodeId: "node-1",
          }),
        ],
      }),
      expect.objectContaining({
        output: expect.objectContaining({
          jobStatus: "failed",
          jobPending: false,
          success: false,
          error: "Image download failed",
          errorCode: "image_download_failed",
        }),
        outputSummary: "生成失败：Image download failed",
      }),
    ]);
  });
});

it("settles agent metadata and the assistant message together across write and response failures", async () => {
  const root = await mkdtemp(join(tmpdir(), "zora-settlement-"));
  let failBeforeCommit = false;
  const database = new FileDatabase(
    root,
    join(root, "storage"),
    async ({ result }) => {
      if (failBeforeCommit) throw new Error("write interrupted");
      return result;
    },
  );
  const client = createRepositoryClient(
    { port: 0, localStorageRoot: database.storageRoot },
    database,
  );
  const service = createChatService({
    createUserClient: () => client,
    threadService: { createThreadId: () => "thread" },
  });
  try {
    await database.transaction(
      (state) => {
        tableRows(state, "projects").push({ id: "project" });
        tableRows(state, "canvases").push({
          id: "canvas",
          project_id: "project",
        });
        tableRows(state, "chat_sessions").push({
          id: "session",
          canvas_id: "canvas",
          thread_id: "thread",
          created_by: user.id,
        });
        tableRows(state, "agent_runs").push(
          {
            id: "run",
            thread_id: "thread",
            session_id: "session",
            status: "running",
          },
          {
            id: "empty",
            thread_id: "thread",
            session_id: "session",
            status: "running",
          },
        );
      },
      ["projects", "canvases", "chat_sessions", "agent_runs"],
    );
    const input = {
      threadId: "thread",
      content: "reply",
      contentBlocks: [{ type: "text" as const, text: "reply" }],
      activityMeta: { status: "completed" as const },
      run: {
        runId: "run",
        status: "completed" as const,
        completedAt: "2026-12-08T00:00:00.000Z",
      },
    };
    failBeforeCommit = true;
    await expect(
      service.settleAgentReply(user, "session", input),
    ).rejects.toThrow("write interrupted");
    expect(database.rows("agent_runs", ["run"])[0]?.status).toBe("running");
    expect(database.rows("chat_messages")).toEqual([]);
    failBeforeCommit = false;
    const messageId = await service.settleAgentReply(user, "session", input);
    expect(await service.settleAgentReply(user, "session", input)).toBe(
      messageId,
    );
    expect(database.rows("chat_messages")).toEqual([
      expect.objectContaining({
        id: messageId,
        agent_run_id: "run",
        content_blocks: input.contentBlocks,
      }),
    ]);
    expect(database.rows("agent_runs", ["run"])[0]).toMatchObject({
      status: "completed",
      assistant_message_id: messageId,
      settled_at: input.run.completedAt,
    });
    const empty = {
      ...input,
      content: "",
      contentBlocks: [],
      run: { ...input.run, runId: "empty" },
    };
    expect(await service.settleAgentReply(user, "session", empty)).toBeNull();
    expect(await service.settleAgentReply(user, "session", empty)).toBeNull();
    expect(database.rows("chat_messages")).toHaveLength(1);
    expect(database.rows("agent_runs", ["empty"])[0]).toMatchObject({
      status: "completed",
      assistant_message_id: null,
    });
  } finally {
    closeSqlite(root);
    await rm(root, { recursive: true, force: true });
  }
});

it("persists an owned session binding and hides external identifiers from summaries", async () => {
  const root = await mkdtemp(join(tmpdir(), "zora-session-binding-"));
  const database = new FileDatabase(root);
  const client = createRepositoryClient(
    { port: 0, localStorageRoot: database.storageRoot },
    database,
  );
  const threadService = createThreadService({
    createUserClient: () => client,
    threadIdFactory: () => "thread",
  });
  const service = createChatService({
    createUserClient: () => client,
    threadService,
  });
  try {
    await database.transaction(
      (state) => {
        tableRows(state, "projects").push({ id: "project" });
        tableRows(state, "canvases").push({
          id: "canvas",
          project_id: "project",
        });
      },
      ["projects", "canvases"],
    );
    const session = await service.createSession(user, "canvas");
    expect(session.agentEngine).toBeUndefined();
    await expect(
      service.updateSessionAgentBinding({ ...user, id: "other" }, session.id, {
        agentEngine: "codex",
      }),
    ).rejects.toMatchObject({ code: "session_not_found" });
    await service.updateSessionAgentBinding(user, session.id, {
      agentEngine: "codex",
      externalSessionId: "external-1",
      agentModel: "model-1",
      reasoningEffort: "high",
    });
    expect(
      await threadService.resolveOwnedSessionThread(user, session.id),
    ).toMatchObject({
      threadId: "thread",
      agentEngine: "codex",
      externalSessionId: "external-1",
      agentModel: "model-1",
      reasoningEffort: "high",
    });
    const [summary] = await service.listSessions(user, "canvas");
    expect(summary).toMatchObject({
      agentEngine: "codex",
      agentModel: "model-1",
      reasoningEffort: "high",
    });
    expect(summary).not.toHaveProperty("externalSessionId");
  } finally {
    closeSqlite(root);
    await rm(root, { recursive: true, force: true });
  }
});

it("pages a stable SQLite timeline and only reconciles jobs referenced by the page", async () => {
  const root = await mkdtemp(join(tmpdir(), "zora-chat-pagination-"));
  const database = new FileDatabase(root);
  const client = createRepositoryClient(
    { port: 0, localStorageRoot: database.storageRoot },
    database,
  );
  const service = createChatService({
    createUserClient: () => client,
    threadService: { createThreadId: () => "thread" },
  });
  try {
    const sqlite = database.sqlite;
    const insert = (
      table: string,
      row: { id: string } & Record<string, unknown>,
    ) =>
      sqlite
        .prepare(`INSERT INTO ${table} (_key,data) VALUES (?,?)`)
        .run(row.id, JSON.stringify(row));
    const date = "2026-12-08T12:00:00.000Z";
    insert("chat_sessions", { id: "session", created_by: user.id });
    const add = (id: string, content_blocks = [] as unknown[]) =>
      insert("chat_messages", {
        id,
        session_id: "session",
        role: "assistant",
        content: "",
        created_at: date,
        content_blocks,
      });
    for (const id of ["m1", "m3", "m2", "m4"])
      add(id, [
        {
          type: "tool",
          toolCallId: id,
          toolName: "generate_image",
          status: "completed",
          output: { jobId: id, jobPending: true },
        },
      ]);
    for (const id of ["m1", "m2", "m3", "m4"])
      insert("background_jobs", {
        id,
        session_id: "session",
        status: "dead_letter",
        error_message: `failed ${id}`,
      });
    const query = vi.spyOn(client, "from");
    const latest = await service.listMessagePage(user, "session", { limit: 2 });
    expect(latest.messages.map(({ id }) => id)).toEqual(["m3", "m4"]);
    expect(latest.messages[0]?.contentBlocks).toEqual([
      expect.objectContaining({ outputSummary: "生成失败：failed m3" }),
    ]);
    expect(query).toHaveBeenCalledWith("background_jobs");
    expect(latest.nextCursor).toBe(JSON.stringify([date, "m3"]));
    add("m5");
    const older = await service.listMessagePage(user, "session", {
      limit: 2,
      before: [date, "m3"],
    });
    expect(older.messages.map(({ id }) => id)).toEqual(["m1", "m2"]);
    expect(older.nextCursor).toBeNull();
    expect(
      (
        await service.listMessagePage(user, "session", {
          limit: 1,
          after: [date, "m3"],
        })
      ).nextCursor,
    ).toBe(JSON.stringify([date, "m4"]));
    expect(
      (
        await service.listMessagePage(user, "session", {
          limit: 40,
          messageId: "m1",
        })
      ).messages.map(({ id }) => id),
    ).toEqual(["m1"]);
    expect(
      (await service.listMessages(user, "session")).map(({ id }) => id),
    ).toHaveLength(5);
    await expect(
      service.listMessagePage({ ...user, id: "other" }, "session", {
        limit: 1,
      }),
    ).rejects.toMatchObject({ statusCode: 404 });
    expect(
      sqlite
        .prepare(
          "EXPLAIN QUERY PLAN SELECT data FROM chat_messages WHERE session_id=? AND (created_at, id) < (?, ?) ORDER BY created_at DESC, id DESC LIMIT ?",
        )
        .all("session", date, "m4", 40),
    ).toEqual([
      expect.objectContaining({
        detail: expect.stringContaining("idx_chat_messages_session_history"),
      }),
    ]);
  } finally {
    closeSqlite(root);
    await rm(root, { recursive: true, force: true });
  }
});

it("reissues old search and preview tokens in authorized agent replies without mutating the stored blocks", async () => {
  const registry = new WebImageProxyRegistry();
  const imageUrl = "https://reference.test/chair.png";
  const previous = new WebImageProxyRegistry().register({ imageUrl });
  const blocks = ["image_search", "link_preview"].map((toolName) => ({
    type: "tool",
    status: "completed",
    toolName,
    toolCallId: toolName,
    output: {
      images: [{ id: "image", title: "Chair", imageUrl, proxyToken: previous }],
    },
  }));
  const row = {
    id: "reply-fixture",
    role: "assistant",
    content: "",
    content_blocks: blocks,
    created_at: "2026-10-18T00:00:00Z",
  };
  const client = createClient([row, { ...row, id: "external-message" }]);
  const session = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    maybeSingle: vi
      .fn()
      .mockResolvedValue({ data: { id: "session", created_by: user.id } }),
  };
  const from = client.from.getMockImplementation();
  client.from.mockImplementation((table) =>
    table === "chat_sessions" ? (session as never) : (from?.(table) as never),
  );
  const service = createChatService({
    createUserClient: () => client as never,
    threadService: { createThreadId: () => "thread" },
    webImageProxyRegistry: registry,
  });
  const [reply, arbitrary] = await service.listMessages(user, "session");
  for (const block of reply?.contentBlocks ?? []) {
    if (block.type !== "tool") throw new Error("Expected tool block");
    const [image] = block.output?.images as [{ proxyToken: string }];
    expect(image.proxyToken).not.toBe(previous);
    expect(registry.resolve(image.proxyToken)).toMatchObject({
      status: "ok",
      value: { imageUrl },
    });
  }
  expect(arbitrary?.contentBlocks).toEqual(blocks);
  expect(
    blocks.every((block) => block.output.images[0]?.proxyToken === previous),
  ).toBe(true);
  await expect(
    service.listMessages({ ...user, id: "other-user" }, "session"),
  ).rejects.toMatchObject({ statusCode: 404 });
});
