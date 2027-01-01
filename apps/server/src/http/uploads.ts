import { createHash } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { fileTypeFromBuffer } from "file-type";
import { requireAuth, sendDomainError } from "./route-helpers.js";

import {
  assetSignedUrlResponseSchema,
  uploadResponseSchema,
} from "@zora/shared";

import type { RequestAuthenticator } from "../database/user.js";
import type { ViewerService } from "../features/bootstrap/ensure-user-foundation.js";
import { createImagePreviews } from "../features/uploads/image-previews.js";
import {
  type OpenAssetFile,
  type UploadService,
  UploadServiceError,
  readLocalAsset,
} from "../features/uploads/upload-service.js";
import { ALLOWED_IMAGE_TYPES } from "../lib/file-validation.js";

const ALLOWED_MIME_TYPES = new Set<string>(ALLOWED_IMAGE_TYPES);

export async function registerUploadRoutes(
  app: FastifyInstance,
  options: {
    auth: RequestAuthenticator;
    localStorageRoot?: string;
    uploadService: UploadService;
    viewerService: ViewerService;
  },
) {
  // Upload a file
  app.post("/api/uploads", async (request, reply) => {
    try {
      const user = await requireAuth(options.auth, request, reply);
      if (!user) return reply;

      const file = await request.file();
      if (!file) {
        return sendDomainError(reply, 400, {
          code: "upload_failed",
          message: "No file provided.",
        });
      }

      const mimeType = file.mimetype;
      if (!ALLOWED_MIME_TYPES.has(mimeType)) {
        return sendDomainError(reply, 400, {
          code: "upload_failed",
          message: `Unsupported file type: ${mimeType}. Allowed: ${[...ALLOWED_MIME_TYPES].join(", ")}`,
        });
      }

      const fileBuffer = await file.toBuffer();

      // Resolve workspace from viewer
      const viewer = await options.viewerService.ensureViewer(user);
      const workspaceId = viewer.workspace.id;

      // Extract projectId from fields if provided
      const projectId =
        typeof file.fields.projectId === "object" &&
        file.fields.projectId !== null &&
        "value" in file.fields.projectId
          ? String(file.fields.projectId.value)
          : undefined;
      const canvasId =
        typeof file.fields.canvasId === "object" &&
        file.fields.canvasId !== null &&
        "value" in file.fields.canvasId
          ? String(file.fields.canvasId.value)
          : undefined;

      const result = await options.uploadService.uploadFile(user, {
        bucket: "project-assets",
        fileName: file.filename,
        fileBuffer,
        mimeType,
        workspaceId,
        ...(projectId ? { projectId } : {}),
        ...(canvasId ? { canvasId } : {}),
      });

      return reply.code(201).send(uploadResponseSchema.parse(result));
    } catch (error) {
      return sendUploadError(error, reply);
    }
  });

  // Get signed URL for an asset
  app.get<{ Params: { assetId: string } }>(
    "/api/uploads/:assetId/url",
    async (request, reply) => {
      try {
        const user = await requireAuth(options.auth, request, reply);
        if (!user) return reply;

        const url = await options.uploadService.getAssetUrl(
          user,
          request.params.assetId,
        );

        return reply
          .code(200)
          .send(assetSignedUrlResponseSchema.parse({ url }));
      } catch (error) {
        return sendUploadError(error, reply);
      }
    },
  );

  if (options.localStorageRoot) {
    app.get<{ Params: { "*": string } }>(
      "/api/local-files/*",
      async (request, reply) => {
        const user = await requireAuth(options.auth, request, reply);
        if (!user) return reply;
        const [bucket, ...path] = request.params["*"].split("/");
        if (!bucket || path.length === 0) return reply.code(404).send();
        try {
          const buffer = await readLocalAsset(
            options.localStorageRoot as string,
            bucket,
            path.join("/"),
          );
          const pathMimeType = mimeTypeFromPath(path.at(-1) ?? "");
          const mimeType =
            pathMimeType === "application/octet-stream"
              ? ((await fileTypeFromBuffer(buffer))?.mime ?? pathMimeType)
              : pathMimeType;
          const etag = `"${createHash("sha256").update(buffer).digest("hex")}"`;
          reply
            .header("ETag", etag)
            .header("Cache-Control", "private, max-age=0, must-revalidate");
          if (mimeType === "image/svg+xml") {
            reply
              .header("X-Content-Type-Options", "nosniff")
              .header(
                "Content-Security-Policy",
                "default-src 'none'; img-src data:; style-src 'unsafe-inline'",
              );
          }
          if (request.headers["if-none-match"] === etag)
            return reply.code(304).send();
          return reply.type(mimeType).send(buffer);
        } catch {
          return reply.code(404).send();
        }
      },
    );
  }

  const getPreview = createImagePreviews();
  const mediaRoutes = [
    { url: "/api/uploads/:assetId/file", kind: "file" },
    { url: "/api/uploads/:assetId/preview", kind: "preview" },
    { url: "/api/assets/:assetId", kind: "file" },
  ] as const;
  for (const { url, kind } of mediaRoutes) {
    app.route<{
      Params: { assetId: string };
      Querystring: { size?: string; download?: string };
    }>({
      method: ["GET", "HEAD"],
      url,
      async handler(request, reply) {
        let file: OpenAssetFile | undefined;
        try {
          const user = await requireAuth(options.auth, request, reply);
          if (!user) return reply;
          const size = Number(request.query.size);
          const previewSize =
            size === 256 || size === 768 || size === 2048 ? size : undefined;
          if (kind === "preview" && !previewSize)
            return reply.code(400).send({
              error: {
                code: "invalid_preview_size",
                message: "Use preview size 256, 768 or 2048.",
              },
            });
          const opened = await options.uploadService.openAssetFile(
            user,
            request.params.assetId,
          );
          file = opened;
          const { mimeType, version, handle } = opened;
          if (kind === "preview" && !mimeType.startsWith("image/"))
            return reply.code(415).send();
          const preview =
            kind === "preview" && previewSize
              ? await getPreview(
                  { mimeType, version, read: () => handle.readFile() },
                  previewSize,
                )
              : null;
          const media = preview ?? {
            mimeType,
            etag: `"${version}"`,
            originalLongEdge: undefined,
          };
          reply
            .header("ETag", media.etag)
            .header("Cache-Control", "private, max-age=0, must-revalidate")
            .header("X-Content-Type-Options", "nosniff");
          if ("originalLongEdge" in media && media.originalLongEdge)
            reply
              .header("X-Image-Original-Long-Edge", media.originalLongEdge)
              .header(
                "Access-Control-Expose-Headers",
                "X-Image-Original-Long-Edge",
              );
          if (media.mimeType === "image/svg+xml")
            reply.header(
              "Content-Security-Policy",
              "default-src 'none'; img-src data:; style-src 'unsafe-inline'",
            );
          if (kind === "file" && request.query.download === "1") {
            const extension = media.mimeType.split("/")[1]?.split("+")[0];
            const safe =
              extension && /^[a-z0-9]{1,8}$/i.test(extension)
                ? extension
                : "bin";
            reply.header(
              "Content-Disposition",
              `attachment; filename="${media.mimeType.startsWith("video/") ? "video" : "image"}.${safe}"`,
            );
          }
          if (kind === "file") reply.header("Accept-Ranges", "bytes");
          if (
            request.headers["if-none-match"]?.split(",").some((tag) => {
              const candidate = tag.trim();
              return (
                candidate === "*" ||
                candidate.replace(/^W\//, "") === media.etag
              );
            })
          )
            return reply.code(304).send();
          reply.type(media.mimeType);
          if (preview) {
            if (request.method === "HEAD")
              return reply
                .header("Content-Length", preview.buffer.length)
                .send();
            return reply.send(preview.buffer);
          }

          const range =
            kind === "file"
              ? assetRange(request, file.length, media.etag)
              : undefined;
          if (range === false)
            return reply
              .code(416)
              .header("Content-Range", `bytes */${file.length}`)
              .send();
          const length = range ? range.end - range.start + 1 : file.length;
          reply.header("Content-Length", length);
          if (range)
            reply
              .code(206)
              .header(
                "Content-Range",
                `bytes ${range.start}-${range.end}/${file.length}`,
              );
          if (request.method === "HEAD" || !length || reply.raw.destroyed)
            return reply.send();

          const stream = file.handle.createReadStream({
            start: range?.start ?? 0,
            end: range?.end ?? file.length - 1,
          });
          const close = () => stream.destroy();
          reply.raw.once("close", close);
          stream.once("close", () => reply.raw.off("close", close));
          file = undefined; // The stream owns the descriptor from here.
          return reply.send(stream);
        } catch (error) {
          return sendUploadError(error, reply);
        } finally {
          await file?.handle.close();
        }
      },
    });
  }

  // Delete an asset
  app.delete<{ Params: { assetId: string } }>(
    "/api/uploads/:assetId",
    async (request, reply) => {
      try {
        const user = await requireAuth(options.auth, request, reply);
        if (!user) return reply;

        await options.uploadService.deleteAsset(user, request.params.assetId);

        return reply.code(200).send({ ok: true });
      } catch (error) {
        return sendUploadError(error, reply);
      }
    },
  );
}

function assetRange(request: FastifyRequest, length: number, etag: string) {
  if (request.method !== "GET") return;
  const ifRange = request.headers["if-range"];
  if (ifRange && ifRange !== etag) return;
  const spec = /^bytes=(\d*)-(\d*)$/i.exec(request.headers.range?.trim() ?? "");
  if (!spec || (!spec[1] && !spec[2])) return;
  const start = spec[1]
    ? Number(spec[1])
    : Math.max(0, length - Number(spec[2]));
  const end =
    spec[1] && spec[2] ? Math.min(length - 1, Number(spec[2])) : length - 1;
  return start <= end ? { start, end } : false;
}

function mimeTypeFromPath(path: string): string {
  switch (path.split(".").at(-1)?.toLowerCase()) {
    case "gif":
      return "image/gif";
    case "jpeg":
    case "jpg":
      return "image/jpeg";
    case "pdf":
      return "application/pdf";
    case "png":
      return "image/png";
    case "svg":
      return "image/svg+xml";
    case "webm":
      return "video/webm";
    case "webp":
      return "image/webp";
    case "mp4":
      return "video/mp4";
    default:
      return "application/octet-stream";
  }
}

function sendUploadError(error: unknown, reply: FastifyReply) {
  if (error instanceof UploadServiceError) {
    return sendDomainError(reply, error.statusCode, {
      code: error.code,
      message: error.message,
    });
  }

  return sendDomainError(reply, 500, {
    code: "application_error",
    message: "Internal server error.",
  });
}
