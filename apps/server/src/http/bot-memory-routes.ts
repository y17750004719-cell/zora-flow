import { readFile, stat } from "node:fs/promises";
import { BOT_MEMORY_CATEGORIES, BOT_TOPIC_SLUG_REGEX } from "@zora/shared";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { LocalClient } from "../database/user.js";
import { assetExists } from "../features/bot/bot-anchor-service.js";
import {
  BotError,
  safeBotPath,
  validateTopicSlug,
} from "../features/bot/bot-path-guard.js";
import type { BotSoulService } from "../features/bot/bot-soul-service.js";
import type { BotStorageService } from "../features/bot/bot-storage-service.js";
import type { BotProjectGuard, BotRouteHandle } from "./bot.js";

const scopeSchema = z.enum(["global", "project"]);
const memoryInput = z.object({
  scope: scopeSchema,
  canvasId: z.string().optional(),
  category: z.enum(BOT_MEMORY_CATEGORIES),
  content: z.string().trim().min(1).max(280),
  source: z.literal("manual").optional(),
  topicRef: z.string().regex(BOT_TOPIC_SLUG_REGEX).optional(),
  assetRef: z
    .string()
    .regex(/^asset:[A-Za-z0-9_-]{8,64}$/)
    .optional(),
});

export function registerBotMemoryRoutes(
  app: FastifyInstance,
  deps: {
    storage: BotStorageService;
    soul: BotSoulService;
    handle: BotRouteHandle;
    requireProject: BotProjectGuard;
    anchorsWithStatus: (
      client: LocalClient,
      workspaceId: string,
      canvasId: string,
      storage: BotStorageService,
    ) => Promise<unknown>;
  },
) {
  const { storage, soul, handle, requireProject, anchorsWithStatus } = deps;
  app.get("/api/bot/memory", (req, reply) =>
    handle(req, reply, async ({ client, workspaceId }) => {
      const { canvasId } = z
        .object({ canvasId: z.string().optional() })
        .parse(req.query);
      if (canvasId)
        await requireProject(client, workspaceId, "project", canvasId);
      const [global, project, topics, index, visual] = await Promise.all([
        storage.memory("global"),
        canvasId ? storage.memory("project", canvasId) : undefined,
        storage.listTopics(),
        soul.history.index(),
        canvasId
          ? anchorsWithStatus(client, workspaceId, canvasId, storage)
          : undefined,
      ]);
      return {
        global,
        ...(project ? { project: { ...project, canvasId } } : {}),
        topics: topics.topics,
        ...(visual ? { anchors: visual } : {}),
        undoneSnapshotIds: index.undoneSnapshotIds,
      };
    }),
  );
  app.post("/api/bot/memory/items", (req, reply) =>
    handle(req, reply, async ({ client, workspaceId }) => {
      const input = memoryInput.parse(req.body);
      await requireProject(client, workspaceId, input.scope, input.canvasId);
      if (input.topicRef) validateTopicSlug(input.topicRef);
      if (
        input.assetRef &&
        !(await assetExists(client, workspaceId, input.assetRef))
      )
        throw new BotError("invalid_asset_ref", "图片不可用");
      const { item } = await storage.addMemory({ ...input, source: "manual" });
      const state = await storage.memory(input.scope, input.canvasId);
      return reply.code(201).send({ item, overflow: state.overflow });
    }),
  );
  app.patch<{ Params: { id: string } }>(
    "/api/bot/memory/items/:id",
    (req, reply) =>
      handle(req, reply, async ({ client, workspaceId }) => {
        const input = z
          .object({
            scope: scopeSchema,
            canvasId: z.string().optional(),
            category: z.enum(BOT_MEMORY_CATEGORIES).optional(),
            content: z.string().trim().min(1).max(280).optional(),
          })
          .parse(req.body);
        await requireProject(client, workspaceId, input.scope, input.canvasId);
        const { scope, canvasId, ...patch } = input;
        return {
          item: await storage.updateMemory(
            scope,
            canvasId,
            req.params.id,
            patch,
          ),
        };
      }),
  );
  app.delete<{ Params: { id: string } }>(
    "/api/bot/memory/items/:id",
    (req, reply) =>
      handle(req, reply, async ({ client, workspaceId }) => {
        const input = z
          .object({ scope: scopeSchema, canvasId: z.string().optional() })
          .parse(req.query);
        await requireProject(client, workspaceId, input.scope, input.canvasId);
        await storage.updateMemory(
          input.scope,
          input.canvasId,
          req.params.id,
          null,
        );
        return { deleted: true, id: req.params.id };
      }),
  );
  app.post<{ Params: { id: string } }>(
    "/api/bot/memory/items/:id/move",
    (req, reply) =>
      handle(req, reply, async ({ client, workspaceId }) => {
        const input = z
          .object({
            fromScope: scopeSchema,
            toScope: scopeSchema,
            canvasId: z.string(),
          })
          .parse(req.body);
        await requireProject(client, workspaceId, "project", input.canvasId);
        const item = await storage.moveMemory(
          input.fromScope,
          input.toScope,
          input.canvasId,
          req.params.id,
        );
        return { item, fromScope: input.fromScope, toScope: input.toScope };
      }),
  );
  app.get("/api/bot/memory/topics", (req, reply) =>
    handle(req, reply, () => storage.listTopics()),
  );
  app.get<{ Params: { slug: string } }>(
    "/api/bot/memory/topics/:slug",
    (req, reply) =>
      handle(req, reply, async () => {
        const slug = validateTopicSlug(req.params.slug, true);
        const path = await safeBotPath(
          storage.dataRoot,
          "memory",
          `${slug}.md`,
        );
        try {
          const [content, info] = await Promise.all([
            readFile(path, "utf8"),
            stat(path),
          ]);
          return {
            slug,
            content,
            lines: content.split(/\r?\n/).length,
            bytes: Buffer.byteLength(content),
            updatedAt: info.mtime.toISOString(),
          };
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT")
            throw new BotError("topic_not_found", "主题不存在", 404);
          throw error;
        }
      }),
  );
  app.put<{ Params: { slug: string } }>(
    "/api/bot/memory/topics/:slug",
    (req, reply) =>
      handle(req, reply, async () => {
        const { content } = z.object({ content: z.string() }).parse(req.body);
        await storage.writeTopic(req.params.slug, content);
        return {
          slug: req.params.slug,
          content,
          lines: content.split(/\r?\n/).length,
          bytes: Buffer.byteLength(content),
          updatedAt: new Date().toISOString(),
        };
      }),
  );
  app.delete<{ Params: { slug: string } }>(
    "/api/bot/memory/topics/:slug",
    (req, reply) =>
      handle(req, reply, async () => {
        const slug = validateTopicSlug(req.params.slug);
        await storage.transaction(async () => {
          if ((await storage.readOptional(["memory", `${slug}.md`])) === null)
            throw new BotError("topic_not_found", "主题不存在", 404);
          await storage.remove(["memory", `${slug}.md`]);
        });
        return { deleted: true, slug };
      }),
  );
}
