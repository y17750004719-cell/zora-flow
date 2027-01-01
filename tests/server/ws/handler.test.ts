import { setTimeout as delay } from "node:timers/promises";
import websocket from "@fastify/websocket";
import { AIMessageChunk } from "@langchain/core/messages";
import { LOCAL_USER_ID } from "@zora/shared";
import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";

import type { LoomicAgent } from "../../../apps/server/src/agent/deep-agent.js";
import { createAgentRunService } from "../../../apps/server/src/agent/runtime.js";
import { loadServerEnv } from "../../../apps/server/src/config/env.js";
import { createLocalRequestAuthenticator } from "../../../apps/server/src/database/user.js";
import type { ChatService } from "../../../apps/server/src/features/chat/chat-service.js";
import { registerRunRoutes } from "../../../apps/server/src/http/runs.js";
import { ConnectionManager } from "../../../apps/server/src/ws/connection-manager.js";
import { CanvasEventBuffer } from "../../../apps/server/src/ws/event-buffer.js";
import { registerWsRoute } from "../../../apps/server/src/ws/handler.js";

vi.mock("../../../apps/server/src/agent/backends/index.js", () => ({
  createAgentBackend: vi.fn(() => ({ factory: vi.fn() })),
}));

vi.mock("../../../apps/server/src/ws/logger.js", () => ({
  createPipelineLogger: () => ({
    error: vi.fn(),
    info: vi.fn(),
    lap: vi.fn(),
    warn: vi.fn(),
  }),
}));

const servers: Array<ReturnType<typeof Fastify>> = [];
const sockets: WebSocket[] = [];

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.close();
  for (const server of servers.splice(0)) await server.close();
});

