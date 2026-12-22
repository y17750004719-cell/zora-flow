import {
  persistWebImageRequestSchema,
  refreshWebImageTokensRequestSchema,
} from "@zora/shared";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import type { RequestAuthenticator } from "../database/user.js";
import {
  type ChatService,
  ChatServiceError,
} from "../features/chat/chat-service.js";
import { UploadServiceError } from "../features/uploads/upload-service.js";
import type { WebImagePersistService } from "../features/web-images/web-image-persist-service.js";
import type { WebImageProxyService } from "../features/web-images/web-image-proxy-service.js";
import {
  isAgentReply,
  readWebImageBlock,
  registerWebImage,
} from "../features/web-images/web-reference-images.js";
import { requireAuth } from "./route-helpers.js";

const proxyQuery = z
  .object({
    token: z.string().regex(/^[A-Za-z0-9_-]{16,64}\.[A-Za-z0-9_-]{16,64}$/),
    variant: z.enum(["thumb", "full"]).default("thumb"),
  })
  .strict();

function sendImageError(reply: FastifyReply, error: unknown, message: string) {
  const code =
    error && typeof error === "object" && "code" in error
      ? error.code
      : undefined;
  switch (code) {
    case "invalid":
      return reply
        .code(403)
        .send({ error: { code: "web_image_token_invalid", message } });
    case "expired":
      return reply
        .code(410)
        .send({ error: { code: "web_image_token_expired", message } });
    case "unsupported_type":
      return reply
        .code(415)
        .send({ error: { code: "web_image_unsupported_type", message } });
    case "download_too_large":
      return reply
        .code(413)
        .send({ error: { code: "web_image_fetch_failed", message } });
    case "download_headers_timeout":
    case "download_idle_timeout":
    case "download_total_timeout":
      return reply
        .code(504)
        .send({ error: { code: "web_image_fetch_failed", message } });
    default:
      return reply
        .code(502)
        .send({ error: { code: "web_image_fetch_failed", message } });
  }
}

export function registerWebImageRoutes(
  app: FastifyInstance,
  options: {
    auth: RequestAuthenticator;
    service: WebImageProxyService;
    persistService: WebImagePersistService;
    chatService: ChatService;
  },
) {
  app.get("/api/web-images/proxy", async (request, reply) => {
    if (!(await requireAuth(options.auth, request, reply))) return reply;
    const query = proxyQuery.safeParse(request.query);
    if (!query.success)
      return reply.code(400).send({
        error: { code: "invalid_request", message: "图片代理参数无效。" },
      });
    try {
      const result = await options.service.fetch(
        query.data.token,
        query.data.variant,
      );
      reply
        .header("Content-Type", result.mimeType)
        .header("X-Content-Type-Options", "nosniff")
        .header("Content-Security-Policy", "default-src 'none'; sandbox")
        .header("Cache-Control", "private, max-age=3600")
        .header("ETag", result.etag);
      if (result.fallback)
        reply
          .header("X-Zora-Image-Fallback", result.fallback)
          .header("Access-Control-Expose-Headers", "X-Zora-Image-Fallback");
      if (
        request.headers["if-none-match"]?.split(",").some((value) => {
          const tag = value.trim();
          return tag === "*" || tag.replace(/^W\//, "") === result.etag;
        })
      )
        return reply.code(304).send();
      return reply.send(result.buffer);
    } catch (error) {
      return sendImageError(reply, error, "无法获取预览图。");
    }
  });

  app.post("/api/web-images/persist", async (request, reply) => {
    const user = await requireAuth(options.auth, request, reply);
    if (!user) return reply;
    const parsed = persistWebImageRequestSchema.safeParse(request.body);
    if (!parsed.success)
      return reply.code(400).send({
        error: { code: "invalid_request", message: "请求参数无效。" },
      });
    try {
      const { proxyToken, projectId, canvasId, title } = parsed.data;
      return reply.code(201).send(
        await options.persistService.persist(user, {
          proxyToken,
          ...(projectId ? { projectId } : {}),
          ...(canvasId ? { canvasId } : {}),
          ...(title ? { title } : {}),
        }),
      );
    } catch (error) {
      if (error instanceof UploadServiceError)
        return reply
          .code(error.statusCode)
          .send({ error: { code: error.code, message: error.message } });
      return sendImageError(reply, error, "图片落盘失败。");
    }
  });

  app.post("/api/web-images/refresh-tokens", async (request, reply) => {
    const user = await requireAuth(options.auth, request, reply);
    if (!user) return reply;
    const parsed = refreshWebImageTokensRequestSchema.safeParse(request.body);
    if (!parsed.success)
      return reply.code(400).send({
        error: { code: "invalid_request", message: "请求参数无效。" },
      });
    const { sessionId, messageId, toolCallId } = parsed.data;
    try {
      const page = await options.chatService.listMessagePage(user, sessionId, {
        limit: 1,
        messageId,
      });
      const message = page.messages.find(
        ({ id, role }) => id === messageId && isAgentReply(id, role),
      );
      const tokens = new Map<string, string>();
      for (const block of message?.contentBlocks ?? []) {
        if (block.type !== "tool" || block.toolCallId !== toolCallId) continue;
        for (const image of readWebImageBlock(block)) {
          const token =
            options.service.registry.resolve(image.proxyToken).status === "ok"
              ? image.proxyToken
              : registerWebImage(options.service.registry, image);
          if (token) tokens.set(image.id, token);
        }
      }
      return reply.send({ tokens: Object.fromEntries(tokens) });
    } catch (error) {
      if (error instanceof ChatServiceError)
        return reply
          .code(error.statusCode)
          .send({ error: { code: error.code, message: error.message } });
      throw error;
    }
  });
}
