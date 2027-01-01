import { createHash } from "node:crypto";
import { systemFontsQuerySchema } from "@zora/shared";
import type { FastifyInstance } from "fastify";
import type { RequestAuthenticator } from "../database/user.js";
import type { SystemFontService } from "../features/fonts/system-font-service.js";
import { isZodError, requireAuth, sendDomainError } from "./route-helpers.js";

export function registerSystemFontRoutes(
  app: FastifyInstance,
  auth: RequestAuthenticator,
  fonts: SystemFontService,
) {
  app.get("/api/system-fonts", async (request, reply) => {
    if (!(await requireAuth(auth, request, reply))) return;
    try {
      const query = systemFontsQuerySchema.parse(request.query);
      return reply
        .header("Cache-Control", "private, max-age=60")
        .send(await fonts.listFamilies(query));
    } catch (error) {
      if (isZodError(error))
        return sendDomainError(reply, 400, {
          code: "invalid_system_fonts_query",
          message: "字体检索参数无效。",
        });
      throw error;
    }
  });

  app.route({
    method: ["GET", "HEAD"],
    url: "/api/system-fonts/:id/file",
    handler: async (request, reply) => {
      if (!(await requireAuth(auth, request, reply))) return;
      const { id } = request.params as { id: string };
      const mode = (request.query as { mode?: string }).mode ?? "face";
      if (!/^[a-f0-9]{20}$/.test(id) || !["face", "raw"].includes(mode))
        return reply.code(400).send({
          error: {
            code: "invalid_font_request",
            message: "字体请求参数无效。",
          },
        });
      const format = await fonts.formatById(id, mode as "face" | "raw");
      const bytes = format
        ? await fonts.loadFaceBytesById(id, mode as "face" | "raw")
        : null;
      if (!bytes || !format)
        return reply.code(404).send({
          error: {
            code: "font_not_found",
            message: "本机字体不存在或已变更。",
          },
        });
      const etag = `"${createHash("sha256").update(bytes).digest("hex")}"`;
      reply
        .header("ETag", etag)
        .header("X-Content-Type-Options", "nosniff")
        .header("Cache-Control", "private, max-age=3600")
        .header(
          "Content-Type",
          format === "ttc" ? "font/collection" : `font/${format}`,
        );
      if (request.headers["if-none-match"] === etag)
        return reply.code(304).send();
      reply.header("Content-Length", bytes.byteLength);
      return reply.send(
        request.method === "HEAD" ? undefined : Buffer.from(bytes),
      );
    },
  });
}
