import {
  skillCreateRequestSchema,
  skillDetailResponseSchema,
  skillImportRequestSchema,
  skillListResponseSchema,
  skillUpdateRequestSchema,
  workspaceSkillListResponseSchema,
  workspaceSkillToggleRequestSchema,
} from "@zora/shared";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type {
  AuthenticatedUser,
  RequestAuthenticator,
} from "../database/user.js";
import { SkillImportError } from "../features/skills/skill-import-service.js";
import {
  type SkillService,
  SkillServiceError,
} from "../features/skills/skill-service.js";
import { requireAuth, sendDomainError } from "./route-helpers.js";

export async function registerSkillRoutes(
  app: FastifyInstance,
  options: {
    auth: RequestAuthenticator;
    skillService: SkillService;
  },
) {
  const service = options.skillService;
  async function handle(
    request: FastifyRequest,
    reply: FastifyReply,
    code: string,
    action: (user: AuthenticatedUser) => Promise<unknown>,
  ) {
    try {
      const user = await requireAuth(options.auth, request, reply);
      if (!user) return reply;
      return await action(user);
    } catch (error) {
      if (
        error instanceof Error &&
        error.name === "ZodError" &&
        "issues" in error
      )
        return reply
          .code(400)
          .send({ issues: error.issues, message: "Invalid request body" });
      request.log.error({ err: error }, code);
      const status =
        error instanceof SkillServiceError
          ? error.statusCode
          : error instanceof SkillImportError
            ? 400
            : 500;
      return sendDomainError(reply, status, {
        code:
          error instanceof SkillServiceError ||
          (error instanceof SkillImportError &&
            error.code.startsWith("import_"))
            ? error.code
            : code,
        message:
          error instanceof SkillServiceError ||
          error instanceof SkillImportError
            ? error.message
            : "Unable to complete skill operation.",
      });
    }
  }
  const id = (request: FastifyRequest) => (request.params as { id: string }).id;
  const skillId = (request: FastifyRequest) =>
    (request.params as { skillId: string }).skillId;

  app.get("/api/skills", (request, reply) =>
    handle(request, reply, "skill_query_failed", async (user) =>
      reply.send(
        skillListResponseSchema.parse({ skills: await service.list(user) }),
      ),
    ),
  );
  app.get("/api/skills/:id", (request, reply) =>
    handle(request, reply, "skill_query_failed", async (user) =>
      reply.send(
        skillDetailResponseSchema.parse({
          skill: await service.detail(user, id(request)),
        }),
      ),
    ),
  );
  app.get("/api/skills/:id/files", (request, reply) =>
    handle(request, reply, "skill_file_query_failed", async (user) =>
      reply.send({ files: await service.files(user, id(request)) }),
    ),
  );
  app.post("/api/skills", (request, reply) =>
    handle(request, reply, "skill_create_failed", async (user) =>
      reply.code(201).send(
        skillDetailResponseSchema.parse({
          skill: await service.create(
            user,
            skillCreateRequestSchema.parse(request.body),
          ),
        }),
      ),
    ),
  );
  app.post("/api/skills/import", (request, reply) =>
    handle(request, reply, "skill_import_failed", async (user) =>
      reply.code(201).send(
        skillDetailResponseSchema.parse({
          skill: await service.importUrl(
            user,
            skillImportRequestSchema.parse(request.body).url,
          ),
        }),
      ),
    ),
  );
  app.put("/api/skills/:id", (request, reply) =>
    handle(request, reply, "skill_update_failed", async (user) =>
      reply.send(
        skillDetailResponseSchema.parse({
          skill: await service.update(
            user,
            id(request),
            skillUpdateRequestSchema.parse(request.body),
          ),
        }),
      ),
    ),
  );
  app.delete("/api/skills/:id", (request, reply) =>
    handle(request, reply, "skill_delete_failed", async (user) => {
      await service.remove(user, id(request));
      return reply.code(204).send();
    }),
  );
  app.get("/api/workspaces/skills", (request, reply) =>
    handle(request, reply, "skill_query_failed", async (user) =>
      reply.send(
        workspaceSkillListResponseSchema.parse({
          skills: await service.listInstalled(user),
        }),
      ),
    ),
  );
  app.post("/api/workspaces/skills", (request, reply) =>
    handle(request, reply, "skill_install_failed", async (user) => {
      const input = z
        .object({ skillId: z.string().min(1) })
        .parse(request.body);
      await service.install(user, input.skillId);
      return reply.code(204).send();
    }),
  );
  app.delete("/api/workspaces/skills/:skillId", (request, reply) =>
    handle(request, reply, "skill_uninstall_failed", async (user) => {
      await service.uninstall(user, skillId(request));
      return reply.code(204).send();
    }),
  );
  app.patch("/api/workspaces/skills/:skillId", (request, reply) =>
    handle(request, reply, "skill_toggle_failed", async (user) => {
      await service.toggle(
        user,
        skillId(request),
        workspaceSkillToggleRequestSchema.parse(request.body).enabled,
      );
      return reply.code(204).send();
    }),
  );
}
