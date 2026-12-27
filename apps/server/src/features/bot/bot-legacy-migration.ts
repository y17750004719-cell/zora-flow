import { constants } from "node:fs";
import { access } from "node:fs/promises";
import type { BaseStore } from "@langchain/langgraph-checkpoint";
import { BOT_BUDGET } from "@zora/shared";
import {
  BotError,
  assertNoSecrets,
  safeBotPath,
  validateCanvasId,
} from "./bot-path-guard.js";
import type { BotStorageService } from "./bot-storage-service.js";

/** Read legacy StoreBackend records without deleting or updating the source. */
export async function migrateLegacyMemory(
  storage: BotStorageService,
  canvasId: string,
  store: BaseStore,
) {
  validateCanvasId(canvasId);
  return storage.transaction(async () => {
    const parts = ["projects", canvasId, "MEMORY.md"];
    const path = await safeBotPath(storage.dataRoot, ...parts);
    try {
      await access(path, constants.F_OK);
      return false;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const namespace = ["projects", canvasId, "memories"];
    const records = await store.search(namespace, { limit: 1000 });
    const lines: string[] = [];
    for (const record of records) {
      if (JSON.stringify(record.namespace) !== JSON.stringify(namespace))
        continue;
      const value = record.value.content;
      const content = Array.isArray(value)
        ? value.join("\n")
        : typeof value === "string"
          ? value
          : "";
      for (const raw of content.split(/\r?\n/)) {
        const text = raw.replace(/^\s*[-*]\s*/, "").trim();
        if (!text || text.startsWith("#")) continue;
        assertNoSecrets(text);
        if (text.includes("<!--"))
          throw new BotError(
            "invalid_legacy_memory",
            "历史记忆包含注释标记，未自动迁移，请先人工检查",
          );
        if (text.length > BOT_BUDGET.MEMORY_ITEM_MAX_CHARS)
          throw new BotError(
            "legacy_memory_too_long",
            "历史记忆包含超长条目，未自动迁移，请先人工检查",
          );
        lines.push(`- [通用事实] [manual] ${text}`);
      }
    }
    if (!lines.length) return false;
    await storage.write(
      parts,
      `# 项目记忆\n\n<!-- 从旧版只读记忆导入；原记录保留 -->\n${lines.join("\n")}\n`,
    );
    return true;
  });
}
