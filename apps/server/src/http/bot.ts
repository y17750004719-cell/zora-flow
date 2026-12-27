import {
  BOT_BUDGET,
  BOT_PERSONA_PRESETS,
  BOT_PERSONA_PRESET_IDS,
  botProfileSchema,
  workflowCanvasContentSchema,
} from "@zora/shared";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { AgentPersistenceService } from "../agent/persistence/index.js";
import type {
  AuthenticatedUser,
  LocalClient,
  RequestAuthenticator,
} from "../database/user.js";
import type { ViewerService } from "../features/bootstrap/ensure-user-foundation.js";
import {
  BotAnchorService,
  assetExists,
  validateCanvasWorkspace,
} from "../features/bot/bot-anchor-service.js";
import { BotAvatarService } from "../features/bot/bot-avatar-service.js";
import { migrateLegacyMemory } from "../features/bot/bot-legacy-migration.js";
import { BotError, validateCanvasId } from "../features/bot/bot-path-guard.js";
import { BotSoulService } from "../features/bot/bot-soul-service.js";
import type { BotStorageService } from "../features/bot/bot-storage-service.js";
import type { SettingsService } from "../features/settings/settings-service.js";
import { registerBotMemoryRoutes } from "./bot-memory-routes.js";
import { isZodError, requireAuth, sendDomainError } from "./route-helpers.js";

const avatarUrl = (profile: {
  avatarMode: string;
  customAvatar: { hash: string } | null;
}) =>
  profile.avatarMode === "custom" && profile.customAvatar
    ? `/api/bot/avatar?v=${profile.customAvatar.hash}`
    : null;
