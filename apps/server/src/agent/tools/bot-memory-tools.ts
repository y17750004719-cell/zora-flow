import {
  BOT_MEMORY_CATEGORIES,
  BOT_MEMORY_ID_REGEX,
  BOT_TOPIC_SLUG_REGEX,
} from "@zora/shared";
import { tool } from "langchain";
import { z } from "zod";
import type { LocalClient } from "../../database/user.js";
import { assetExists } from "../../features/bot/bot-anchor-service.js";
import { BotError } from "../../features/bot/bot-path-guard.js";
import { BotSoulService } from "../../features/bot/bot-soul-service.js";
import type { BotStorageService } from "../../features/bot/bot-storage-service.js";
import { getAgentConfigurable } from "../agent-config.js";
import { loadImageScope } from "./image-catalog.js";

function canvasId(runtime: { configurable?: Record<string, unknown> }):
  | string
  | undefined {
  return typeof runtime.configurable?.canvas_id === "string"
    ? runtime.configurable.canvas_id
    : undefined;
}
function currentCanvas(runtime: {
  configurable?: Record<string, unknown>;
}): string {
  const id = canvasId(runtime);
  if (!id) throw new BotError("invalid_canvas_id", "当前画布不可用");
  return id;
}
export function createBotMemoryTools(
  storage: BotStorageService,
  createUserClient: (token: string) => LocalClient,
) {
  const soul = new BotSoulService(storage);
  return [
    tool(
      async (input, runtime) => {
        const canvas =
          input.scope === "project" ? currentCanvas(runtime) : undefined;
        const assetCanvas = input.assetRef ? currentCanvas(runtime) : undefined;
        if (input.assetRef) {
          const config = getAgentConfigurable(runtime);
          if (!config.access_token)
            throw new BotError("invalid_asset_ref", "缺少资产访问上下文");
          const client = createUserClient(config.access_token);
          const scope = await loadImageScope(client, config);
          if (!(await assetExists(client, scope.workspaceId, input.assetRef)))
            throw new BotError(
              "invalid_asset_ref",
              "图片不属于当前工作区或已被移除",
            );
        }
        const result = await storage.addMemory(
          {
            scope: input.scope,
            ...(canvas ? { canvasId: canvas } : {}),
            category: input.category,
            content: input.content,
            source: "agent",
            ...(input.topicSlug ? { topicRef: input.topicSlug } : {}),
            ...(input.assetRef ? { assetRef: input.assetRef } : {}),
          },
          {
            ...(input.topicDetail ? { topicDetail: input.topicDetail } : {}),
            ...(assetCanvas ? { anchorCanvasId: assetCanvas } : {}),
            ...(input.anchorLabel ? { anchorLabel: input.anchorLabel } : {}),
          },
        );
        return {
          ok: true,
          entryId: result.item.id,
          scope: input.scope,
          ...(canvas ? { canvasId: canvas } : {}),
          category: result.item.category,
          content: result.item.content,
          ...(input.topicSlug ? { topicSlug: input.topicSlug } : {}),
          deduplicated: result.deduplicated,
          ...(result.anchorId ? { anchorId: result.anchorId } : {}),
          ...(input.assetRef ? { assetRef: input.assetRef } : {}),
          summary: `已记住：${result.item.content}`,
        };
      },
      {
        name: "remember_fact",
        description: "记录用户明确表达的长期偏好或项目事实，不得记录密钥。",
        schema: z.object({
          scope: z.enum(["global", "project"]),
          category: z.enum(BOT_MEMORY_CATEGORIES),
          content: z.string().trim().min(2).max(280),
          topicSlug: z.string().regex(BOT_TOPIC_SLUG_REGEX).optional(),
          topicDetail: z.string().max(4000).optional(),
          assetRef: z
            .string()
            .regex(/^asset:[A-Za-z0-9_-]{8,64}$/)
            .optional(),
          anchorLabel: z.string().trim().max(60).optional(),
        }),
      },
    ),
    tool(
      async (input, runtime) => {
        const canvas =
          input.scope === "project" ? currentCanvas(runtime) : undefined;
        const result = await storage.forgetMemory(
          input.scope,
          canvas,
          input.entryId,
          input.matchText,
        );
        if (!result.removed) return result;
        const removed = result.removed;
        return { ok: true, removed, summary: `已遗忘：${removed.content}` };
      },
      {
        name: "forget_fact",
        description: "按 ID 或唯一关键词移除用户要求遗忘的记忆。",
        schema: z
          .object({
            scope: z.enum(["global", "project"]),
            entryId: z.string().regex(BOT_MEMORY_ID_REGEX).optional(),
            matchText: z.string().trim().min(2).max(200).optional(),
          })
          .refine(
            (input) => !!(input.entryId || input.matchText),
            "必须提供 entryId 或 matchText",
          ),
      },
    ),
    tool(
      async ({ slug }) => {
        const content = await storage.topic(slug);
        if (!content) throw new BotError("topic_not_found", "主题不存在", 404);
        return {
          ok: true,
          slug,
          content,
          lines: content.split("\n").length,
          summary: `已读取主题 ${slug}`,
        };
      },
      {
        name: "read_memory_topic",
        description: "按需读取长期记忆主题。",
        schema: z.object({ slug: z.string().regex(BOT_TOPIC_SLUG_REGEX) }),
      },
    ),
    tool(
      async (input) => {
        const result = await soul.update(
          (current) => {
            let content = input.content;
            if (input.mode === "append_rule")
              content = `${current.trimEnd()}\n\n${input.content}\n`;
            if (input.mode === "replace_section") {
              if (!input.sectionHeading)
                throw new BotError("invalid_input", "需要指定二级标题");
              const lines = current.split("\n");
              const start = lines.findIndex(
                (line) => line.trim() === `## ${input.sectionHeading}`,
              );
              if (start < 0)
                throw new BotError("invalid_input", "未找到指定章节");
              let end = start + 1;
              while (end < lines.length && !/^##\s/.test(lines[end] ?? ""))
                end++;
              lines.splice(start + 1, end - start - 1, input.content);
              content = lines.join("\n");
            }
            return content;
          },
          "update_soul",
          input.reason,
        );
        return {
          ok: true,
          snapshotId: result.snapshotId,
          reason: input.reason,
          bytes: result.bytes,
          summary: `已更新灵魂：${input.reason}`,
        };
      },
      {
        name: "update_soul",
        description: "仅在用户明确要求时调整助手的长期工作准则。",
        schema: z.object({
          mode: z.enum(["append_rule", "replace_section", "replace_all"]),
          content: z.string().trim().min(4).max(4096),
          sectionHeading: z.string().trim().max(80).optional(),
          reason: z.string().trim().min(2).max(120),
        }),
      },
    ),
  ];
}
