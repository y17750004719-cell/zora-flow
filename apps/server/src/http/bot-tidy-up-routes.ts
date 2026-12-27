import { HumanMessage, SystemMessage } from "@langchain/core/messages";
import { tidyUpOperationSchema } from "@zora/shared";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { createStreamingChatModel } from "../agent/deep-agent.js";
import type { ServerEnv } from "../config/env.js";
import type { LocalClient, RequestAuthenticator } from "../database/user.js";
import type { ViewerService } from "../features/bootstrap/ensure-user-foundation.js";
import { validateCanvasWorkspace } from "../features/bot/bot-anchor-service.js";
import { BotError } from "../features/bot/bot-path-guard.js";
import type { BotStorageService } from "../features/bot/bot-storage-service.js";
import { BotTidyUpService } from "../features/bot/bot-tidy-up-service.js";
import type { SettingsService } from "../features/settings/settings-service.js";
import { sendBotError } from "./bot.js";
import { requireAuth } from "./route-helpers.js";
import { resolveModel } from "./text-generate.js";

const scope = z.enum(["global", "project"]);
export function registerBotTidyUpRoutes(
  app: FastifyInstance,
  options: {
    auth: RequestAuthenticator;
    storage: BotStorageService;
    env: ServerEnv;
    createUserClient: (token: string) => LocalClient;
    viewerService: Pick<ViewerService, "ensureViewer">;
    settingsService: Pick<SettingsService, "getWorkspaceSettings">;
  },
) {
  const service = new BotTidyUpService(options.storage);
  app.post("/api/bot/tidy-up/propose", async (request, reply) => {
    const closed = new AbortController();
    const timeout = AbortSignal.timeout(60_000);
    const onClose = () => {
      if (!reply.raw.writableFinished) closed.abort();
    };
    reply.raw.once("close", onClose);
    try {
      const user = await requireAuth(options.auth, request, reply);
      if (!user) return reply;
      const input = z
        .object({
          scope,
          canvasId: z.string().optional(),
          model: z.string().optional(),
        })
        .parse(request.body);
      const { workspace } = await options.viewerService.ensureViewer(user);
      if (input.scope === "project") {
        await validateCanvasWorkspace(
          options.createUserClient(user.accessToken),
          input.canvasId ?? "",
          workspace.id,
        );
      }
      const settings = await options.settingsService.getWorkspaceSettings(
        user,
        workspace.id,
      );
      const selected = input.model
        ? resolveModel(input.model, options.env)
        : (resolveModel(settings.defaultModel, options.env) ??
          resolveModel(options.env.agentModel, options.env));
      if (!selected)
        throw new BotError(
          "model_unavailable",
          "当前没有可用的文本模型，请先在设置中配置对话模型。",
        );
      const proposal = await service.propose(
        input.scope,
        input.canvasId,
        selected.specifier,
        async (prompt) => {
          try {
            const result = await createStreamingChatModel(
              selected.specifier,
              options.env,
              { maxRetries: 0 },
            ).invoke(
              [
                new SystemMessage(
                  "仅返回指定 JSON，不要输出 Markdown 或添加新事实。",
                ),
                new HumanMessage(prompt),
              ],
              { signal: AbortSignal.any([closed.signal, timeout]) },
            );
            return result.text;
          } catch (error) {
            if (timeout.aborted || closed.signal.aborted) throw error;
            request.log.error({ err: error }, "bot tidy model failed");
            throw new BotError(
              "tidy_up_model_failed",
              "文本模型调用失败，原记忆未修改，请检查供应商连接。",
              502,
            );
          }
        },
      );
      return { proposal };
    } catch (error) {
      if (timeout.aborted)
        return sendBotError(
          new BotError("tidy_up_timeout", "整理超时，原记忆未修改", 504),
          reply,
        );
      return sendBotError(error, reply);
    } finally {
      reply.raw.off("close", onClose);
    }
  });
  app.post("/api/bot/tidy-up/apply", async (request, reply) => {
    try {
      const user = await requireAuth(options.auth, request, reply);
      if (!user) return reply;
      const input = z
        .object({
          scope,
          canvasId: z.string().optional(),
          baseHash: z.string().regex(/^[a-f0-9]{64}$/),
          operations: z.array(z.unknown()).max(100),
        })
        .parse(request.body);
      const { workspace } = await options.viewerService.ensureViewer(user);
      if (input.scope === "project") {
        await validateCanvasWorkspace(
          options.createUserClient(user.accessToken),
          input.canvasId ?? "",
          workspace.id,
        );
      }
      return await service.apply(
        input.scope,
        input.canvasId,
        input.baseHash,
        tidyUpOperationSchema.array().parse(input.operations),
      );
    } catch (error) {
      return sendBotError(error, reply);
    }
  });
}
