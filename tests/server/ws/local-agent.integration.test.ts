import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import websocket from "@fastify/websocket";
import type { CallbackManagerForLLMRun } from "@langchain/core/callbacks/manager";
import { AIMessageChunk, type BaseMessage } from "@langchain/core/messages";
import { ChatGenerationChunk } from "@langchain/core/outputs";
import { FakeListChatModel } from "@langchain/core/utils/testing";
import Fastify from "fastify";
import { expect, it } from "vitest";
import { WebSocket } from "ws";

import { createLoomicDeepAgent } from "../../../apps/server/src/agent/deep-agent.js";
import { createAgentPersistenceService } from "../../../apps/server/src/agent/persistence/index.js";
import { createAgentRunService } from "../../../apps/server/src/agent/runtime.js";
import { loadServerEnv } from "../../../apps/server/src/config/env.js";
import { closeSqlite } from "../../../apps/server/src/database/sqlite-connection.js";
import { createLocalRequestAuthenticator } from "../../../apps/server/src/database/user.js";
import { createAgentRunMetadataService } from "../../../apps/server/src/features/agent-runs/agent-run-service.js";
import { createViewerService } from "../../../apps/server/src/features/bootstrap/ensure-user-foundation.js";
import { createChatService } from "../../../apps/server/src/features/chat/chat-service.js";
import { createThreadService } from "../../../apps/server/src/features/chat/thread-service.js";
import { createProjectService } from "../../../apps/server/src/features/projects/project-service.js";
import { registerChatRoutes } from "../../../apps/server/src/http/chat.js";
import { createLocalClient } from "../../../apps/server/src/local-client.js";
import { createLocalClientFactory } from "../../../apps/server/src/local-client.js";
import { ConnectionManager } from "../../../apps/server/src/ws/connection-manager.js";
import { registerWsRoute } from "../../../apps/server/src/ws/handler.js";

class MeteredModel extends FakeListChatModel {
  beforeResponse = async () => {};
  override bindTools() {
    return this;
  }
  override async *_streamResponseChunks(
    _messages: BaseMessage[],
    _options: unknown,
    runManager?: CallbackManagerForLLMRun,
  ) {
    await this.beforeResponse();
    for (const reasoning of ["Check ", "the local history"]) {
      const chunk = new ChatGenerationChunk({
        text: "",
        message: new AIMessageChunk({
          content: [{ type: "reasoning", reasoning }],
        }),
      });
      yield chunk;
      await runManager?.handleLLMNewToken(
        "",
        undefined,
        undefined,
        undefined,
        undefined,
        { chunk },
      );
    }
    for (const [index, text] of ["Local persisted ", "reply"].entries()) {
      const chunk = new ChatGenerationChunk({
        text,
        message: new AIMessageChunk({
          content: text,
          response_metadata:
            index === 1
              ? {
                  usage: {
                    input_tokens: 100,
                    output_tokens: 20,
                    total_tokens: 120,
                  },
                }
              : {},
        }),
      });
      yield chunk;
      await runManager?.handleLLMNewToken(
        text,
        undefined,
        undefined,
        undefined,
        undefined,
        { chunk },
      );
    }
  }
}

