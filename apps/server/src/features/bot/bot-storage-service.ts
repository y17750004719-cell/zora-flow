import { randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import {
  BOT_BUDGET,
  type BotMemoryItem,
  type BotMemoryScope,
  type BotVisualAnchor,
  botVisualAnchorSchema,
} from "@zora/shared";
import { BotFileStore } from "./bot-file-store.js";
import { formatMemoryItem, hashText, parseMemory } from "./bot-memory-codec.js";
import {
  BotError,
  assertNoSecrets,
  safeBotPath,
  validateCanvasId,
  validateTopicSlug,
} from "./bot-path-guard.js";

const id = (prefix: string) => `${prefix}_${randomBytes(6).toString("hex")}`;
function memoryParts(scope: BotMemoryScope, canvasId?: string): string[] {
  return scope === "global"
    ? ["MEMORY.md"]
    : ["projects", validateCanvasId(canvasId ?? ""), "MEMORY.md"];
}

export class BotStorageService extends BotFileStore {
  async memory(scope: BotMemoryScope, canvasId?: string) {
    const raw = await this.read(
      memoryParts(scope, canvasId),
      `# ${scope === "global" ? "全局记忆" : "项目记忆"}\n\n`,
    );
    const items = parseMemory(raw, scope, canvasId);
    return {
      raw,
      rawHash: hashText(raw),
      items,
      count: items.length,
      limit: BOT_BUDGET.MEMORY_MAX_ITEMS_PER_SCOPE,
      overflow: Math.max(
        0,
        items.length - BOT_BUDGET.MEMORY_MAX_ITEMS_PER_SCOPE,
      ),
    };
  }
  async addMemory(
    input: Omit<BotMemoryItem, "id" | "date" | "lineHash">,
    extras?: {
      topicDetail?: string;
      anchorCanvasId?: string;
      anchorLabel?: string;
    },
  ): Promise<{
    item: BotMemoryItem;
    deduplicated: boolean;
    anchorId?: string;
  }> {
    return this.transaction(async () => {
      const state = await this.memory(input.scope, input.canvasId);
      assertNoSecrets(JSON.stringify(input));
      if (input.topicRef) validateTopicSlug(input.topicRef);
      const content = input.content.trim().replace(/[\r\n]+/g, " ");
      if (
        !content ||
        content.length > BOT_BUDGET.MEMORY_ITEM_MAX_CHARS ||
        content.includes("<!--")
      )
        throw new BotError("invalid_input", "记忆内容无效");
      const existing = state.items.find(
        (item) => item.content.normalize("NFKC") === content.normalize("NFKC"),
      );
      const item: BotMemoryItem = existing ?? {
        ...input,
        content,
        id: id("mem"),
        date: new Date().toISOString().slice(0, 10),
      };
      const writes: Array<{
        parts: string[];
        before: string | null;
        after: string;
      }> = [];
      if (!existing)
        writes.push({
          parts: memoryParts(input.scope, input.canvasId),
          before: await this.readOptional(
            memoryParts(input.scope, input.canvasId),
          ),
          after: `${state.raw.replace(/\s*$/, "\n")}${formatMemoryItem(item)}\n`,
        });
      if (extras?.topicDetail) {
        if (!input.topicRef)
          throw new BotError("invalid_input", "主题详情需要主题名称");
        const slug = validateTopicSlug(input.topicRef);
        const before = await this.readOptional(["memory", `${slug}.md`]);
        if (
          before === null &&
          (await this.listTopics()).topics.length >= BOT_BUDGET.TOPIC_MAX_FILES
        )
          throw new BotError("topic_limit_reached", "主题数量已达上限");
        const after = `${before ?? ""}${before ? "\n\n" : ""}${extras.topicDetail}`;
        if (Buffer.byteLength(after) > BOT_BUDGET.TOPIC_MAX_BYTES)
          throw new BotError("topic_too_large", "主题内容超过限制");
        assertNoSecrets(after);
        writes.push({ parts: ["memory", `${slug}.md`], before, after });
      }
      let anchorId: string | undefined;
      if (input.assetRef && extras?.anchorCanvasId) {
        const canvas = validateCanvasId(extras.anchorCanvasId);
        const anchors = await this.anchors(canvas);
        const current = anchors.find(
          (anchor) => anchor.assetRef === input.assetRef,
        );
        if (current) anchorId = current.id;
        else {
          if (anchors.length >= BOT_BUDGET.VISUAL_ANCHORS_MAX_ITEMS)
            throw new BotError("anchor_limit_reached", "视觉锚点已达上限");
          const anchor = botVisualAnchorSchema.parse({
            id: id("anc"),
            assetRef: input.assetRef,
            label: extras?.anchorLabel || content.slice(0, 60),
            roleNote: "",
            createdAt: new Date().toISOString(),
          });
          anchorId = anchor.id;
          const parts = ["projects", canvas, "visual-anchors.json"];
          const before = await this.readOptional(parts);
          writes.push({
            parts,
            before,
            after: JSON.stringify([...anchors, anchor], null, 2),
          });
        }
      }
      const written: typeof writes = [];
      try {
        for (const write of writes) {
          await this.write(write.parts, write.after);
          written.push(write);
        }
      } catch (error) {
        for (const write of written.reverse()) {
          if (write.before === null) await this.remove(write.parts);
          else await this.write(write.parts, write.before);
        }
        throw error;
      }
      return {
        item,
        deduplicated: !!existing,
        ...(anchorId ? { anchorId } : {}),
      };
    });
  }
  async updateMemory(
    scope: BotMemoryScope,
    canvasId: string | undefined,
    entryId: string,
    patch: {
      content?: string | undefined;
      category?: BotMemoryItem["category"] | undefined;
    } | null,
  ): Promise<BotMemoryItem> {
    return this.transaction(async () => {
      const state = await this.memory(scope, canvasId);
      const item = state.items.find((entry) => entry.id === entryId);
      if (!item) throw new BotError("memory_not_found", "记忆不存在", 404);
      if (state.items.filter((entry) => entry.id === entryId).length !== 1)
        throw new BotError("ambiguous_match", "记忆 ID 不唯一", 409);
      const next = {
        ...item,
        ...(patch?.content !== undefined ? { content: patch.content } : {}),
        ...(patch?.category !== undefined ? { category: patch.category } : {}),
      };
      if (
        patch &&
        (!next.content.trim() ||
          next.content.length > BOT_BUDGET.MEMORY_ITEM_MAX_CHARS ||
          /[\r\n]/.test(next.content) ||
          next.content.includes("<!--"))
      )
        throw new BotError("invalid_input", "记忆内容无效");
      const lines = state.raw.split(/\r?\n/);
      const index = lines.findIndex(
        (line) => parseMemory(line, scope, canvasId)[0]?.id === entryId,
      );
      if (patch) lines[index] = formatMemoryItem(next);
      else lines.splice(index, 1);
      await this.write(memoryParts(scope, canvasId), lines.join("\n"));
      return patch ? next : item;
    });
  }
  async forgetMemory(
    scope: BotMemoryScope,
    canvasId: string | undefined,
    entryId?: string,
    matchText?: string,
  ) {
    return this.transaction(async () => {
      const state = await this.memory(scope, canvasId);
      const matches = state.items.filter((item) =>
        entryId
          ? item.id === entryId
          : matchText
            ? item.content.includes(matchText)
            : false,
      );
      if (matches.length !== 1)
        return {
          error: matches.length ? "ambiguous_match" : "memory_not_found",
          matches: matches.map(({ id, content }) => ({ id, content })),
        };
      const removed = matches[0] as BotMemoryItem;
      const lines = state.raw.split(/\r?\n/);
      const index = lines.findIndex(
        (line) => parseMemory(line, scope, canvasId)[0]?.id === removed.id,
      );
      lines.splice(index, 1);
      await this.write(memoryParts(scope, canvasId), lines.join("\n"));
      return { removed };
    });
  }
  async moveMemory(
    from: BotMemoryScope,
    to: BotMemoryScope,
    canvasId: string,
    entryId: string,
  ) {
    validateCanvasId(canvasId);
    if (from === to) throw new BotError("invalid_input", "来源和目标不能相同");
    return this.transaction(async () => {
      const source = await this.memory(
        from,
        from === "project" ? canvasId : undefined,
      );
      const target = await this.memory(
        to,
        to === "project" ? canvasId : undefined,
      );
      const matches = source.items.filter((item) => item.id === entryId);
      if (matches.length !== 1)
        throw new BotError(
          matches.length ? "ambiguous_match" : "memory_not_found",
          "记忆不存在或不唯一",
          matches.length ? 409 : 404,
        );
      if (target.items.some((item) => item.id === entryId))
        throw new BotError("ambiguous_match", "目标中已有相同 ID", 409);
      const original = matches[0] as BotMemoryItem;
      const { canvasId: _previousCanvas, ...rest } = original;
      const item = {
        ...rest,
        scope: to,
        ...(to === "project" ? { canvasId } : {}),
      };
      const lines = source.raw.split(/\r?\n/);
      const index = lines.findIndex(
        (line) => parseMemory(line, from, canvasId)[0]?.id === entryId,
      );
      lines.splice(index, 1);
      const targetParts = memoryParts(
        to,
        to === "project" ? canvasId : undefined,
      );
      await this.write(
        targetParts,
        `${target.raw.replace(/\s*$/, "\n")}${formatMemoryItem(item)}\n`,
      );
      try {
        await this.write(
          memoryParts(from, from === "project" ? canvasId : undefined),
          lines.join("\n"),
        );
      } catch (error) {
        await this.write(targetParts, target.raw);
        throw error;
      }
      return item;
    });
  }
  async listTopics() {
    let names: string[];
    try {
      names = await fs.readdir(await safeBotPath(this.dataRoot, "memory"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT")
        return { topics: [], hasArchive: false };
      throw error;
    }
    const topics = await Promise.all(
      names
        .filter(
          (name) =>
            /^[a-z0-9][a-z0-9-]{0,39}\.md$/.test(name) &&
            name !== "archive.md" &&
            name !== "index.md",
        )
        .map(async (name) => {
          const path = await safeBotPath(this.dataRoot, "memory", name);
          const [content, stat] = await Promise.all([
            fs.readFile(path, "utf8"),
            fs.stat(path),
          ]);
          return {
            slug: name.slice(0, -3),
            title: content.split(/\r?\n/)[0]?.replace(/^#\s*/, "") ?? "",
            lines: content.split(/\r?\n/).length,
            bytes: Buffer.byteLength(content),
            updatedAt: stat.mtime.toISOString(),
          };
        }),
    );
    return { topics, hasArchive: names.includes("archive.md") };
  }
  async topic(slug: string): Promise<string> {
    return this.read(["memory", `${validateTopicSlug(slug, true)}.md`]);
  }
  async writeTopic(slug: string, content: string): Promise<void> {
    validateTopicSlug(slug);
    if (Buffer.byteLength(content) > BOT_BUDGET.TOPIC_MAX_BYTES)
      throw new BotError("topic_too_large", "主题内容超过限制");
    return this.transaction(async () => {
      const existing = await this.readOptional(["memory", `${slug}.md`]);
      if (
        existing === null &&
        (await this.listTopics()).topics.length >= BOT_BUDGET.TOPIC_MAX_FILES
      )
        throw new BotError("topic_limit_reached", "主题数量已达上限");
      await this.write(["memory", `${slug}.md`], content);
    });
  }
  async anchors(canvasId: string): Promise<BotVisualAnchor[]> {
    const raw = await this.read(
      ["projects", validateCanvasId(canvasId), "visual-anchors.json"],
      "[]",
    );
    return botVisualAnchorSchema
      .array()
      .max(BOT_BUDGET.VISUAL_ANCHORS_MAX_ITEMS)
      .parse(JSON.parse(raw));
  }
}