describe("Agent WebSocket stream", () => {
  it.each([true, false])(
    "saves the reply before confirming cancellation (has token: %s)",
    async (hasToken) => {
      const settleAgentReply = vi
        .fn<ChatService["settleAgentReply"]>()
        .mockResolvedValue("saved-reply");
      const terminal = vi.fn();
      const streamEvents = vi.fn(
        (_input: unknown, { signal }: { signal: AbortSignal }) =>
          (async function* () {
            if (hasToken)
              yield {
                event: "on_chat_model_stream",
                data: {
                  chunk: new AIMessageChunk({
                    content: "Partial reply",
                    id: "message-1",
                  }),
                },
              };
            await delay(60_000, undefined, { signal });
          })(),
      );
      const agentRuns = createAgentRunService({
        agentFactory: () => ({ streamEvents }) as unknown as LoomicAgent,
        env: loadServerEnv({}, {}),
        runIdFactory: () => "run-1",
      });
      const server = Fastify();
      servers.push(server);
      await server.register(websocket);
      await registerWsRoute(server, {
        agentRuns,
        auth: createLocalRequestAuthenticator(),
        chatService: { settleAgentReply } as unknown as ChatService,
        connectionManager: new ConnectionManager(),
      });
      await server.listen({ host: "127.0.0.1", port: 0 });
      const address = server.server.address();
      if (!address || typeof address === "string")
        throw new Error("Test server did not bind a TCP port");
      const socket = new WebSocket(`ws://127.0.0.1:${address.port}/api/ws`);
      sockets.push(socket);
      const events: string[] = [];
      socket.on("message", (raw) => {
        const { event } = JSON.parse(raw.toString());
        if (!event) return;
        events.push(event.type);
        if (event.type === "run.canceled") terminal(event);
        if (event.type === (hasToken ? "message.delta" : "run.started")) {
          socket.send(
            JSON.stringify({
              type: "command",
              action: "agent.cancel",
              payload: { runId: event.runId },
            }),
          );
        }
      });
      await new Promise<void>((resolve, reject) => {
        socket.once("open", resolve);
        socket.once("error", reject);
      });
      socket.send(
        JSON.stringify({
          type: "command",
          action: "agent.run",
          payload: {
            conversationId: "canvas-1",
            sessionId: "session-1",
            prompt: "test",
          },
        }),
      );
      await vi.waitFor(() => expect(events.at(-1)).toBe("run.canceled"));
      expect(streamEvents.mock.calls[0]?.[1].signal.aborted).toBe(true);
      expect(events).not.toContain("run.completed");
      expect(terminal).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ assistantMessageId: "saved-reply" }),
      );
      expect(settleAgentReply).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ id: LOCAL_USER_ID }),
        "session-1",
        expect.objectContaining({
          content: hasToken ? "Partial reply\n\n已停止生成。" : "已停止生成。",
          activityMeta: expect.objectContaining({ status: "canceled" }),
          contentBlocks: [
            ...(hasToken
              ? [
                  {
                    type: "text",
                    text: "Partial reply",
                    sourceMessageId: "message-1",
                  },
                ]
              : []),
            { type: "text", text: "已停止生成。" },
          ],
        }),
      );
    },
  );

  it("rejects a second tab during reservation and allows retry after metadata failure", async () => {
    const connectionManager = new ConnectionManager();
    let completeFirst!: () => void;
    const gate = new Promise<void>((resolve) => {
      completeFirst = resolve;
    });
    const createAcceptedRun = vi
      .fn<() => Promise<void>>()
      .mockImplementationOnce(async () => {
        await gate;
        throw new Error("temporary write error");
      })
      .mockResolvedValue(undefined);
    const agentRuns = {
      createRun: vi.fn(() => ({ runId: "run-1", status: "accepted" })),
      cancelRun: vi.fn(() => null),
      async *streamRun() {},
    };
    const server = Fastify();
    servers.push(server);
    await server.register(websocket);
    await registerWsRoute(server, {
      agentRuns: agentRuns as never,
      agentRunMetadataService: { createAcceptedRun } as never,
      threadService: {
        createThreadId: () => "thread-a",
        resolveOwnedSessionThread: async (_user, sessionId) => ({
          sessionId,
          canvasId: "canvas",
          threadId: "thread-a",
        }),
      },
      auth: createLocalRequestAuthenticator(),
      connectionManager,
    });
    await server.listen({ host: "127.0.0.1", port: 0 });
    const address = server.server.address();
    if (!address || typeof address === "string")
      throw new Error("Test port unavailable");
    const tab = async () => {
      const socket = new WebSocket(`ws://127.0.0.1:${address.port}/api/ws`);
      sockets.push(socket);
      const ack = vi.fn();
      socket.on("message", (raw) => {
        const message = JSON.parse(raw.toString());
        if (message.action === "agent.run") ack(message.payload);
      });
      await new Promise<void>((resolve, reject) => {
        socket.once("open", resolve);
        socket.once("error", reject);
      });
      return {
        ack,
        send: (requestId: string, canvasId = "canvas") =>
          socket.send(
            JSON.stringify({
              type: "command",
              action: "agent.run",
              requestId,
              payload: {
                sessionId: "a",
                conversationId: canvasId,
                prompt: "test",
              },
            }),
          ),
      };
    };
    const [one, two] = await Promise.all([tab(), tab()]);
    try {
      one.send("one");
      await vi.waitFor(() =>
        expect(createAcceptedRun).toHaveBeenCalledTimes(1),
      );
      two.send("wrong-canvas", "different");
      two.send("two");
      await vi.waitFor(() => {
        expect(two.ack).toHaveBeenCalledWith(
          expect.objectContaining({ code: "session_busy", requestId: "two" }),
        );
        expect(two.ack).toHaveBeenCalledWith(
          expect.objectContaining({
            code: "session_not_found",
            requestId: "wrong-canvas",
          }),
        );
      });
      expect(agentRuns.createRun).toHaveBeenCalledTimes(1);
      completeFirst();
      await vi.waitFor(() =>
        expect(one.ack).toHaveBeenCalledWith(
          expect.objectContaining({
            code: "run_start_failed",
            requestId: "one",
          }),
        ),
      );
      two.send("retry");
      await vi.waitFor(() =>
        expect(two.ack).toHaveBeenCalledWith(
          expect.objectContaining({ status: "accepted", requestId: "retry" }),
        ),
      );
      expect(agentRuns.cancelRun).toHaveBeenCalledWith("run-1");
      expect(agentRuns.createRun).toHaveBeenCalledTimes(2);
    } finally {
      completeFirst();
    }
  });

  it("resumes concurrent runs by session and acknowledges a missing cancellation", async () => {
    const connectionManager = new ConnectionManager();
    const eventBuffer = new CanvasEventBuffer({ maxPerCanvas: 3 });
    const ends = new Map<string, () => void>();
    const agentRuns = {
      createRun: vi.fn(({ sessionId }) => ({
        runId: `run-${sessionId}`,
        status: "accepted",
      })),
      cancelRun: vi.fn(() => null),
      async *streamRun(runId: string) {
        await new Promise<void>((resolve) => ends.set(runId, resolve));
        yield {
          type: "run.completed",
          runId,
          timestamp: new Date().toISOString(),
        };
      },
    };
    const server = Fastify();
    servers.push(server);
    await server.register(websocket);
    await registerWsRoute(server, {
      agentRuns: agentRuns as never,
      auth: createLocalRequestAuthenticator(),
      connectionManager,
      eventBuffer,
    });
    await server.listen({ host: "127.0.0.1", port: 0 });
    const address = server.server.address();
    if (!address || typeof address === "string")
      throw new Error("Test server did not bind a TCP port");
    const socket = new WebSocket(`ws://127.0.0.1:${address.port}/api/ws`);
    sockets.push(socket);
    await new Promise<void>((resolve, reject) => {
      socket.once("open", resolve);
      socket.once("error", reject);
    });
    const send = (action: string, payload: Record<string, unknown>) =>
      socket.send(JSON.stringify({ type: "command", action, payload }));
    const acks: Array<{ action: string; payload: Record<string, unknown> }> =
      [];
    socket.on("message", (raw) => {
      const message = JSON.parse(raw.toString());
      if (message.type === "command.ack") acks.push(message);
    });
    try {
      const activeDesignDocument = {
        mode: "project-document",
        documentId: "design-1",
        title: "设计稿",
        revision: 2,
      };
      for (const sessionId of ["a", "b"])
        send("agent.run", {
          conversationId: "canvas",
          sessionId,
          prompt: "test",
          canvasVisibleBounds: { x: 400, y: 200, width: 800, height: 600 },
          activeDesignDocument,
          thinkingEffort: "xhigh",
        });
      await vi.waitFor(() => expect(ends.size).toBe(2));
      expect(agentRuns.createRun).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionId: "a",
          activeDesignDocument,
          thinkingEffort: "xhigh",
          canvasVisibleBounds: { x: 400, y: 200, width: 800, height: 600 },
        }),
        expect.objectContaining({ userId: LOCAL_USER_ID }),
      );

      send("canvas.resume", { canvasId: "canvas", sessionId: "a" });
      send("canvas.resume", { canvasId: "canvas" });
      await vi.waitFor(() =>
        expect(acks.slice(2).map(({ payload }) => payload.activeRunId)).toEqual(
          ["run-a", "run-b"],
        ),
      );
      const startedAt = connectionManager.getActiveRun(
        "canvas",
        "a",
      )?.startedAt;
      expect(startedAt).toEqual(expect.any(Number));
      expect(acks[2]?.payload.activeRunStartedAt).toBe(startedAt);

      ends.get("run-b")?.();
      await vi.waitFor(() =>
        expect(connectionManager.getActiveRun("canvas", "b")).toBeNull(),
      );
      send("agent.cancel", { runId: "run-b" });
      send("canvas.resume", { canvasId: "canvas", sessionId: "a" });
      await vi.waitFor(() => expect(acks).toHaveLength(6));
      expect(acks[4]).toMatchObject({
        action: "agent.cancel",
        payload: { runId: "run-b", found: false, error: "Run not found" },
      });
      expect(acks[5]?.payload).toMatchObject({
        activeRunId: "run-a",
        activeRunStartedAt: startedAt,
        activeSessionId: "a",
      });

      const event = {
        type: "run.completed" as const,
        runId: "run-b",
        timestamp: new Date().toISOString(),
      };
      eventBuffer.push("canvas", { ...event, runId: "old-a" }, "a");
      send("canvas.resume", {
        canvasId: "canvas",
        sessionId: "b",
        replayScope: "session",
        lastSeq: 0,
      });
      await vi.waitFor(() => expect(acks).toHaveLength(7));
      expect(acks[6]?.payload).toMatchObject({
        activeRunId: null,
        replayed: 1,
        replayedTerminalRunIds: ["run-b"],
        gap: null,
      });
    } finally {
      for (const end of ends.values()) end();
    }
  });

  it("keeps replacement sockets registered and routes acknowledgements per tab", async () => {
    const connectionManager = new ConnectionManager();
    const agentRuns = {
      createRun: vi.fn(() => ({ runId: "run-ack", status: "accepted" })),
      streamRun: async function* () {},
    };
    const server = Fastify();
    servers.push(server);
    await server.register(websocket);
    await registerWsRoute(server, {
      agentRuns: agentRuns as never,
      auth: createLocalRequestAuthenticator(),
      connectionManager,
    });
    await server.listen({ host: "127.0.0.1", port: 0 });
    const address = server.server.address();
    if (!address || typeof address === "string")
      throw new Error("Test server did not bind a TCP port");
    const url = `ws://127.0.0.1:${address.port}/api/ws`;
    const connect = (id: string) => {
      const socket = new WebSocket(`${url}?connectionId=${id}`);
      sockets.push(socket);
      return new Promise<WebSocket>((resolve, reject) => {
        socket.once("open", () => resolve(socket));
        socket.once("error", reject);
      });
    };
    const oldSocket = await connect("shared-id");
    const newSocket = await connect("shared-id");
    const otherTab = await connect("other-id");
    await vi.waitFor(() => {
      expect(connectionManager.get("shared-id")).toBeDefined();
      expect(connectionManager.get("other-id")).toBeDefined();
    });
    const replacement = connectionManager.get("shared-id");
    oldSocket.close();
    await vi.waitFor(() => expect(oldSocket.readyState).toBe(WebSocket.CLOSED));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(connectionManager.get("shared-id")).toBe(replacement);

    connectionManager.bindCanvas("shared-id", "canvas-a");
    connectionManager.bindCanvas("other-id", "canvas-b");
    connectionManager.pushToCanvas("canvas-a", {
      runId: "run-a",
      timestamp: "2026-10-18T00:00:00.000Z",
      type: "run.completed",
    });
    connectionManager.pushToCanvas("canvas-b", {
      runId: "run-b",
      timestamp: "2026-10-18T00:00:00.000Z",
      type: "run.completed",
    });
    const messages = (socket: WebSocket) =>
      new Promise<Record<string, unknown>[]>((resolve, reject) => {
        const received: Record<string, unknown>[] = [];
        const timeout = setTimeout(
          () => reject(new Error("Timed out waiting for ACK")),
          2000,
        );
        socket.on("message", (raw) => {
          const message = JSON.parse(raw.toString()) as Record<string, unknown>;
          received.push(message);
          if (message.type === "command.ack") {
            clearTimeout(timeout);
            resolve(received);
          }
        });
      });
    const newMessages = messages(newSocket);
    const otherMessages = messages(otherTab);
    newSocket.send(
      JSON.stringify({
        type: "command",
        action: "agent.run",
        payload: {
          conversationId: "canvas-a",
          prompt: "hello",
          sessionId: "session-a",
        },
      }),
    );
    otherTab.send(
      JSON.stringify({
        type: "command",
        action: "agent.run",
        payload: {
          conversationId: "canvas-b",
          prompt: "hello",
          sessionId: "session-b",
        },
      }),
    );
    const [receivedNew, receivedOther] = await Promise.all([
      newMessages,
      otherMessages,
    ]);
    expect(receivedNew).toContainEqual(
      expect.objectContaining({
        action: "agent.run",
        type: "command.ack",
      }),
    );
    expect(
      receivedNew.some(
        (message) => (message.event as { runId?: string })?.runId === "run-b",
      ),
    ).toBe(false);
    expect(
      receivedOther.some(
        (message) => (message.event as { runId?: string })?.runId === "run-a",
      ),
    ).toBe(false);
    expect(agentRuns.createRun).toHaveBeenCalledTimes(2);
  });

  it("accepts a run without a token, streams events and persists the reply with compaction notices", async () => {
    const status = {
      route: "gateway/chat:model",
      tokens: 64000,
      source: "estimate",
      capacitySource: "unknown",
      capacity: 256000,
      userLimit: 256000,
      thresholdRatio: 0.8,
      limitedByUser: true,
      inputBudget: 204800,
      outputReserve: 8192,
      updatedAt: "2026-10-18T00:00:00.000Z",
    };
    const generationDetails = {
      version: 1,
      medium: "image",
      preferenceMode: "manual",
      modelSource: "manual_preference",
      model: "fixture-image",
      submission: "queued",
      selected: { aspectRatio: "2:3" },
      effective: { aspectRatio: "2:3" },
      task: { inputImageCount: 0, hasInputVideo: false },
    };
    const agent = {
      stream: vi.fn(),
      streamEvents: vi.fn(() =>
        (async function* () {
          yield {
            event: "on_custom_event",
            name: "zora.context.compacted",
            run_id: "compact-1",
            data: {
              beforeTokens: 180000,
              afterTokens: 64000,
              compactedMessageCount: 10,
              retainedMessageCount: 4,
              historyVersion: 1,
            },
          };
          yield {
            event: "on_custom_event",
            name: "zora.context.updated",
            data: { ...status, tokens: 63000 },
          };
          yield {
            data: {
              chunk: new AIMessageChunk({
                content: "Hello",
                id: "message-1",
              }),
            },
            event: "on_chat_model_stream",
          };
          yield {
            event: "on_custom_event",
            name: "zora.context.updated",
            data: status,
          };
          yield {
            event: "on_tool_start",
            name: "generate_image",
            run_id: "image-tool",
            data: { input: { prompt: "Cloud" } },
          };
          yield {
            event: "on_tool_end",
            name: "generate_image",
            run_id: "image-tool",
            data: { output: { generationDetails } },
          };
          yield {
            event: "on_tool_start",
            name: "ask_user",
            run_id: "question-tool",
            data: { input: { questions: [{ id: "q", question: "Which?" }] } },
          };
          yield {
            event: "on_tool_end",
            name: "ask_user",
            run_id: "question-tool",
            data: { output: { status: "answered", summary: "Which?: A" } },
          };
          yield {
            event: "on_tool_start",
            name: "web_search",
            run_id: "orphaned-tool",
            data: { input: { query: "DeepSeek" } },
          };
        })(),
      ),
    } as unknown as LoomicAgent;
    const env = loadServerEnv({}, {});
    const settleAgentReply = vi
      .fn<ChatService["settleAgentReply"]>()
      .mockRejectedValueOnce(new Error("temporary storage error"))
      .mockResolvedValue("message-1");
    const agentRuns = createAgentRunService({
      agentFactory: () => agent,
      env,
      now: () => "2026-10-18T00:00:00.000Z",
      runIdFactory: () => "run-1",
    });
    const server = Fastify();
    servers.push(server);
    await server.register(websocket);
    await registerWsRoute(server, {
      agentRuns,
      auth: createLocalRequestAuthenticator(),
      chatService: {
        createMessage: vi.fn(),
        settleAgentReply,
        getSessionStats: vi.fn(),
        createSession: vi.fn(),
        deleteSession: vi.fn(),
        listMessages: vi.fn(),
        listMessagePage: vi.fn(),
        listSessions: vi.fn(),
        updateSessionTitle: vi.fn(),
        updateSessionAgentBinding: vi.fn(),
      },
      connectionManager: new ConnectionManager(),
    });
    await server.listen({ host: "127.0.0.1", port: 0 });
    const address = server.server.address();
    if (!address || typeof address === "string") {
      throw new Error("Test server did not bind a TCP port");
    }

    const socket = new WebSocket(
      `ws://127.0.0.1:${address.port}/api/ws?connectionId=connection-1`,
    );
    sockets.push(socket);
    const received = await new Promise<Array<Record<string, unknown>>>(
      (resolve, reject) => {
        const messages: Array<Record<string, unknown>> = [];
        const timeout = setTimeout(
          () => reject(new Error("Timed out waiting for Agent stream events")),
          5000,
        );
        socket.on("error", (error) => {
          clearTimeout(timeout);
          reject(error);
        });
        socket.on("open", () => {
          socket.send(
            JSON.stringify({
              action: "agent.run",
              payload: {
                conversationId: "conversation-1",
                prompt: "Say hello",
                sessionId: "session-1",
              },
              type: "command",
            }),
          );
        });
        socket.on("message", (raw) => {
          const message = JSON.parse(raw.toString()) as Record<string, unknown>;
          messages.push(message);
          const streamEvents = messages.filter(
            (entry) => entry.type === "event",
          );
          if (
            streamEvents.some(
              (entry) =>
                (entry.event as { type: string }).type === "run.completed",
            )
          ) {
            clearTimeout(timeout);
            resolve(messages);
          }
        });
      },
    );

    expect(received[0]).toMatchObject({
      action: "agent.run",
      payload: { runId: "run-1", status: "accepted" },
      type: "command.ack",
    });
    expect(
      received
        .filter((entry) => entry.type === "event")
        .map((entry) => (entry.event as { type: string }).type),
    ).toEqual([
      "run.started",
      "context.compacted",
      "context.updated",
      "message.delta",
      "context.updated",
      "message.phase",
      "tool.started",
      "tool.completed",
      "tool.started",
      "tool.completed",
      "tool.started",
      "run.save_pending",
      "run.completed",
    ]);
    expect(settleAgentReply).toHaveBeenCalledTimes(2);
    expect(settleAgentReply.mock.calls[0]).toEqual(
      settleAgentReply.mock.calls[1],
    );
    await vi.waitFor(() =>
      expect(settleAgentReply).toHaveBeenCalledWith(
        expect.objectContaining({
          id: LOCAL_USER_ID,
          accessToken: "local",
        }),
        "session-1",
        {
          run: expect.objectContaining({ runId: "run-1", status: "completed" }),
          content: "Hello",
          activityMeta: {
            startedAt: expect.any(Number),
            completedAt: expect.any(Number),
            durationMs: expect.any(Number),
            status: "completed",
          },
          contentBlocks: [
            { type: "context_status", status },
            {
              type: "system_notice",
              noticeType: "compaction",
              message: "较早的对话已整理为摘要，历史消息和图片仍可查看。",
              timestamp: "2026-10-18T00:00:00.000Z",
              details: {
                beforeTokens: 180000,
                afterTokens: 64000,
                compactedMessageCount: 10,
                retainedMessageCount: 4,
                historyVersion: 1,
              },
            },
            {
              type: "text",
              text: "Hello",
              sourceMessageId: "message-1",
              phase: "progress",
            },
            {
              type: "tool",
              toolCallId: "image-tool",
              toolName: "generate_image",
              status: "completed",
              startedAt: expect.any(Number),
              completedAt: expect.any(Number),
              durationMs: expect.any(Number),
              input: {
                prompt: "Cloud",
                inputImageCount: 0,
                hasInputVideo: false,
              },
              output: { generationDetails },
              outputSummary: expect.any(String),
            },
            {
              type: "tool",
              toolCallId: "question-tool",
              toolName: "ask_user",
              status: "completed",
              startedAt: expect.any(Number),
              completedAt: expect.any(Number),
              durationMs: expect.any(Number),
              input: { questions: [{ id: "q", question: "Which?" }] },
              output: { status: "answered", summary: "Which?: A" },
              outputSummary: "Which?: A",
            },
            {
              type: "tool",
              toolCallId: "orphaned-tool",
              toolName: "web_search",
              status: "completed",
              startedAt: expect.any(Number),
              completedAt: expect.any(Number),
              durationMs: expect.any(Number),
              input: { query: "DeepSeek" },
              outputSummary: "处理失败：Agent 已结束，但未收到工具结果。",
            },
          ],
        },
      ),
    );
    expect(agent.streamEvents).toHaveBeenCalledWith(
      expect.objectContaining({
        messages: [expect.objectContaining({ content: "Say hello" })],
      }),
      expect.objectContaining({
        configurable: {
          access_token: "local",
          run_id: "run-1",
          session_id: "session-1",
          user_id: LOCAL_USER_ID,
        },
      }),
    );
  });
});