it.each([1, 12])(
  "streams %i concurrent local DeepAgent responses and reloads messages, statistics and checkpoints",
  async (concurrency) => {
    const root = await mkdtemp(join(tmpdir(), "zora-agent-e2e-"));
    const env = loadServerEnv({
      dataRoot: root,
      localStorageRoot: join(root, "storage"),
      authMode: "local",
      agentBackendMode: "state",
      providerConnections: [],
    });
    const admin = createLocalClient(env);
    const auth = createLocalRequestAuthenticator();
    const user = await auth.authenticate({ headers: {} });
    if (!user) throw new Error("Local user unavailable");
    const viewerService = createViewerService({ getAdminClient: () => admin });
    const viewer = await viewerService.ensureViewer(user);
    expect(user.id).toBe(viewer.profile.id);
    const createUserClient = createLocalClientFactory(env);
    const projectService = createProjectService({
      createUserClient,
      viewerService,
      localStorageRoot: env.localStorageRoot,
    });
    const project = await projectService.createProject(user, {
      name: "Local Agent integration test",
    });
    const canvasId = project.primaryCanvas?.id;
    if (!canvasId) throw new Error("Test canvas unavailable");
    const threadService = createThreadService({ createUserClient });
    const chatService = createChatService({ createUserClient, threadService });
    const sessions = await Promise.all(
      Array.from({ length: concurrency }, (_, index) =>
        chatService.createSession(
          user,
          canvasId,
          `Local Agent integration ${index}`,
        ),
      ),
    );
    const persistence =
      await createAgentPersistenceService(env).getPersistence();
    if (!persistence) throw new Error("Persistence unavailable");
    const { checkpointer, store } = persistence;
    const server = Fastify();
    const sockets: WebSocket[] = [];
    try {
      const reply = "Local persisted reply";
      const agentRunMetadataService = createAgentRunMetadataService({
        getAdminClient: () => admin,
      });
      const connectionManager = new ConnectionManager();
      let started = 0;
      let release: () => void = () => {};
      const allStarted = new Promise<void>((resolve) => {
        release = resolve;
      });
      const agentRuns = createAgentRunService({
        env,
        agentPersistenceService: {
          getPersistence: async () => ({ checkpointer, store }),
        },
        agentFactory: (options) => {
          expect(options.thinkingEffort).toBe("high");
          const model = new MeteredModel({ responses: [] });
          model.beforeResponse = async () => {
            if (++started === concurrency) release();
            await allStarted;
          };
          return createLoomicDeepAgent({
            ...options,
            model,
          });
        },
        agentRunMetadataService,
      });
      await server.register(websocket);
      await registerChatRoutes(server, { auth, chatService });
      await registerWsRoute(server, {
        agentRuns,
        agentRunMetadataService,
        auth,
        chatService,
        connectionManager,
        threadService,
      });
      await server.listen({ host: "127.0.0.1", port: 0 });
      const address = server.server.address();
      if (!address || typeof address === "string")
        throw new Error("Test port unavailable");
      const results = await Promise.allSettled(
        sessions.map(async (session, index) => {
          const { threadId } = await threadService.resolveOwnedSessionThread(
            user,
            session.id,
          );
          await chatService.createMessage(user, session.id, {
            role: "user",
            content: "Say hello",
          });
          const socket = new WebSocket(
            `ws://127.0.0.1:${address.port}/api/ws?connectionId=local-integration-${index}`,
          );
          sockets.push(socket);
          const streamSocket = socket;
          const events = await new Promise<Array<Record<string, unknown>>>(
            (resolve, reject) => {
              const events: Array<Record<string, unknown>> = [];
              let acceptedRunId: string | undefined;
              const timer = setTimeout(
                () => reject(new Error("Local Agent stream timed out")),
                concurrency > 1 ? 30_000 : 15_000,
              );
              streamSocket.on("error", (error) => {
                clearTimeout(timer);
                reject(error);
              });
              streamSocket.on("open", () =>
                streamSocket.send(
                  JSON.stringify({
                    type: "command",
                    action: "agent.run",
                    payload: {
                      conversationId: canvasId,
                      canvasId,
                      sessionId: session.id,
                      prompt: "Say hello",
                      thinkingEffort: "high",
                    },
                  }),
                ),
              );
              streamSocket.on("message", (raw) => {
                const message = JSON.parse(raw.toString());
                if (
                  message.type === "command.ack" &&
                  message.action === "agent.run"
                ) {
                  acceptedRunId = message.payload.runId;
                  return;
                }
                if (!acceptedRunId || message.event?.runId !== acceptedRunId)
                  return;
                if (message.type === "event") events.push(message.event);
                if (
                  ["run.completed", "run.failed"].includes(message.event?.type)
                ) {
                  clearTimeout(timer);
                  resolve(events);
                }
              });
            },
          );
          expect(events.at(-1)).toMatchObject({
            type: "run.completed",
            performance: { requestCount: 1 },
            usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 },
            sessionStats: {
              usage: {
                sessionId: session.id,
                runCount: 1,
                usage: { totalTokens: 120 },
              },
            },
          });
          expect(
            events.filter((event) => event.type === "run.completed"),
          ).toHaveLength(1);
          expect(
            events.find((event) => event.type === "run.started"),
          ).toMatchObject({ sessionId: session.id });
          expect(
            events.every((event) => event.runId === events[0]?.runId),
          ).toBe(true);
          expect(
            events
              .filter((event) => event.type === "message.delta")
              .map((event) => event.delta)
              .join(""),
          ).toBe(reply);
          expect(
            events
              .filter((event) => event.type === "thinking.delta")
              .map((event) => event.delta),
          ).toEqual(["Check ", "the local history"]);
          await expect
            .poll(async () =>
              (await chatService.listMessages(user, session.id)).map(
                (message) => message.content,
              ),
            )
            .toEqual(["Say hello", reply]);
          const restoredStats = await server.inject({
            method: "GET",
            url: `/api/sessions/${session.id}/stats`,
          });
          expect(restoredStats.statusCode).toBe(200);
          expect(restoredStats.json()).toMatchObject({
            usage: {
              sessionId: session.id,
              runCount: 1,
              usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 },
            },
            performance: { sampleCount: 1 },
          });
          expect(
            (
              await server.inject({
                method: "GET",
                url: "/api/sessions/missing/stats",
              })
            ).statusCode,
          ).toBe(404);
          const savedMessages = await chatService.listMessages(
            user,
            session.id,
          );
          expect(savedMessages.at(-1)?.activityMeta).toEqual({
            status: "completed",
            startedAt: expect.any(Number),
            completedAt: expect.any(Number),
            durationMs: expect.any(Number),
          });
          expect(savedMessages.at(-1)?.contentBlocks).toEqual(
            expect.arrayContaining([
              {
                type: "thinking",
                thinking: "Check the local history",
                startedAt: expect.any(Number),
                durationMs: expect.any(Number),
              },
              expect.objectContaining({
                type: "context_status",
                status: expect.objectContaining({
                  breakdown: expect.objectContaining({ source: "estimated" }),
                }),
              }),
            ]),
          );
          const checkpoint = await checkpointer.getTuple({
            configurable: { thread_id: threadId },
          });
          expect(checkpoint?.checkpoint.channel_values.messages).toEqual(
            expect.arrayContaining([expect.objectContaining({ text: reply })]),
          );
        }),
      );
      for (const result of results)
        if (result.status === "rejected") throw result.reason;
      expect(started).toBe(concurrency);
    } finally {
      for (const socket of sockets) socket.close();
      await server.close();
      for (const session of sessions) {
        const { threadId } = await threadService.resolveOwnedSessionThread(
          user,
          session.id,
        );
        await checkpointer.deleteThread(threadId);
      }
      await store.stop();
      const { error } = await admin
        .from("projects")
        .delete()
        .eq("id", project.id);
      expect(error, "test project cleanup").toBeNull();
      closeSqlite(root);
      await rm(root, { recursive: true, force: true });
    }
  },
  45_000,
);
