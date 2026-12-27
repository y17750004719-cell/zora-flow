import { createHash } from "node:crypto";
import {
  BOT_MEMORY_CATEGORY_LABELS,
  type BotMemoryCategory,
  type BotMemoryItem,
  type BotMemoryScope,
} from "@zora/shared";

export function hashText(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}
const categories = Object.fromEntries(
  Object.entries(BOT_MEMORY_CATEGORY_LABELS).map(([key, label]) => [
    label,
    key,
  ]),
) as Record<string, BotMemoryCategory>;
const linePattern =
  /^- (?:\[(\d{4}-\d{2}-\d{2})\]\s*)?(?:\[(审美偏好|生图规则|工作习惯|通用事实)\]\s*)?(?:\[(manual|agent)\]\s*)?(.+?)(?:\s*<!--\s*([^>]+?)\s*-->)?$/;
export function parseMemory(
  text: string,
  scope: BotMemoryScope,
  canvasId?: string,
): BotMemoryItem[] {
  return text.split(/\r?\n/).flatMap((line) => {
    const match = line.match(linePattern);
    if (!match) return [];
    const content = match[4]?.trim() ?? "";
    if (!content) return [];
    const metadata = match[5] ?? "";
    const id =
      metadata.match(/(?:^|\s)id:(mem_[a-z0-9]{8,16})(?:\s|$)/)?.[1] ??
      `mem_${hashText(content.normalize("NFKC").trim()).slice(0, 10)}`;
    const topicRef = metadata.match(
      /(?:^|\s)topic:([a-z0-9][a-z0-9-]{0,39})(?:\s|$)/,
    )?.[1];
    const asset = metadata.match(
      /(?:^|\s)asset:([A-Za-z0-9_-]{8,64})(?:\s|$)/,
    )?.[1];
    return [
      {
        id,
        scope,
        ...(canvasId ? { canvasId } : {}),
        date: match[1] ?? null,
        category: categories[match[2] ?? ""] ?? "fact",
        source: match[3] === "agent" ? "agent" : "manual",
        content,
        ...(topicRef ? { topicRef } : {}),
        ...(asset ? { assetRef: `asset:${asset}` } : {}),
        lineHash: hashText(line).slice(0, 4),
      },
    ];
  });
}
export function formatMemoryItem(item: BotMemoryItem): string {
  const metadata = [
    `id:${item.id}`,
    item.topicRef && `topic:${item.topicRef}`,
    item.assetRef && item.assetRef,
  ]
    .filter(Boolean)
    .join(" ");
  return `- ${item.date ? `[${item.date}] ` : ""}[${BOT_MEMORY_CATEGORY_LABELS[item.category]}] [${item.source}] ${item.content.replace(/[\r\n]+/g, " ")} <!-- ${metadata} -->`;
}
export function serializeMemory(
  items: BotMemoryItem[],
  scope: BotMemoryScope,
): string {
  return `# ${scope === "global" ? "全局记忆" : "项目记忆"}\n\n${items.map(formatMemoryItem).join("\n")}${items.length ? "\n" : ""}`;
}
