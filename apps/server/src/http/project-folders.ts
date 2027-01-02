import {
  projectFolderCreateRequestSchema,
  projectFolderMoveItemRequestSchema,
  projectFolderPinItemRequestSchema,
  projectFolderReorderRequestSchema,
  projectFolderUnfiledRequestSchema,
  projectFolderUpdateRequestSchema,
} from "@zora/shared";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { RequestAuthenticator } from "../database/user.js";
import {
  ProjectFolderError,
  type ProjectFolderService,
} from "../features/projects/project-folder-service.js";
import { isZodError, requireAuth, sendDomainError } from "./route-helpers.js";

const base = "/api/workspace/project-folders";
const folderParams = z.object({ id: z.string().uuid() });

export function registerProjectFolderRoutes(
  app: FastifyInstance,
  auth: RequestAuthenticator,
  service: ProjectFolderService,
) {
  function handler(
    run: (request: FastifyRequest, userId: string) => Promise<unknown>,
    status = 200,
  ) {
    return async (
      request: FastifyRequest,
      reply: Parameters<typeof sendDomainError>[0],
    ) => {
      reply.header("Cache-Control", "no-store");
      const user = await requireAuth(auth, request, reply);
      if (!user) return;
      try {
        return reply.code(status).send(await run(request, user.id));
      } catch (error) {
        if (error instanceof ProjectFolderError)
          return sendDomainError(reply, error.statusCode, {
            code: error.code,
            message: error.message,
          });
        if (isZodError(error))
          return sendDomainError(reply, 400, {
            code: "invalid_request",
            message: "文件夹参数无效。",
          });
        throw error;
      }
    };
  }

  app.get(
    "/api/workspace/project-tree",
    handler((_request, userId) => service.getTree(userId)),
  );
  app.post(
    base,
    handler(
      (request, userId) =>
        service.create(
          userId,
          projectFolderCreateRequestSchema.parse(request.body).name,
        ),
      201,
    ),
  );
  app.patch(
    `${base}/:id`,
    handler((request, userId) =>
      service.update(
        userId,
        folderParams.parse(request.params).id,
        projectFolderUpdateRequestSchema.parse(request.body),
      ),
    ),
  );
  app.delete(
    `${base}/:id`,
    handler((request, userId) =>
      service.remove(userId, folderParams.parse(request.params).id),
    ),
  );
  app.put(
    `${base}/reorder`,
    handler((request, userId) =>
      service.reorder(
        userId,
        projectFolderReorderRequestSchema.parse(request.body).folderIds,
      ),
    ),
  );
  app.put(
    `${base}/items/move`,
    handler((request, userId) => {
      const { itemKey, folderId } = projectFolderMoveItemRequestSchema.parse(
        request.body,
      );
      return service.move(userId, itemKey, folderId);
    }),
  );
  app.put(
    `${base}/items/pin`,
    handler((request, userId) => {
      const { itemKey, pinned } = projectFolderPinItemRequestSchema.parse(
        request.body,
      );
      return service.pin(userId, itemKey, pinned);
    }),
  );
  app.patch(
    `${base}/unfiled`,
    handler((request, userId) =>
      service.setUnfiled(
        userId,
        projectFolderUnfiledRequestSchema.parse(request.body).collapsed,
      ),
    ),
  );
}
