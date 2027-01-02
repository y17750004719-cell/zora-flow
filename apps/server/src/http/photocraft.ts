import {
  PHOTOCRAFT_FILL_MAX_PNG_BYTES,
  PHOTOCRAFT_FILL_MAX_REFERENCES,
  PHOTOCRAFT_FILL_MAX_REFERENCE_BYTES,
  PHOTOCRAFT_MAX_PREVIEW_BYTES,
  PHOTOCRAFT_MAX_PROJECT_BYTES,
  PHOTOCRAFT_MIME,
  type PhotoCraftStatusResponse,
  photoCraftFillRequestSchema,
  photoCraftFillResponseSchema,
  photocraftSaveDocumentRequestSchema,
  photocraftStandaloneCreateDocRequestSchema,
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
import {
  PhotoCraftFillError,
  type PhotoCraftFillService,
} from "../features/editors/photocraft-fill-service.js";
import { JobServiceError } from "../features/jobs/job-service.js";
import { ProjectFolderError } from "../features/projects/project-folder-service.js";
import { isZodError, requireAuth } from "./route-helpers.js";

const prefix = "/api/editors/photocraft";
const params = z.object({ documentId: z.string().uuid() });

export function registerPhotoCraftRoutes(
  app: FastifyInstance,
  status: PhotoCraftStatusResponse | (() => PhotoCraftStatusResponse),
  auth: RequestAuthenticator,
  documents: PhotoCraftDocumentService,
) {
  app.get(`${prefix}/status`, async (_request, reply) =>
    reply
      .header("Cache-Control", "no-store")
      .send(typeof status === "function" ? status() : status),
  );

  function authorizedRequest(
    run: (
      request: FastifyRequest,
      reply: FastifyReply,
      user: AuthenticatedUser,
    ) => unknown,
  ) {
    return async (request: FastifyRequest, reply: FastifyReply) => {
      const user = await requireAuth(auth, request, reply);
      if (!user) return;
      reply.header("Cache-Control", "no-store");
      try {
        return await run(request, reply, user);
      } catch (error) {
        if (error instanceof ProjectFolderError)
          return reply
            .code(error.statusCode)
            .send({ error: { code: error.code, message: error.message } });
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
              code:
                isZodError(error) && request.method === "POST"
                  ? "invalid_design_document_request"
                  : "invalid_photocraft_snapshot",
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

  const authorized = (
    run: (
      request: FastifyRequest,
      reply: FastifyReply,
      user: AuthenticatedUser,
      id: string,
    ) => unknown,
  ) =>
    authorizedRequest((request, reply, user) =>
      run(request, reply, user, params.parse(request.params).documentId),
    );

  app.post(
    `${prefix}/standalone-documents`,
    authorizedRequest(async (request, reply, user) => {
      const { title, folderId } =
        photocraftStandaloneCreateDocRequestSchema.parse(request.body ?? {});
      return reply
        .code(201)
        .send(await documents.createBlankDocument(user.id, title, folderId));
    }),
  );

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

export function registerPhotoCraftFillRoutes(
  app: FastifyInstance,
  auth: RequestAuthenticator,
  service: PhotoCraftFillService,
) {
  function authorized(
    run: (
      request: FastifyRequest,
      reply: FastifyReply,
      user: AuthenticatedUser,
    ) => Promise<unknown>,
  ) {
    return async (request: FastifyRequest, reply: FastifyReply) => {
      reply.header("Cache-Control", "no-store");
      const user = await requireAuth(auth, request, reply);
      if (!user) return reply;
      try {
        return await run(request, reply, user);
      } catch (error) {
        if (
          error instanceof PhotoCraftFillError ||
          error instanceof JobServiceError
        )
          return reply
            .code(error.statusCode)
            .send({ error: { code: error.code, message: error.message } });
        if (isZodError(error) || error instanceof SyntaxError)
          return reply.code(400).send({
            error: {
              code: "invalid_photocraft_fill",
              message: "PhotoCraft 填充参数无效。",
            },
          });
        throw error;
      }
    };
  }

  app.post(
    `${prefix}/fill`,
    {
      bodyLimit:
        PHOTOCRAFT_FILL_MAX_PNG_BYTES * 2 +
        PHOTOCRAFT_FILL_MAX_REFERENCE_BYTES * PHOTOCRAFT_FILL_MAX_REFERENCES +
        64 * 1024,
    },
    authorized(async (request, reply, user) => {
      const invalid = (message: string) =>
        new PhotoCraftFillError(400, "invalid_photocraft_fill", message);
      if (!request.isMultipart())
        throw invalid("请提交 PhotoCraft 裁切图与蒙版。");
      const fields = new Map<string, Buffer>();
      const references: Buffer[] = [];
      let meta: string | undefined;
      for await (const part of request.parts({
        limits: {
          files: 2 + PHOTOCRAFT_FILL_MAX_REFERENCES,
          fields: 1,
          parts: 4 + PHOTOCRAFT_FILL_MAX_REFERENCES,
          fieldSize: 16 * 1024,
          fileSize: PHOTOCRAFT_FILL_MAX_PNG_BYTES,
        },
      })) {
        if (part.type === "field") {
          if (
            part.fieldname !== "meta" ||
            meta !== undefined ||
            part.valueTruncated ||
            typeof part.value !== "string"
          )
            throw invalid("PhotoCraft 填充元数据无效。");
          meta = part.value;
          continue;
        }
        const reference = part.fieldname === "reference";
        if (
          !reference &&
          (!["image", "mask"].includes(part.fieldname) ||
            fields.has(part.fieldname))
        )
          throw invalid("PhotoCraft 填充图片字段无效或重复。");
        if (reference && references.length >= PHOTOCRAFT_FILL_MAX_REFERENCES)
          throw invalid("PhotoCraft 参考图数量超限。");
        const max = reference
          ? PHOTOCRAFT_FILL_MAX_REFERENCE_BYTES
          : PHOTOCRAFT_FILL_MAX_PNG_BYTES;
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of part.file) {
          size += chunk.length;
          if (size <= max) chunks.push(chunk);
        }
        if (part.file.truncated || size > max)
          throw new PhotoCraftFillError(
            413,
            "fill_input_too_large",
            "PhotoCraft 填充图片超出大小限制。",
          );
        const bytes = Buffer.concat(chunks, size);
        if (reference) references.push(bytes);
        else fields.set(part.fieldname, bytes);
      }
      const image = fields.get("image");
      const mask = fields.get("mask");
      if (!meta || !image || !mask)
        throw invalid("PhotoCraft 填充缺少元数据、裁切图或蒙版。");
      const input = photoCraftFillRequestSchema.parse(JSON.parse(meta));
      const result = await service.submitFill(user, input, {
        image,
        mask,
        references,
      });
      return reply.code(201).send(photoCraftFillResponseSchema.parse(result));
    }),
  );

  app.get(
    `${prefix}/fill/:jobId/result`,
    authorized(async (request, reply, user) => {
      const { jobId } = z
        .object({ jobId: z.string().uuid() })
        .parse(request.params);
      const { png, crop } = await service.readFillResult(user, jobId);
      return reply
        .type("image/png")
        .header("X-Zora-Fill-Width", crop.width)
        .header("X-Zora-Fill-Height", crop.height)
        .header(
          "Access-Control-Expose-Headers",
          "X-Zora-Fill-Width, X-Zora-Fill-Height",
        )
        .send(png);
    }),
  );
}
