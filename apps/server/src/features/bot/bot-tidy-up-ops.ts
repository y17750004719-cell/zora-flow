// Adapted from stablyai/orca (src/main/bots/soul-memory/bot-memory-ops.ts @ 01a1c30f), MIT License, Copyright (c) 2026 Lovecast Inc.
import {
  BOT_BUDGET,
  BOT_RESERVED_TOPICS,
  type BotMemoryItem,
  type TidyUpModelOutput,
  type TidyUpOperation,
  tidyUpModelOutputSchema,
} from "@zora/shared";
import { BotError, assertNoSecrets } from "./bot-path-guard.js";

export type CheckedOperation = TidyUpOperation & {
  touchesManual: boolean;
  selectedByDefault: boolean;
};
export function parseTidyOutput(text: string): TidyUpModelOutput {
  try {
    const stripped = text
      .trim()
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```$/, "");
    return tidyUpModelOutputSchema.parse(JSON.parse(stripped));
  } catch {
    throw new BotError(
      "tidy_up_invalid_output",
      "模型返回的整理方案格式无效，原记忆未做任何修改，请重试或切换模型。",
      502,
    );
  }
}
export function validateTidyOperations(
  items: BotMemoryItem[],
  operations: TidyUpOperation[],
) {
  const refs = new Map(
    items.map((item) => [`${item.id}#${item.lineHash}`, item]),
  );
  const idCounts = new Map<string, number>();
  for (const item of items)
    idCounts.set(item.id, (idCounts.get(item.id) ?? 0) + 1);
  const used = new Set<string>();
  const accepted: CheckedOperation[] = [];
  const skippedReasons: string[] = [];
  const maxLoss = Math.max(
    1,
    Math.floor(items.length * BOT_BUDGET.TIDY_UP_MAX_LOSS_RATIO),
  );
  let loss = 0;
  for (const op of operations) {
    const ids = op.op === "merge" || op.op === "demote" ? op.ids : [op.id];
    let reason = "";
    if (
      new Set(ids).size !== ids.length ||
      ids.some(
        (ref) =>
          !refs.has(ref) ||
          used.has(ref) ||
          (idCounts.get(ref.split("#")[0] ?? "") ?? 0) !== 1,
      )
    )
      reason = "引用无效、重复或已使用";
    else if (op.op === "merge" && !ids.includes(op.keepId))
      reason = "合并保留项不在引用列表中";
    else if (
      (op.op === "merge" &&
        op.mergedContent &&
        /[\r\n]|<!--/.test(op.mergedContent)) ||
      (op.op === "demote" && /[\r\n]|<!--/.test(op.indexPointer))
    )
      reason = "索引内容必须为单行且不能包含注释";
    else if (op.op === "demote" && BOT_RESERVED_TOPICS.has(op.topicSlug))
      reason = "主题名称为保留名";
    else {
      try {
        assertNoSecrets(JSON.stringify(op));
      } catch (error) {
        if (error instanceof BotError && error.code === "secret_detected")
          reason = "包含疑似敏感凭据";
        else throw error;
      }
    }
    const removed =
      op.op === "merge"
        ? ids.length - 1
        : op.op === "retire"
          ? 1
          : op.op === "demote"
            ? Math.max(0, ids.length - 1)
            : 0;
    if (!reason && loss + removed > maxLoss) reason = "超过单次整理淘汰上限";
    if (reason) {
      skippedReasons.push(reason);
      continue;
    }
    for (const ref of ids) used.add(ref);
    loss += removed;
    const touchesManual = ids.some((ref) => refs.get(ref)?.source === "manual");
    accepted.push({ ...op, touchesManual, selectedByDefault: !touchesManual });
  }
  return { operations: accepted, skippedReasons };
}
