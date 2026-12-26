import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import type { PendingQuestionRegistry } from "../agent/pending-question-registry.js";
import {
  isZodError,
  sendDomainError,
  sendUnauthorized,
} from "./route-helpers.js";

import {
  runCancelResponseSchema,
  runCreateRequestSchema,
  runCreateResponseSchema,
} from "@zora/shared";

import { AgentRunnerDisabledError } from "../agent/runners/registry.js";
import type { AgentRunService } from "../agent/runtime.js";
import type { RequestAuthenticator } from "../database/user.js";
import {
  type AgentRunMetadataService,
  AgentRunPersistenceError,
} from "../features/agent-runs/agent-run-service.js";
import type { ViewerService } from "../features/bootstrap/ensure-user-foundation.js";
import {
  type ThreadService,
  ThreadServiceError,
} from "../features/chat/thread-service.js";
import type { SettingsService } from "../features/settings/settings-service.js";

export async function registerRunRoutes(
  app: FastifyInstance,
  agentRuns: AgentRunService,
  options: {
    pendingQuestions?: PendingQuestionRegistry;
    resolveAgentEngine?: AgentRunService["resolveEngine"];
    agentRunMetadataService?: AgentRunMetadataService;
    auth?: RequestAuthenticator;
    settingsService?: SettingsService;
    threadService?: ThreadService;
    viewerService?: ViewerService;
  } = {},
) {
  app.get(
    "/api/sessions/:sessionId/questions/pending",
    async (request, reply) => {
      const user = await options.auth?.authenticate(request);
      if (!user) return sendUnauthorized(reply);
      const { sessionId } = request.params as { sessionId: string };
      if (!options.threadService)
        return reply.code(503).send({ status: "unavailable" });
      try {
        await options.threadService.resolveOwnedSessionThread(user, sessionId);
      } catch (error) {
        if (error instanceof ThreadServiceError)
          return sendDomainError(reply, error.statusCode, {
            code: error.code,
            message: error.message,
          });
        throw error;
      }
      return {
        pendingQuestions:
          options.pendingQuestions?.listPendingForSession(user.id, sessionId) ??
          [],
      };
    },
  );
  app.get(
    "/api/agent/runs/:runId/questions/pending",
    async (request, reply) => {
      const user = await options.auth?.authenticate(request);
      if (!user) return sendUnauthorized(reply);
      const { runId } = request.params as { runId: string };
      return {
        pendingQuestions:
          options.pendingQuestions?.listPendingForRun(user.id, runId) ?? [],
      };
    },
  );
  app.post(
    "/api/agent/runs/:runId/questions/:questionId/answer",
    async (request, reply) => {
      const user = await options.auth?.authenticate(request);
      if (!user) return sendUnauthorized(reply);
      const parsed = z
        .object({
          sessionId: z.string().min(1),
          action: z.enum(["submit", "cancel"]),
          answers: z.unknown().optional(),
        })
        .safeParse(request.body);
      if (!parsed.success) return reply.code(400).send({ status: "invalid" });
      const { runId, questionId } = request.params as {
        runId: string;
        questionId: string;
      };
      const status =
        options.pendingQuestions?.resolveAnswer({
          ...parsed.data,
          userId: user.id,
          runId,
          questionId,
        }) ?? "not_found";
      return reply
        .code(
          status === "ok" || status === "already_resolved"
            ? 200
            : status === "forbidden"
              ? 403
              : status === "invalid"
                ? 400
                : 404,
        )
        .send({ status: status === "ok" ? "accepted" : status });
    },
  );

  app.post("/api/agent/runs", async (request, reply) => {
    try {
      const payload = runCreateRequestSchema.parse(request.body);
      const hasAuthorization = hasBearerAuthorization(
        request.headers.authorization,
      );
      const authenticatedUser =
        hasAuthorization && options?.auth
          ? await options.auth.authenticate(request)
          : null;

      if (hasAuthorization && !authenticatedUser) {
        return sendUnauthorized(reply);
      }

      const sessionThread =
        authenticatedUser && options?.threadService
          ? await options.threadService.resolveOwnedSessionThread(
              authenticatedUser,
              payload.sessionId,
            )
          : null;

      // Resolve per-workspace model if auth context is available
      const engine =
        options.resolveAgentEngine?.(payload.agentEngine) ??
        payload.agentEngine ??
        "builtin";
      let model: string | undefined;
      if (
        engine === "builtin" &&
        authenticatedUser &&
        options.settingsService &&
        options.viewerService
      ) {
        try {
          const viewer =
            await options.viewerService.ensureViewer(authenticatedUser);
          const settings = await options.settingsService.getWorkspaceSettings(
            authenticatedUser,
            viewer.workspace.id,
          );
          model = settings.defaultModel;
        } catch {
          // Fall through to server default model if settings lookup fails
        }
      }

      const resolvedModel = payload.model ?? model;
      const response = runCreateResponseSchema.parse(
        agentRuns.createRun(payload, {
          ...(authenticatedUser
            ? {
                accessToken: authenticatedUser.accessToken,
                userId: authenticatedUser.id,
              }
            : {}),
          ...(resolvedModel ? { model: resolvedModel } : {}),
          ...(sessionThread ? { threadId: sessionThread.threadId } : {}),
        }),
      );

      if (sessionThread && options.agentRunMetadataService) {
        await options.agentRunMetadataService.createAcceptedRun({
          ...(resolvedModel ? { model: resolvedModel } : {}),
          runId: response.runId,
          sessionId: payload.sessionId,
          threadId: sessionThread.threadId,
        });
      }

      return reply.code(202).send(response);
    } catch (error) {
      if (error instanceof AgentRunnerDisabledError) {
        return sendDomainError(reply, 409, {
          code: error.code,
          message: error.message,
        });
      }
      if (error instanceof ThreadServiceError) {
        return sendDomainError(reply, error.statusCode, {
          code: error.code,
          message: error.message,
        });
      }

      if (error instanceof AgentRunPersistenceError) {
        return sendDomainError(reply, error.statusCode, {
          code: error.code,
          message: error.message,
        });
      }

      return handleZodError(error, reply);
    }
  });

  app.post("/api/agent/runs/:runId/cancel", async (request, reply) => {
    const { runId } = request.params as { runId: string };
    const canceledRun = agentRuns.cancelRun(runId);

    if (!canceledRun) {
      return reply.code(404).send({
        message: `Run not found: ${runId}`,
      });
    }

    const response = runCancelResponseSchema.parse(canceledRun);
    return reply.code(202).send(response);
  });
}

function hasBearerAuthorization(
  authorizationHeader: string | string[] | undefined,
) {
  return typeof authorizationHeader === "string"
    ? authorizationHeader.trim().toLowerCase().startsWith("bearer ")
    : false;
}

function handleZodError(error: unknown, reply: FastifyReply) {
  if (isZodError(error)) {
    return reply.code(400).send({
      issues: error.issues,
      message: "Invalid request body",
    });
  }

  throw error;
}
