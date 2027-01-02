import {
  OPEN_PENCIL_FIG_MIME,
  OPEN_PENCIL_MAX_FIG_BYTES,
  type OpenPencilStatusResponse,
  designDocumentRenameRequestSchema,
  openPencilCreateDocumentRequestSchema,
  openPencilSaveDocumentRequestSchema,
  openPencilStandaloneCreateDocRequestSchema,
  openPencilStandaloneCreateDocResponseSchema,
  openPencilStandaloneWorkspaceResponseSchema,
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
import {
  PhotoCraftDocumentError,
  type PhotoCraftDocumentService,
} from "../features/editors/photocraft-document-service.js";
import { ProjectFolderError } from "../features/projects/project-folder-service.js";
import {
  type ProjectService,
  ProjectServiceError,
} from "../features/projects/project-service.js";
import { isZodError, requireAuth, sendDomainError } from "./route-helpers.js";

const documentParams = z.object({ documentId: z.string().uuid() });
const projectParams = z.object({ projectId: z.string().uuid() });

export function registerOpenPencilRoutes(
  app: FastifyInstance,
  status: OpenPencilStatusResponse | (() => OpenPencilStatusResponse),
  options?: {
    auth: RequestAuthenticator;
    documents: OpenPencilDocumentService;
    projects?: ProjectService;
    photoCraftDocuments?: PhotoCraftDocumentService;
    defaultModel?: string;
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
      reply.header("Cache-Control", "no-store");
      const user = await requireAuth(auth, request, reply);
      if (!user) return;
      try {
        return await run(request, reply, user);
      } catch (error) {
        if (
          error instanceof ProjectFolderError ||
          error instanceof ProjectServiceError
        )
          return sendDomainError(reply, error.statusCode, {
            code: error.code,
            message: error.message,
          });
        if (
          error instanceof OpenPencilDocumentError ||
          error instanceof PhotoCraftDocumentError
        ) {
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

  const projects = options.projects;
  if (projects) {
    app.post(
      "/api/editors/open-pencil/standalone-workspace",
      authorized(async (_request, reply, user) =>
        reply.send(
          openPencilStandaloneWorkspaceResponseSchema.parse(
            await projects.ensureOpenPencilStandaloneWorkspace(user),
          ),
        ),
      ),
    );
    app.post(
      "/api/editors/open-pencil/standalone-documents",
      authorized(async (request, reply, user) => {
        const { title, folderId } =
          openPencilStandaloneCreateDocRequestSchema.parse(request.body ?? {});
        const { projectId, canvasId } =
          await projects.ensureOpenPencilStandaloneWorkspace(user);
        const document = await documents.createBlankDocument(
          user.id,
          projectId,
          title,
          {
            awaitPreview: true,
            canvas: { canvasId, runId: "standalone-create" },
            ...(folderId
              ? {
                  folder: {
                    id: folderId,
                    ...(options.defaultModel
                      ? { defaultModel: options.defaultModel }
                      : {}),
                  },
                }
              : {}),
          },
        );
        return reply.code(201).send(
          openPencilStandaloneCreateDocResponseSchema.parse({
            document,
            projectId,
            canvasId,
          }),
        );
      }),
    );
  }

  async function mutateDocument<T>(
    openPencil: () => Promise<T>,
    photoCraft: (service: PhotoCraftDocumentService) => Promise<unknown>,
  ) {
    try {
      return await openPencil();
    } catch (error) {
      if (
        !(error instanceof OpenPencilDocumentError) ||
        error.statusCode !== 404 ||
        !options?.photoCraftDocuments
      )
        throw error;
      return photoCraft(options.photoCraftDocuments);
    }
  }
  app.patch(
    "/api/design-documents/:documentId",
    authorized(async (request, reply, user) => {
      const { documentId } = documentParams.parse(request.params);
      const { title } = designDocumentRenameRequestSchema.parse(request.body);
      const document = await mutateDocument(
        () => documents.renameDocument(user.id, documentId, title),
        (service) => service.renameDocument(user.id, documentId, title),
      );
      return reply.send(document);
    }),
  );
  app.delete(
    "/api/design-documents/:documentId",
    authorized(async (request, reply, user) => {
      const { documentId } = documentParams.parse(request.params);
      await mutateDocument(
        () => documents.deleteDocument(user.id, documentId),
        (service) => service.deleteDocument(user.id, documentId),
      );
      return reply.code(204).send();
    }),
  );

  app.post(
    "/api/projects/:projectId/design-documents",
    {
      bodyLimit: OPEN_PENCIL_MAX_FIG_BYTES + 64 * 1024,
    },
    authorized(async (request, reply, user) => {
      const { projectId } = projectParams.parse(request.params);
      const { canvasId } = z
        .object({ canvasId: z.string().uuid().optional() })
        .parse(request.query);
      const save = canvasId
        ? {
            awaitPreview: true,
            canvas: { canvasId, runId: "standalone-promote" },
          }
        : undefined;
      if (!request.isMultipart()) {
        const { title } = openPencilCreateDocumentRequestSchema.parse(
          request.body ?? {},
        );
        return reply
          .code(201)
          .send(
            await documents.createBlankDocument(
              user.id,
              projectId,
              title,
              save,
            ),
          );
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
          await documents.importFigDocument(
            user.id,
            projectId,
            title,
            bytes,
            save,
          ),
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
