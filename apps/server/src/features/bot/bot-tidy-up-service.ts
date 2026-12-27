// Adapted from stablyai/orca (src/main/bots/soul-memory/bot-memory-tidy-up-apply.ts @ 01a1c30f), MIT License, Copyright (c) 2026 Lovecast Inc.
import {
  BOT_BUDGET,
  type BotMemoryItem,
  type BotMemoryScope,
  type TidyUpOperation,
} from "@zora/shared";
import { BotHistoryStore } from "./bot-history-store.js";
import { formatMemoryItem, parseMemory } from "./bot-memory-codec.js";
import {
  BotError,
  assertNoSecrets,
  validateCanvasId,
  validateTopicSlug,
} from "./bot-path-guard.js";
import type { BotStorageService } from "./bot-storage-service.js";
import { parseTidyOutput, validateTidyOperations } from "./bot-tidy-up-ops.js";

function pathFor(scope: BotMemoryScope, canvasId?: string) {
  return scope === "global"
    ? "MEMORY.md"
    : `projects/${validateCanvasId(canvasId ?? "")}/MEMORY.md`;
}
function applyOperations(
  raw: string,
  scope: BotMemoryScope,
  canvasId: string | undefined,
  operations: TidyUpOperation[],
) {
  const lines = raw.split(/\r?\n/);
  const items = parseMemory(raw, scope, canvasId);
  const byRef = new Map(
    items.map((item) => [`${item.id}#${item.lineHash}`, item]),
  );
  const lineById = new Map<string, number>();
  for (const [index, line] of lines.entries()) {
    const parsed = parseMemory(line, scope, canvasId)[0];
    if (parsed) lineById.set(parsed.id, index);
  }
  const removed: Array<{
    id: string;
    line: string;
    reason: string;
    touchesManual: boolean;
    destination: "archive" | "merged";
  }> = [];
  const modified: Array<{
    id: string;
    before: string;
    after: string;
    reason: string;
    mergedFromIds?: string[];
  }> = [];
  const topics = new Map<string, { title: string; lines: string[] }>();
  const removedLines = new Set<number>();
  let merged = 0;
  let retired = 0;
  let demoted = 0;
  let reclassified = 0;
  const remove = (
    item: BotMemoryItem,
    reason: string,
    destination: "archive" | "merged",
  ) => {
    const index = lineById.get(item.id);
    if (index === undefined)
      throw new BotError("invalid_ops", "无法定位记忆条目");
    const line = lines[index] ?? "";
    removed.push({
      id: item.id,
      line,
      reason,
      touchesManual: item.source === "manual",
      destination,
    });
    removedLines.add(index);
  };
  const replace = (
    item: BotMemoryItem,
    next: BotMemoryItem,
    reason: string,
    mergedFromIds?: string[],
  ) => {
    const index = lineById.get(item.id);
    if (index === undefined)
      throw new BotError("invalid_ops", "无法定位记忆条目");
    const before = lines[index] ?? "";
    const after = formatMemoryItem(next);
    lines[index] = after;
    modified.push({
      id: item.id,
      before,
      after,
      reason,
      ...(mergedFromIds ? { mergedFromIds } : {}),
    });
  };
  for (const op of operations) {
    if (op.op === "merge") {
      const keep = byRef.get(op.keepId) as BotMemoryItem;
      const others = op.ids
        .filter((ref) => ref !== op.keepId)
        .map((ref) => byRef.get(ref) as BotMemoryItem);
      for (const item of others) remove(item, op.reason, "merged");
      if (op.mergedContent)
        replace(
          keep,
          { ...keep, content: op.mergedContent },
          op.reason,
          others.map((item) => item.id),
        );
      merged += others.length;
    } else if (op.op === "retire") {
      remove(byRef.get(op.id) as BotMemoryItem, op.reason, "archive");
      retired++;
    } else if (op.op === "reclassify") {
      const item = byRef.get(op.id) as BotMemoryItem;
      replace(item, { ...item, category: op.category }, op.reason);
      reclassified++;
    } else {
      validateTopicSlug(op.topicSlug);
      const entries = op.ids.map((ref) => byRef.get(ref) as BotMemoryItem);
      const first = entries[0] as BotMemoryItem;
      const existing = topics.get(op.topicSlug) ?? {
        title: op.topicTitle,
        lines: [],
      };
      existing.lines.push(...entries.map((item) => `- ${item.content}`));
      topics.set(op.topicSlug, existing);
      replace(
        first,
        { ...first, content: op.indexPointer, topicRef: op.topicSlug },
        op.reason,
      );
      for (const item of entries.slice(1)) remove(item, op.reason, "archive");
      demoted += entries.length;
    }
  }
  return {
    raw: lines.filter((_, index) => !removedLines.has(index)).join("\n"),
    removed,
    modified,
    topics,
    stats: {
      beforeCount: items.length,
      afterCount: items.length - removed.length,
      merged,
      retired,
      demoted,
      reclassified,
    },
  };
}
export class BotTidyUpService {
  private readonly history: BotHistoryStore;
  constructor(private readonly storage: BotStorageService) {
    this.history = new BotHistoryStore(storage);
  }
  async propose(
    scope: BotMemoryScope,
    canvasId: string | undefined,
    modelUsed: string,
    generate: (prompt: string) => Promise<string>,
  ) {
    const current = await this.storage.memory(scope, canvasId);
    const prompt = [
      `请整理以下长期记忆，只输出 JSON 对象 {"summary":"摘要","operations":[]}，引用必须保留 id#hash，不得编造事实。手动条目可建议但用户需确认。可用操作结构：
{"op":"merge","ids":["id#hash","id#hash"],"keepId":"id#hash","mergedContent":"可选精简内容","reason":"原因"}
{"op":"retire","id":"id#hash","reason":"原因","note":"可选说明"}
{"op":"demote","ids":["id#hash"],"topicSlug":"poster-layout","topicTitle":"标题","indexPointer":"索引内容","reason":"原因"}
{"op":"reclassify","id":"id#hash","category":"fact","reason":"原因"}
category 只能是 aesthetic、image_rule、workflow、fact。`,
      ...current.items.map(
        (item) =>
          `[${item.id}#${item.lineHash}] [${item.source}] [${item.category}] ${item.content}`,
      ),
    ].join("\n");
    const output = parseTidyOutput(await generate(prompt));
    const checked = validateTidyOperations(current.items, output.operations);
    const diff = applyOperations(
      current.raw,
      scope,
      canvasId,
      checked.operations,
    );
    return {
      scope,
      ...(canvasId ? { canvasId } : {}),
      baseHash: current.rawHash,
      modelUsed,
      summary: output.summary,
      stats: diff.stats,
      diffs: {
        removed: diff.removed,
        modified: diff.modified,
        added: [],
        topicChanges: await Promise.all(
          [...diff.topics].map(async ([slug, topic]) => ({
            slug,
            title: topic.title,
            isNew: !(await this.storage.topic(slug)),
            appendedLines: topic.lines,
          })),
        ),
      },
      operations: checked.operations,
      skippedReasons: checked.skippedReasons,
    };
  }
  async apply(
    scope: BotMemoryScope,
    canvasId: string | undefined,
    baseHash: string,
    operations: TidyUpOperation[],
  ) {
    return this.storage.transaction(async () => {
      const current = await this.storage.memory(scope, canvasId);
      if (current.rawHash !== baseHash)
        throw new BotError(
          "memory_changed_since_preview",
          "记忆已更改，请重新整理",
          409,
        );
      const checked = validateTidyOperations(current.items, operations);
      if (
        checked.skippedReasons.length ||
        checked.operations.length !== operations.length
      )
        throw new BotError(
          "invalid_ops",
          `整理操作无效：${checked.skippedReasons.join("；")}`,
        );
      const result = applyOperations(
        current.raw,
        scope,
        canvasId,
        checked.operations,
      );
      const changes = new Map<string, string>();
      const existingTopics = await this.storage.listTopics();
      const existingSlugs = new Set(
        existingTopics.topics.map((topic) => topic.slug),
      );
      const additions = [...result.topics.keys()].filter(
        (slug) => !existingSlugs.has(slug),
      );
      if (existingSlugs.size + additions.length > BOT_BUDGET.TOPIC_MAX_FILES)
        throw new BotError("topic_limit_reached", "主题数量已达上限");
      for (const [slug, topic] of result.topics) {
        const old = await this.storage.topic(slug);
        const next = `${old || `# ${topic.title}\n`}\n${topic.lines.join("\n")}\n`;
        if (Buffer.byteLength(next) > BOT_BUDGET.TOPIC_MAX_BYTES)
          throw new BotError("topic_too_large", "主题内容超过限制");
        assertNoSecrets(next);
        changes.set(`memory/${slug}.md`, next);
      }
      const archived = result.removed.filter(
        (item) => item.destination === "archive",
      );
      if (archived.length) {
        const old = await this.storage.topic("archive");
        const next = `${old || "# 归档\n"}\n${archived.map((item) => item.line).join("\n")}\n`;
        if (Buffer.byteLength(next) > BOT_BUDGET.TOPIC_MAX_BYTES)
          throw new BotError("topic_too_large", "归档内容超过限制");
        assertNoSecrets(next);
        changes.set("memory/archive.md", next);
      }
      const memoryPath = pathFor(scope, canvasId);
      const before: Record<string, string | null> = {
        [memoryPath]: await this.storage.readOptional(memoryPath.split("/")),
      };
      for (const path of changes.keys())
        before[path] = await this.storage.readOptional(path.split("/"));
      const snapshot = await this.history.create(
        {
          action: scope === "global" ? "tidy_up_global" : "tidy_up_project",
          scope,
          ...(canvasId ? { canvasId } : {}),
          summary: "整理记忆",
        },
        before,
      );
      for (const [path, content] of changes)
        await this.storage.write(path.split("/"), content);
      await this.storage.write(memoryPath.split("/"), result.raw);
      return { applied: result.stats, snapshotId: snapshot.id };
    });
  }
}
