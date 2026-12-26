import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { isZodError, requireAuth, sendDomainError } from "./route-helpers.js";

import {
  agentEngineIdSchema,
  chatMessageCreateRequestSchema,
  messageCreateResponseSchema,
  messageListResponseSchema,
  sessionCreateResponseSchema,
  sessionListResponseSchema,
  sessionStatsSchema,
  thinkingEffortSchema,
} from "@zora/shared";

import type { RequestAuthenticator } from "../database/user.js";
import {
  type ChatService,
  ChatServiceError,
  type MessagePage,
} from "../features/chat/chat-service.js";

export async function registerChatRoutes(
  app: FastifyInstance,
  options: {
    auth: RequestAuthenticator;
    chatService: ChatService;
  },
) {
  // List sessions for a canvas
  app.get<{ Params: { canvasId: string } }>(
    "/api/canvases/:canvasId/sessions",
    async (request, reply) => {
      try {
        const user = await requireAuth(options.auth, request, reply);
        if (!user) return reply;

        const sessions = await options.chatService.listSessions(
          user,
          request.params.canvasId,
        );

        return reply
          .code(200)
          .send(sessionListResponseSchema.parse({ sessions }));
      } catch (error) {
        return sendChatError(error, reply);
      }
    },
  );

  // Create a new session
  app.post<{ Params: { canvasId: string } }>(
    "/api/canvases/:canvasId/sessions",
    async (request, reply) => {
      try {
        const user = await requireAuth(options.auth, request, reply);
        if (!user) return reply;

        const body = request.body as { title?: string } | undefined;
        const session = await options.chatService.createSession(
          user,
          request.params.canvasId,
          body?.title,
        );

        return reply
          .code(201)
          .send(sessionCreateResponseSchema.parse({ session }));
      } catch (error) {
        return sendChatError(error, reply);
      }
    },
  );

  // Update session title
  app.patch<{ Params: { sessionId: string } }>(
    "/api/sessions/:sessionId",
    async (request, reply) => {
      try {
        const user = await requireAuth(options.auth, request, reply);
        if (!user) return reply;

        const { title, ...binding } = z
          .object({
            title: z.string().optional(),
            agentAccountId: z.string().min(1).nullish(),
            agentEngine: z
              .custom<import("@zora/shared").AgentEngineId>(
                (value) => agentEngineIdSchema.safeParse(value).success,
              )
              .optional(),
            agentModel: z.string().min(1).nullish(),
            reasoningEffort: z
              .custom<import("@zora/shared").ThinkingEffort>(
                (value) => thinkingEffortSchema.safeParse(value).success,
              )
              .nullish(),
          })
          .parse(request.body ?? {});
        if (Object.keys(binding).length) {
          await options.chatService.updateSessionAgentBinding(
            user,
            request.params.sessionId,
            binding,
          );
        }
        if (title) {
          await options.chatService.updateSessionTitle(
            user,
            request.params.sessionId,
            title,
          );
        }

        return reply.code(200).send({ ok: true });
      } catch (error) {
        return sendChatError(error, reply);
      }
    },
  );

  // Delete a session
  app.delete<{ Params: { sessionId: string } }>(
    "/api/sessions/:sessionId",
    async (request, reply) => {
      try {
        const user = await requireAuth(options.auth, request, reply);
        if (!user) return reply;

        await options.chatService.deleteSession(user, request.params.sessionId);

        return reply.code(200).send({ ok: true });
      } catch (error) {
        return sendChatError(error, reply);
      }
    },
  );

  // Read lifetime usage and recent performance for a session
  app.get<{ Params: { sessionId: string } }>(
    "/api/sessions/:sessionId/stats",
    async (request, reply) => {
      try {
        const user = await requireAuth(options.auth, request, reply);
        if (!user) return reply;
        const stats = await options.chatService.getSessionStats(
          user,
          request.params.sessionId,
        );
        return reply.code(200).send(sessionStatsSchema.parse(stats));
      } catch (error) {
        return sendChatError(error, reply);
      }
    },
  );

  // The unpaged response remains available for existing clients.
  app.get<{
    Params: { sessionId: string };
    Querystring: Record<string, unknown>;
  }>("/api/sessions/:sessionId/messages", async (request, reply) => {
    try {
      const user = await requireAuth(options.auth, request, reply);
      if (!user) return reply;
      const { sessionId } = request.params;
      const page = parseMessagePage(request.query);
      const response = page
        ? await options.chatService.listMessagePage(user, sessionId, page)
        : { messages: await options.chatService.listMessages(user, sessionId) };

      request.log.info(
        {
          sessionId: request.params.sessionId,
          count: response.messages.length,
        },
        "chat.listMessages OK",
      );
      return reply.code(200).send(messageListResponseSchema.parse(response));
    } catch (error) {
      request.log.error(
        { sessionId: request.params.sessionId, err: error },
        "chat.listMessages FAILED",
      );
      return sendChatError(error, reply);
    }
  });

  // Create a message
  app.post<{ Params: { sessionId: string } }>(
    "/api/sessions/:sessionId/messages",
    { bodyLimit: 10 * 1024 * 1024 }, // 10 MB — messages may include base64 image data from canvas selections
    async (request, reply) => {
      try {
        const user = await requireAuth(options.auth, request, reply);
        if (!user) return reply;

        const input = chatMessageCreateRequestSchema.parse(request.body);
        const message = await options.chatService.createMessage(
          user,
          request.params.sessionId,
          input,
        );

        request.log.info(
          {
            sessionId: request.params.sessionId,
            role: input.role,
            messageId: message.id,
          },
          "chat.createMessage OK",
        );
        return reply
          .code(201)
          .send(messageCreateResponseSchema.parse({ message }));
      } catch (error) {
        request.log.error(
          { sessionId: request.params.sessionId, err: error },
          "chat.createMessage FAILED",
        );
        return sendChatError(error, reply);
      }
    },
  );
}

