import type { FastifyInstance, FastifyReply } from "fastify";
import { requireAuth, sendDomainError } from "./route-helpers.js";

import {
  canvasSaveResponseSchema,
  workflowCanvasGetResponseSchema,
  workflowCanvasSaveRequestSchema,
} from "@zora/shared";

import type { RequestAuthenticator } from "../database/user.js";
import { CanvasServiceError } from "../features/canvas/canvas-service-error.js";
import type { WorkflowCanvasService } from "../features/canvas/workflow-canvas-service.js";

export async function registerWorkflowCanvasRoutes(
  app: FastifyInstance,
  options: {
    auth: RequestAuthenticator;
    workflowCanvasService: WorkflowCanvasService;
  },
) {
  app.get<{
    Params: { canvasId: string };
    Querystring: { recoverJobs?: "true" | "false" };
  }>(
    "/api/workflow-canvases/:canvasId",
    {
      schema: {
        querystring: {
          type: "object",
          properties: {
            recoverJobs: { type: "string", enum: ["true", "false"] },
          },
          additionalProperties: false,
        },
      },
    },
    async (request, reply) => {
      try {
        const user = await requireAuth(options.auth, request, reply);
        if (!user) return reply;
        const canvas = await options.workflowCanvasService.getCanvas(
          user,
          request.params.canvasId,
          request.query.recoverJobs === "true",
        );
        return reply
          .code(200)
          .send(workflowCanvasGetResponseSchema.parse({ canvas }));
      } catch (error) {
        return sendCanvasError(error, reply);
      }
    },
  );

  app.put<{ Params: { canvasId: string } }>(
    "/api/workflow-canvases/:canvasId",
    { bodyLimit: 50 * 1024 * 1024 },
    async (request, reply) => {
      try {
        const user = await requireAuth(options.auth, request, reply);
        if (!user) return reply;
        const payload = workflowCanvasSaveRequestSchema.parse(request.body);
        const result = await options.workflowCanvasService.saveCanvasContent(
          user,
          request.params.canvasId,
          payload.content,
          payload.expectedVersion,
        );
        return reply.code(200).send(
          canvasSaveResponseSchema.parse({
            ok: true,
            version: result.version,
          }),
        );
      } catch (error) {
        return sendCanvasError(error, reply);
      }
    },
  );
}

function sendCanvasError(error: unknown, reply: FastifyReply) {
  if (error instanceof CanvasServiceError) {
    return sendDomainError(reply, error.statusCode, {
      code: error.code,
      message: error.message,
    });
  }
  if (
    error instanceof Error &&
    error.name === "ZodError" &&
    "issues" in error
  ) {
    return reply.code(400).send({
      issues: error.issues,
      message: "Invalid workflow canvas request",
    });
  }
  return sendDomainError(reply, 500, {
    code: "application_error",
    message: "Internal server error.",
  });
}
