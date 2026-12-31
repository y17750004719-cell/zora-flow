import {
  PHOTOCRAFT_MAX_PREVIEW_BYTES,
  PHOTOCRAFT_MAX_PROJECT_BYTES,
  PHOTOCRAFT_MIME,
  type PhotoCraftStatusResponse,
  photocraftSaveDocumentRequestSchema,
} from "@zora/shared";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type {
  AuthenticatedUser,
  RequestAuthenticator,
} from "../database/user.js";
import { InvalidPhotoCraftPackageError } from "../features/editors/pcraft-package.js";
import {
  PhotoCraftDocumentError,
  type PhotoCraftDocumentService,
} from "../features/editors/photocraft-document-service.js";
import { isZodError, requireAuth } from "./route-helpers.js";

const prefix = "/api/editors/photocraft";
const params = z.object({ documentId: z.string().uuid() });

export function registerPhotoCraftRoutes(
  app: FastifyInstance,
  status: PhotoCraftStatusResponse,
  auth: RequestAuthenticator,
  documents: PhotoCraftDocumentService,
) {
  app.get(`${prefix}/status`, async (_request, reply) =>
    reply.header("Cache-Control", "no-store").send(status),
  );

  function authorized(
    run: (
      request: FastifyRequest,
      reply: FastifyReply,
      user: AuthenticatedUser,
      id: string,
    ) => unknown,
  ) {
    return async (request: FastifyRequest, reply: FastifyReply) => {
      const user = await requireAuth(auth, request, reply);
      if (!user) return;
      reply.header("Cache-Control", "no-store");
      try {
        return await run(
          request,
          reply,
          user,
          params.parse(request.params).documentId,
        );
      } catch (error) {
        if (error instanceof PhotoCraftDocumentError)
          return reply.code(error.statusCode).send({
            error: {
              code: error.code,
              message: error.message,
              currentRevision: error.currentRevision,
            },
          });
        if (error instanceof InvalidPhotoCraftPackageError || isZodError(error))
          return reply.code(400).send({
            error: {
              code: "invalid_photocraft_snapshot",
              message:
                error instanceof InvalidPhotoCraftPackageError
                  ? error.message
                  : "PhotoCraft 设计稿参数无效。",
            },
          });
        throw error;
      }
    };
  }

  const path = `${prefix}/documents/:documentId`;
  app.get(
    path,
    authorized((_request, reply, user, id) =>
      reply.send(documents.getDocument(user.id, id)),
    ),
  );
  app.get(
    `${path}/source`,
    authorized(async (_request, reply, user, id) => {
      const { document, stream } = await documents.openDocumentSource(
        user.id,
        id,
      );
      return reply
        .type(PHOTOCRAFT_MIME)
        .header("Content-Disposition", `attachment; filename="${id}.pcraft"`)
        .header("X-Zora-Document-Revision", document.revision)
        .header("Access-Control-Expose-Headers", "X-Zora-Document-Revision")
        .send(stream);
    }),
  );
  app.put(
    `${path}/snapshot`,
    {
      bodyLimit:
        PHOTOCRAFT_MAX_PROJECT_BYTES + PHOTOCRAFT_MAX_PREVIEW_BYTES + 64 * 1024,
    },
    authorized(async (request, reply, user, id) => {
      const query = z
        .object({
          projectId: z.string(),
          title: z.string(),
          baseRevision: z.string().regex(/^\d+$/),
          commitId: z.string(),
        })
        .parse(request.query);
      const save = photocraftSaveDocumentRequestSchema.parse({
        ...query,
        baseRevision: Number(query.baseRevision),
      });
      if (!request.isMultipart())
        throw new InvalidPhotoCraftPackageError(
          "请提交 PhotoCraft 工程与 PNG 预览。",
        );

      let project: Buffer | undefined;
      let preview: Buffer | undefined;
      for await (const part of request.parts({
        limits: {
          files: 2,
          fields: 0,
          parts: 3,
          fileSize: PHOTOCRAFT_MAX_PROJECT_BYTES,
        },
      })) {
        if (
          part.type !== "file" ||
          !["project", "preview"].includes(part.fieldname)
        )
          throw new InvalidPhotoCraftPackageError("PhotoCraft 快照字段无效。");
        const isPreview = part.fieldname === "preview";
        if (isPreview ? preview : project)
          throw new InvalidPhotoCraftPackageError("PhotoCraft 快照字段重复。");
        const limit = isPreview
          ? PHOTOCRAFT_MAX_PREVIEW_BYTES
          : PHOTOCRAFT_MAX_PROJECT_BYTES;
        const chunks: Buffer[] = [];
        let received = 0;
        for await (const chunk of part.file) {
          received += chunk.length;
          if (received <= limit) chunks.push(chunk);
        }
        if (received > limit || part.file.truncated)
          throw new PhotoCraftDocumentError(
            413,
            "snapshot_too_large",
            "PhotoCraft 快照超出大小限制。",
          );
        const bytes = Buffer.concat(chunks, received);
        if (isPreview) preview = bytes;
        else project = bytes;
      }
      if (!project || !preview)
        throw new InvalidPhotoCraftPackageError(
          "PhotoCraft 快照缺少源稿或 PNG 预览。",
        );
      return reply.send(
        await documents.saveDocumentSnapshot(
          user.id,
          id,
          save,
          project,
          preview,
        ),
      );
    }),
  );
}
