import type { FastifyInstance, FastifyReply } from "fastify";
import { isZodError, requireAuth, sendDomainError } from "./route-helpers.js";

import {
  projectCreateRequestSchema,
  projectCreateResponseSchema,
  projectListResponseSchema,
  projectUpdateRequestSchema,
} from "@zora/shared";
import { z } from "zod";

import type { RequestAuthenticator } from "../database/user.js";
import { ProjectFolderError } from "../features/projects/project-folder-service.js";
import {
  type ProjectService,
  ProjectServiceError,
} from "../features/projects/project-service.js";

export async function registerProjectRoutes(
  app: FastifyInstance,
  options: {
    auth: RequestAuthenticator;
    projectService: ProjectService;
  },
) {
  app.get("/api/projects/:projectId", async (request, reply) => {
    try {
      const user = await requireAuth(options.auth, request, reply);
      if (!user) return reply;

      const { projectId } = request.params as { projectId: string };
      const project = await options.projectService.getProject(user, projectId);
      return reply.code(200).send({ project });
    } catch (error) {
      return sendProjectError(error, reply, "project_query_failed");
    }
  });

  app.get("/api/projects", async (request, reply) => {
    try {
      const user = await requireAuth(options.auth, request, reply);
      if (!user) return reply;

      const projects = await options.projectService.listProjects(user);
      request.log.info(
        {
          projects: projects.map((project) => ({
            id: project.id,
            name: project.name,
          })),
        },
        "projects.list succeeded",
      );
      return reply
        .code(200)
        .send(projectListResponseSchema.parse({ projects }));
    } catch (error) {
      return sendProjectError(error, reply, "project_query_failed");
    }
  });

  app.delete("/api/projects/:projectId", async (request, reply) => {
    try {
      const user = await requireAuth(options.auth, request, reply);
      if (!user) return reply;

      const { projectId } = request.params as { projectId: string };
      const { permanent } = z
        .object({ permanent: z.enum(["true", "false"]).optional() })
        .parse(request.query);
      await options.projectService.archiveProject(
        user,
        projectId,
        permanent === "true",
      );
      return reply.code(204).send();
    } catch (error) {
      return sendProjectError(error, reply, "application_error");
    }
  });

  app.post("/api/projects", async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    try {
      const user = await requireAuth(options.auth, request, reply);
      if (!user) return reply;

      const payload = projectCreateRequestSchema.parse(request.body);
      const project = await options.projectService.createProject(user, payload);

      return reply.code(201).send(
        projectCreateResponseSchema.parse({
          project,
        }),
      );
    } catch (error) {
      if (isZodError(error)) {
        return reply.code(400).send({
          issues: error.issues,
          message: "Invalid request body",
        });
      }

      return sendProjectError(error, reply, "project_create_failed");
    }
  });

  app.patch("/api/projects/:projectId", async (request, reply) => {
    try {
      const user = await requireAuth(options.auth, request, reply);
      if (!user) return reply;

      const { projectId } = request.params as { projectId: string };
      const payload = projectUpdateRequestSchema.parse(request.body);
      await options.projectService.updateProject(user, projectId, payload);

      return reply.code(204).send();
    } catch (error) {
      if (isZodError(error)) {
        return reply.code(400).send({
          issues: error.issues,
          message: "Invalid request body",
        });
      }

      return sendProjectError(error, reply, "project_update_failed");
    }
  });

  app.put<{ Params: { projectId: string } }>(
    "/api/projects/:projectId/thumbnail",
    { bodyLimit: 2 * 1024 * 1024 }, // 2 MB for thumbnails
    async (request, reply) => {
      try {
        const user = await requireAuth(options.auth, request, reply);
        if (!user) return reply;

        const file = await request.file();
        if (!file) {
          return sendDomainError(reply, 400, {
            code: "upload_failed",
            message: "No file uploaded.",
          });
        }

        const buffer = await file.toBuffer();
        const mimeType = file.mimetype || "image/webp";

        const result = await options.projectService.saveThumbnail(
          user,
          request.params.projectId,
          buffer,
          mimeType,
        );

        return reply.code(200).send(result);
      } catch (error) {
        request.log.error({ err: error }, "thumbnail upload error");
        return sendProjectError(error, reply, "project_create_failed");
      }
    },
  );
}

function sendProjectError(
  error: unknown,
  reply: FastifyReply,
  fallbackCode:
    | "application_error"
    | "project_create_failed"
    | "project_query_failed"
    | "project_update_failed",
) {
  if (isZodError(error))
    return reply
      .code(400)
      .send({ message: "Invalid request", issues: error.issues });
  if (
    error instanceof ProjectServiceError ||
    error instanceof ProjectFolderError
  ) {
    return sendDomainError(reply, error.statusCode, {
      code: error.code,
      message: error.message,
    });
  }

  return sendDomainError(reply, 500, {
    code: fallbackCode,
    message:
      fallbackCode === "project_query_failed"
        ? "Unable to load projects."
        : fallbackCode === "project_update_failed"
          ? "Unable to update project."
          : "Unable to create project.",
  });
}