it("restores an owned pending question after reconnect and accepts its answer", async () => {
  const { PendingQuestionRegistry } = await import(
    "../../../apps/server/src/agent/pending-question-registry.js"
  );
  const pendingQuestions = new PendingQuestionRegistry();
  const pending = pendingQuestions.ask({
    userId: LOCAL_USER_ID,
    canvasId: "canvas",
    runId: "run",
    sessionId: "session",
    toolCallId: "tool",
    source: "builtin",
    questions: [
      {
        id: "q",
        question: "Choose",
        multiSelect: false,
        allowOther: true,
        options: [],
      },
    ],
    signal: new AbortController().signal,
  });
  const server = Fastify();
  servers.push(server);
  await server.register(websocket);
  await registerWsRoute(server, {
    agentRuns: {} as never,
    auth: createLocalRequestAuthenticator(),
    connectionManager: new ConnectionManager(),
    pendingQuestions,
    threadService: {
      resolveOwnedSessionThread: async () => ({ canvasId: "canvas" }),
    } as never,
  });
  await registerRunRoutes(server, {} as never, {
    auth: createLocalRequestAuthenticator(),
    pendingQuestions,
  });
  await server.listen({ host: "127.0.0.1", port: 0 });
  const address = server.server.address();
  if (!address || typeof address === "string")
    throw new Error("Missing address");
  const connect = async () => {
    const socket = new WebSocket(`ws://127.0.0.1:${address.port}/api/ws`);
    sockets.push(socket);
    await new Promise<void>((resolve, reject) => {
      socket.once("open", resolve);
      socket.once("error", reject);
    });
    return socket;
  };
  const first = await connect();
  first.close();
  const socket = await connect();
  const messages: Array<{ action: string; payload: Record<string, unknown> }> =
    [];
  socket.on("message", (raw) => {
    const message = JSON.parse(raw.toString());
    if (message.type === "command.ack") messages.push(message);
  });
  socket.send(
    JSON.stringify({
      type: "command",
      action: "canvas.resume",
      payload: {
        canvasId: "canvas",
        sessionId: "session",
        replayScope: "session",
      },
    }),
  );
  await vi.waitFor(() =>
    expect(messages[0]?.payload.pendingQuestions).toEqual([pending.request]),
  );
  socket.send(
    JSON.stringify({
      type: "command",
      action: "chat.question_answer",
      requestId: "answer",
      payload: {
        runId: "run",
        sessionId: "session",
        questionId: pending.request.questionId,
        action: "cancel",
      },
    }),
  );
  await vi.waitFor(() =>
    expect(messages[1]).toMatchObject({
      action: "chat.question_answer",
      payload: { requestId: "answer", status: "accepted" },
    }),
  );
  expect((await pending.result).status).toBe("canceled");
  const second = pendingQuestions.ask({
    userId: LOCAL_USER_ID,
    canvasId: "canvas",
    runId: "run",
    sessionId: "session",
    toolCallId: "tool-2",
    source: "builtin",
    questions: [
      {
        id: "q",
        question: "Choose",
        multiSelect: false,
        allowOther: true,
        options: [],
      },
    ],
    signal: new AbortController().signal,
  });
  const base = `http://127.0.0.1:${address.port}/api/agent/runs/run/questions`;
  const snapshot = (await (await fetch(`${base}/pending`)).json()) as {
    pendingQuestions: unknown[];
  };
  expect(snapshot.pendingQuestions).toEqual([second.request]);
  const answer = await fetch(`${base}/${second.request.questionId}/answer`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ sessionId: "session", action: "cancel" }),
  });
  expect(await answer.json()).toEqual({ status: "accepted" });
  expect((await second.result).status).toBe("canceled");
  pendingQuestions.dispose();
});
