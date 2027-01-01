import {
  OPEN_PENCIL_FIG_MIME,
  OPEN_PENCIL_MAX_FIG_BYTES,
  type OpenPencilStatusResponse,
  openPencilCreateDocumentRequestSchema,
  openPencilSaveDocumentRequestSchema,
  openPencilStatusResponseSchema,
} from "@zora/shared";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type {
  AuthenticatedUser,
  RequestAuthenticator,
} from "../database/user.js";
import { InvalidFigError } from "../features/editors/fig-package.js";
import {
  OpenPencilDocumentError,
  type OpenPencilDocumentService,
} from "../features/editors/open-pencil-document-service.js";
import { isZodError, requireAuth, sendDomainError } from "./route-helpers.js";

const documentParams = z.object({ documentId: z.string().uuid() });
const projectParams = z.object({ projectId: z.string().uuid() });

export function registerOpenPencilRoutes(
  app: FastifyInstance,
  status: OpenPencilStatusResponse | (() => OpenPencilStatusResponse),
  options?: {
    auth: RequestAuthenticator;
    documents: OpenPencilDocumentService;
  },
) {
  app.get("/api/editors/open-pencil/status", async (_request, reply) => {
    return reply
      .header("Cache-Control", "no-store")
      .send(
        openPencilStatusResponseSchema.parse(
          typeof status === "function" ? status() : status,
        ),
      );
  });
  if (!options) return;
  const { auth, documents } = options;

  function authorized(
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
        if (error instanceof OpenPencilDocumentError) {
          return reply.code(error.statusCode).send({
            error: {
              code: error.code,
              message: error.message,
              ...(error.currentRevision === undefined
                ? {}
                : { currentRevision: error.currentRevision }),
            },
          });
        }
        if (error instanceof InvalidFigError)
          return sendDomainError(reply, 400, {
            code: "invalid_fig",
            message: error.message,
          });
        if (isZodError(error))
          return sendDomainError(reply, 400, {
            code: "invalid_design_document_request",
            message: "设计稿参数无效。",
          });
        throw error;
      }
    };
  }

  app.post(
    "/api/projects/:projectId/design-documents",
    {
      bodyLimit: OPEN_PENCIL_MAX_FIG_BYTES + 64 * 1024,
    },
    authorized(async (request, reply, user) => {
      const { projectId } = projectParams.parse(request.params);
      if (!request.isMultipart()) {
        const { title } = openPencilCreateDocumentRequestSchema.parse(
          request.body ?? {},
        );
        return reply
          .code(201)
          .send(await documents.createBlankDocument(user.id, projectId, title));
      }
      const upload = await request.file({
        limits: {
          fileSize: OPEN_PENCIL_MAX_FIG_BYTES,
          files: 1,
          fields: 0,
          parts: 2,
        },
      });
      if (
        !upload ||
        upload.fieldname !== "file" ||
        !/\.fig$/i.test(upload.filename)
      )
        return sendDomainError(reply, 400, {
          code: "invalid_fig",
          message: "请选择 .fig 文件。",
        });
      const bytes = await upload.toBuffer();
      const title =
        upload.filename
          .replace(/\.fig$/i, "")
          .trim()
          .slice(0, 200) || "未命名设计稿";
      return reply
        .code(201)
        .send(
          await documents.importFigDocument(user.id, projectId, title, bytes),
        );
    }),
  );

  app.get(
    "/api/design-documents/:documentId",
    authorized((request, reply, user) => {
      const { documentId } = documentParams.parse(request.params);
      return reply.send(documents.getDocument(user.id, documentId));
    }),
  );

  app.get(
    "/api/design-documents/:documentId/source",
    authorized(async (request, reply, user) => {
      const { documentId } = documentParams.parse(request.params);
      const { stream, document } = await documents.openDocumentSource(
        user.id,
        documentId,
      );
      return reply
        .type(OPEN_PENCIL_FIG_MIME)
        .header(
          "Content-Disposition",
          `attachment; filename="${documentId}.fig"`,
        )
        .header("X-Zora-Document-Revision", document.revision)
        .header("Access-Control-Expose-Headers", "X-Zora-Document-Revision")
        .send(stream);
    }),
  );

  void app.register(async (binary) => {
    binary.addContentTypeParser(
      [OPEN_PENCIL_FIG_MIME, "application/octet-stream"],
      { parseAs: "buffer", bodyLimit: OPEN_PENCIL_MAX_FIG_BYTES },
      (_request, body, done) => done(null, body),
    );
    function source(request: FastifyRequest) {
      if (!Buffer.isBuffer(request.body))
        throw new InvalidFigError("请提交 .fig 文件字节。");
      return request.body;
    }
    binary.put(
      "/api/design-documents/:documentId/source",
      {
        bodyLimit: OPEN_PENCIL_MAX_FIG_BYTES,
      },
      authorized(async (request, reply, user) => {
        const { documentId } = documentParams.parse(request.params);
        const query = z
          .object({ baseRevision: z.string(), commitId: z.string() })
          .parse(request.query);
        const save = openPencilSaveDocumentRequestSchema.parse({
          baseRevision: /^\d+$/.test(query.baseRevision)
            ? Number(query.baseRevision)
            : Number.NaN,
          commitId: query.commitId,
        });
        return reply.send(
          await documents.saveDocumentSource(
            user.id,
            documentId,
            save,
            source(request),
          ),
        );
      }),
    );
    binary.post(
      "/api/design-documents/:documentId/copy",
      {
        bodyLimit: OPEN_PENCIL_MAX_FIG_BYTES,
      },
      authorized(async (request, reply, user) => {
        const { documentId } = documentParams.parse(request.params);
        return reply
          .code(201)
          .send(
            await documents.duplicateAsCopy(
              user.id,
              documentId,
              source(request),
            ),
          );
      }),
    );
  });
}