function parseMessagePage(
  query: Record<string, unknown>,
): MessagePage | undefined {
  const { limit, before, after, messageId } = query;
  if ([limit, before, after, messageId].every((value) => value === undefined))
    return;
  const invalid = () =>
    new ChatServiceError("chat_error", "Invalid message page.", 400);
  if (
    limit !== undefined &&
    (typeof limit !== "string" || !/^(?:[1-9][0-9]?|100)$/.test(limit))
  )
    throw invalid();
  if (
    [before, after, messageId].filter((value) => value !== undefined).length > 1
  )
    throw invalid();
  const page: MessagePage = { limit: Number(limit ?? 40) };
  if (messageId !== undefined) {
    if (
      typeof messageId !== "string" ||
      !messageId.length ||
      messageId.length > 256
    )
      throw invalid();
    page.messageId = messageId;
  }
  const cursorKind = before !== undefined ? "before" : "after";
  const cursor = query[cursorKind];
  if (cursor !== undefined) {
    if (typeof cursor !== "string" || cursor.length > 512) throw invalid();
    let parsed: unknown;
    try {
      parsed = JSON.parse(cursor);
    } catch {
      throw invalid();
    }
    if (
      !Array.isArray(parsed) ||
      parsed.length !== 2 ||
      typeof parsed[0] !== "string" ||
      !Number.isFinite(Date.parse(parsed[0])) ||
      typeof parsed[1] !== "string" ||
      !parsed[1].length ||
      parsed[1].length > 256
    )
      throw invalid();
    page[cursorKind] = [parsed[0], parsed[1]];
  }
  return page;
}

function sendChatError(error: unknown, reply: FastifyReply) {
  if (error instanceof ChatServiceError) {
    return sendDomainError(reply, error.statusCode, {
      code: error.code,
      message: error.message,
    });
  }

  if (isZodError(error)) {
    return reply.code(400).send({
      issues: error.issues,
      message: "Invalid request body",
    });
  }

  return sendDomainError(reply, 500, {
    code: "application_error",
    message: "Internal server error.",
  });
}