export function sendBotError(error: unknown, reply: FastifyReply) {
  if (error instanceof BotError)
    return sendDomainError(reply, error.status, {
      code: error.code,
      message: error.message,
    });
  if (
    error instanceof Error &&
    "code" in error &&
    error.code === "FST_REQ_FILE_TOO_LARGE"
  )
    return sendDomainError(reply, 413, {
      code: "avatar_too_large",
      message: "头像超过 2MB 限制",
    });
  if (isZodError(error))
    return sendDomainError(reply, 400, {
      code: "invalid_input",
      message: "请求参数无效",
    });
  requestErrorLog(error);
  return sendDomainError(reply, 500, {
    code: "application_error",
    message: "助手数据操作失败",
  });
}
function requestErrorLog(error: unknown) {
  console.error("bot_route_error", error);
}
export type BotRouteHandle = (
  request: FastifyRequest,
  reply: FastifyReply,
  action: (ctx: {
    user: AuthenticatedUser;
    workspaceId: string;
    client: LocalClient;
  }) => Promise<unknown>,
) => Promise<unknown>;
export type BotProjectGuard = (
  client: LocalClient,
  workspaceId: string,
  scope: "global" | "project",
  canvasId?: string,
) => Promise<void>;
type Options = {
  auth: RequestAuthenticator;
  agentPersistenceService?: AgentPersistenceService;
  storage: BotStorageService;
  createUserClient: (token: string) => LocalClient;
  viewerService: Pick<ViewerService, "ensureViewer">;
  settingsService: Pick<SettingsService, "updateWorkspaceSettings">;
};
export function registerBotRoutes(app: FastifyInstance, options: Options) {
  const storage = options.storage;
  const soul = new BotSoulService(storage);
  const avatar = new BotAvatarService(storage);
  const anchors = new BotAnchorService(storage);
  async function handle(
    request: FastifyRequest,
    reply: FastifyReply,
    action: (ctx: {
      user: AuthenticatedUser;
      workspaceId: string;
      client: LocalClient;
    }) => Promise<unknown>,
  ) {
    try {
      const user = await requireAuth(options.auth, request, reply);
      if (!user) return reply;
      const { workspace } = await options.viewerService.ensureViewer(user);
      return await action({
        user,
        workspaceId: workspace.id,
        client: options.createUserClient(user.accessToken),
      });
    } catch (error) {
      return sendBotError(error, reply);
    }
  }
  async function requireProject(
    client: LocalClient,
    workspaceId: string,
    scope: "global" | "project",
    canvasId?: string,
  ) {
    if (scope === "project") {
      const id = validateCanvasId(canvasId ?? "");
      await validateCanvasWorkspace(client, id, workspaceId);
      const persistence =
        await options.agentPersistenceService?.getPersistence();
      if (persistence)
        await migrateLegacyMemory(storage, id, persistence.store);
    }
  }
  app.get("/api/bot/profile", (req, reply) =>
    handle(req, reply, async () => {
      const profile = await storage.profile();
      return {
        profile,
        avatarUrl: avatarUrl(profile),
        presets: BOT_PERSONA_PRESETS,
      };
    }),
  );
  app.put("/api/bot/profile", (req, reply) =>
    handle(req, reply, async ({ user, workspaceId }) => {
      const input = botProfileSchema
        .pick({
          name: true,
          tagline: true,
          avatarMode: true,
          ghostAvatar: true,
          personaPresetId: true,
        })
        .partial()
        .parse(req.body);
      if (
        input.avatarMode === "custom" &&
        !(await storage.profile()).customAvatar
      )
        throw new BotError("invalid_input", "请先上传自定义头像");
      if (input.ghostAvatar)
        await options.settingsService.updateWorkspaceSettings(
          user,
          workspaceId,
          { agentAvatar: input.ghostAvatar },
        );
      const profile = await storage.updateProfile(input);
      return { profile, avatarUrl: avatarUrl(profile) };
    }),
  );
  app.post("/api/bot/avatar", (req, reply) =>
    handle(req, reply, async () => {
      const file = await req.file({
        limits: { fileSize: BOT_BUDGET.CUSTOM_AVATAR_MAX_BYTES },
      });
      if (!file) throw new BotError("invalid_avatar_type", "请选择图片");
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of file.file) {
        size += chunk.length;
        if (size > BOT_BUDGET.CUSTOM_AVATAR_MAX_BYTES)
          throw new BotError("avatar_too_large", "头像超过 2MB 限制", 413);
        chunks.push(chunk);
      }
      if (file.file.truncated)
        throw new BotError("avatar_too_large", "头像超过 2MB 限制", 413);
      return avatar.upload(Buffer.concat(chunks));
    }),
  );
  app.get("/api/bot/avatar", (req, reply) =>
    handle(req, reply, async () => {
      const profile = await storage.profile();
      const image = await avatar.read();
      return reply
        .header("Cache-Control", "private, max-age=31536000, immutable")
        .header("X-Content-Type-Options", "nosniff")
        .header("ETag", `"${profile.customAvatar?.hash ?? "avatar"}"`)
        .type("image/webp")
        .send(image);
    }),
  );
  app.delete("/api/bot/avatar", (req, reply) =>
    handle(req, reply, () => avatar.remove()),
  );
  app.get("/api/bot/soul", (req, reply) =>
    handle(req, reply, async () => {
      const [content, profile] = await Promise.all([
        storage.soul(),
        storage.profile(),
      ]);
      return {
        content,
        bytes: Buffer.byteLength(content),
        maxBytes: BOT_BUDGET.SOUL_MAX_BYTES,
        truncated: Buffer.byteLength(content) > BOT_BUDGET.SOUL_MAX_BYTES,
        personaPresetId: profile.personaPresetId,
        updatedAt: profile.updatedAt,
      };
    }),
  );
  app.put("/api/bot/soul", (req, reply) =>
    handle(req, reply, async () => {
      const input = z
        .object({
          content: z.string(),
          expectedUpdatedAt: z.string().optional(),
        })
        .parse(req.body);
      return soul.update(
        input.content,
        "update_soul",
        "手动编辑灵魂",
        input.expectedUpdatedAt,
      );
    }),
  );
  app.post("/api/bot/soul/preset", (req, reply) =>
    handle(req, reply, async () => {
      const input = z
        .object({ presetId: z.enum(BOT_PERSONA_PRESET_IDS) })
        .parse(req.body);
      return soul.preset(input.presetId);
    }),
  );
  registerBotMemoryRoutes(app, {
    storage,
    soul,
    handle,
    requireProject,
    anchorsWithStatus,
  });
  app.get<{ Params: { canvasId: string } }>(
    "/api/bot/projects/:canvasId/anchors",
    (req, reply) =>
      handle(req, reply, async ({ client, workspaceId }) => ({
        anchors: await anchorsWithStatus(
          client,
          workspaceId,
          req.params.canvasId,
          storage,
        ),
        limit: BOT_BUDGET.VISUAL_ANCHORS_MAX_ITEMS,
      })),
  );
  app.post<{ Params: { canvasId: string } }>(
    "/api/bot/projects/:canvasId/anchors",
    (req, reply) =>
      handle(req, reply, async ({ client, workspaceId }) => {
        const input = z
          .object({
            assetRef: z.string(),
            uploadId: z.string().optional(),
            nodeId: z.string().optional(),
            label: z.string().trim().min(1).max(60),
            roleNote: z.string().trim().max(240).default(""),
          })
          .parse(req.body);
        await validateCanvasWorkspace(client, req.params.canvasId, workspaceId);
        const anchor = await anchors.add(req.params.canvasId, input, (ref) =>
          assetExists(client, workspaceId, ref),
        );
        return reply.code(201).send({ anchor });
      }),
  );
  app.patch<{ Params: { canvasId: string; anchorId: string } }>(
    "/api/bot/projects/:canvasId/anchors/:anchorId",
    (req, reply) =>
      handle(req, reply, async ({ client, workspaceId }) => {
        await validateCanvasWorkspace(client, req.params.canvasId, workspaceId);
        const patch = z
          .object({
            label: z.string().trim().min(1).max(60).optional(),
            roleNote: z.string().trim().max(240).optional(),
          })
          .parse(req.body);
        return {
          anchor: await anchors.update(
            req.params.canvasId,
            req.params.anchorId,
            patch,
          ),
        };
      }),
  );
  app.delete<{ Params: { canvasId: string; anchorId: string } }>(
    "/api/bot/projects/:canvasId/anchors/:anchorId",
    (req, reply) =>
      handle(req, reply, async ({ client, workspaceId }) => {
        await validateCanvasWorkspace(client, req.params.canvasId, workspaceId);
        await anchors.update(req.params.canvasId, req.params.anchorId, null);
        return { deleted: true, anchorId: req.params.anchorId };
      }),
  );
  app.get("/api/bot/history", (req, reply) =>
    handle(req, reply, async () => {
      const { limit } = z
        .object({ limit: z.coerce.number().int().min(1).max(50).default(30) })
        .parse(req.query);
      return {
        snapshots: (await soul.history.index()).snapshots.slice(0, limit),
      };
    }),
  );
  app.get<{ Params: { snapshotId: string } }>(
    "/api/bot/history/:snapshotId",
    (req, reply) =>
      handle(req, reply, async ({ client, workspaceId }) => {
        const snapshot = await soul.history.load(req.params.snapshotId);
        if (snapshot.meta.scope === "project")
          await validateCanvasWorkspace(
            client,
            snapshot.meta.canvasId ?? "",
            workspaceId,
          );
        return snapshot;
      }),
  );
  app.post<{ Params: { snapshotId: string } }>(
    "/api/bot/history/:snapshotId/restore",
    (req, reply) =>
      handle(req, reply, async ({ client, workspaceId }) => {
        const snapshot = await soul.history.load(req.params.snapshotId);
        if (snapshot.meta.scope === "project")
          await validateCanvasWorkspace(
            client,
            snapshot.meta.canvasId ?? "",
            workspaceId,
          );
        return soul.restore(req.params.snapshotId);
      }),
  );
}
async function anchorsWithStatus(
  client: LocalClient,
  workspaceId: string,
  canvasId: string,
  storage: BotStorageService,
) {
  const canvas = await validateCanvasWorkspace(client, canvasId, workspaceId);
  const content = workflowCanvasContentSchema.safeParse(canvas.content);
  if (!content.success)
    throw new BotError("invalid_canvas", "画布内容无效", 500);
  const nodeIds = new Set(content.data.nodes.map((node) => node.id));
  return Promise.all(
    (await storage.anchors(canvasId)).map(async (anchor) => {
      const exists = await assetExists(client, workspaceId, anchor.assetRef);
      return {
        ...anchor,
        exists,
        nodeAlive: !!anchor.nodeId && nodeIds.has(anchor.nodeId),
        previewUrl: exists
          ? `/api/uploads/${anchor.assetRef.slice(6)}/preview?size=256`
          : null,
      };
    }),
  );
}
