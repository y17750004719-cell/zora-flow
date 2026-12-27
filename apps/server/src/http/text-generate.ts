import {
  AIMessage,
  HumanMessage,
  SystemMessage,
} from "@langchain/core/messages";
import {
  generateCanvasTextRequestSchema,
  generateCanvasTextResponseSchema,
} from "@zora/shared";
import type { FastifyInstance, FastifyReply } from "fastify";
import sharp from "sharp";
import { createStreamingChatModel } from "../agent/deep-agent.js";
import { AGENT_IMAGE_PIXEL_LIMIT } from "../agent/image-limits.js";
import { isContextOverflow } from "../agent/provider-errors.js";
import {
  type ServerEnv,
  resolveAgentModelSpecifier,
  resolveChatConnection,
} from "../config/env.js";
import type { LocalClient, RequestAuthenticator } from "../database/user.js";
import type { ViewerService } from "../features/bootstrap/ensure-user-foundation.js";
import { readImageToolAsset } from "../features/jobs/image-erase.js";
import type { SettingsService } from "../features/settings/settings-service.js";
import { structuredLogger } from "../utils/structured-logger.js";
import { requireAuth, sendDomainError } from "./route-helpers.js";

export function resolveModel(model: string, env: ServerEnv) {
  try {
    const specifier = resolveAgentModelSpecifier({ ...env, agentModel: model });
    const separator = specifier.indexOf(":");
    const name = specifier.slice(separator + 1);
    const connection = resolveChatConnection(
      specifier.slice(0, separator),
      name,
      env.providerConnections,
    );
    if (connection?.apiKey?.trim()) return { specifier, name, connection };
  } catch {
    // A workspace default may refer to a model that was removed or became ambiguous.
  }
}

function textError(reply: FastifyReply, status: number, message: string) {
  return sendDomainError(reply, status, {
    code: status === 400 ? "invalid_input" : "generation_failed",
    message,
  });
}

export function registerTextGenerateRoutes(
  app: FastifyInstance,
  options: {
    auth: RequestAuthenticator;
    env: ServerEnv;
    createUserClient: (token: string) => LocalClient;
    viewerService: Pick<ViewerService, "ensureViewer">;
    settingsService: Pick<SettingsService, "getWorkspaceSettings">;
  },
) {
  app.post("/api/generate/text", async (request, reply) => {
    const connectionClosed = new AbortController();
    const timeout = AbortSignal.timeout(120_000);
    const signal = AbortSignal.any([connectionClosed.signal, timeout]);
    const onClose = () => {
      if (!reply.raw.writableFinished) connectionClosed.abort();
    };
    // IncomingMessage's close event can also mean the JSON body was read successfully.
    reply.raw.once("close", onClose);
    if (reply.raw.destroyed) onClose();
    try {
      const user = await requireAuth(options.auth, request, reply);
      if (!user) return reply;
      const parsed = generateCanvasTextRequestSchema.safeParse(request.body);
      if (!parsed.success)
        return textError(reply, 400, "文本生成参数不正确或超出长度限制。");
      const {
        model,
        inputImageAssetIds = [],
        upstreamTexts = [],
        currentText = "",
      } = parsed.data;
      const instruction = parsed.data.instruction.trim();
      const references = upstreamTexts.filter(({ text }) => text.trim());
      if (
        !instruction &&
        !currentText.trim() &&
        !references.length &&
        !inputImageAssetIds.length
      ) {
        return textError(reply, 400, "请输入生成指令或提供文本、图片参考。");
      }
      if (
        parsed.data.instruction.length +
          currentText.length +
          upstreamTexts.reduce(
            (total, ref) => total + ref.text.length + (ref.label?.length ?? 0),
            0,
          ) >
        160_000
      ) {
        return textError(reply, 400, "参考文本与指令合计最多 160,000 字符。");
      }
      const { workspace } = await options.viewerService.ensureViewer(user);
      const env = options.env;
      const selected = model
        ? resolveModel(model, env)
        : (resolveModel(
            (
              await options.settingsService.getWorkspaceSettings(
                user,
                workspace.id,
              )
            ).defaultModel,
            env,
          ) ?? resolveModel(env.agentModel, env));
      if (!selected)
        return textError(
          reply,
          400,
          "所选对话模型不可用，请选择已启用的模型。",
        );
      if (
        inputImageAssetIds.length &&
        selected.connection.modelRules?.[selected.name]?.supportsVision ===
          false
      ) {
        return textError(
          reply,
          400,
          "此模型不支持图片输入，请切换模型或断开图片连线。",
        );
      }
      const sections = references.map(
        ({ label, text }, index) =>
          `[上游参考文本 ${index + 1}${label ? ` — ${label}` : ""}]\n${text}`,
      );
      if (currentText.trim())
        sections.push(`[当前节点已有文本]\n${currentText}`);
      const defaultInstruction = inputImageAssetIds.length
        ? "详细描述图片内容，结合已有文本参考，生成可用于创作的提示词。"
        : "整理并润色提供的文本为结构清晰的 Markdown。";
      sections.push(`[本次需求]\n${instruction || defaultInstruction}`);
      const content: Exclude<HumanMessage["content"], string> = [
        { type: "text", text: sections.join("\n\n") },
      ];
      if (inputImageAssetIds.length) {
        const client = options.createUserClient(user.accessToken);
        for (const assetId of inputImageAssetIds) {
          signal.throwIfAborted();
          let image: Buffer;
          try {
            const input = await readImageToolAsset(client, env, assetId, {
              workspaceId: workspace.id,
              userId: user.id,
            });
            image = await sharp(input, {
              limitInputPixels: AGENT_IMAGE_PIXEL_LIMIT,
            })
              .rotate()
              .resize(2048, 2048, { fit: "inside", withoutEnlargement: true })
              .flatten({ background: "#ffffff" })
              .jpeg()
              .toBuffer();
          } catch {
            signal.throwIfAborted();
            return textError(
              reply,
              400,
              "无法读取参考图片，请检查图片权限或重新上传。",
            );
          }
          content.push({
            type: "image_url",
            image_url: {
              url: `data:image/jpeg;base64,${image.toString("base64")}`,
            },
          });
        }
      }
      signal.throwIfAborted();
      const result = await createStreamingChatModel(selected.specifier, env, {
        maxRetries: 0,
      }).invoke(
        [
          new SystemMessage(
            "直接输出高质量 Markdown 正文，省略寒暄与说明性前后缀。",
          ),
          new HumanMessage(
            inputImageAssetIds.length ? content : sections.join("\n\n"),
          ),
        ],
        { signal },
      );
      signal.throwIfAborted();
      const output = generateCanvasTextResponseSchema.safeParse({
        text: AIMessage.isInstance(result) ? result.text.trim() : "",
      });
      if (!output.success)
        return textError(
          reply,
          502,
          "模型返回的正文为空或过长，请调整指令后重试。",
        );
      return reply.send(output.data);
    } catch (error) {
      if (timeout.aborted)
        return textError(reply, 504, "文本生成超时，请重试。");
      if (
        connectionClosed.signal.aborted ||
        (error instanceof Error && error.name === "AbortError")
      ) {
        if (reply.raw.destroyed) return reply;
        return textError(reply, 499, "文本生成已取消。");
      }
      if (isContextOverflow(error))
        return textError(
          reply,
          400,
          "内容超出模型上下文，请缩短文本或减少参考图片。",
        );
      structuredLogger.warn("canvas_text_generation_failed", {
        requestId: request.id,
      });
      return textError(reply, 502, "文本生成失败，请重试或切换模型。");
    } finally {
      reply.raw.off("close", onClose);
    }
  });
}
