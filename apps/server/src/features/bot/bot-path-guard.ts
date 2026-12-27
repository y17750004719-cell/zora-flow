// Adapted from stablyai/orca (src/main/bots/soul-memory/bot-memory-editor-save.ts @ 01a1c30f), MIT License, Copyright (c) 2026 Lovecast Inc.
import { promises as fs } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import {
  BOT_CANVAS_ID_REGEX,
  BOT_RESERVED_TOPICS,
  BOT_TOPIC_SLUG_REGEX,
} from "@zora/shared";
import { isWithinRoot } from "../../lib/path-within.js";

export class BotError extends Error {
  constructor(
    public code: string,
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

export function validateCanvasId(id: string): string {
  if (!BOT_CANVAS_ID_REGEX.test(id))
    throw new BotError("invalid_canvas_id", "画布 ID 无效");
  return id;
}

export function validateTopicSlug(slug: string, allowArchive = false): string {
  if (
    !BOT_TOPIC_SLUG_REGEX.test(slug) ||
    (BOT_RESERVED_TOPICS.has(slug) && !(allowArchive && slug === "archive"))
  ) {
    throw new BotError("invalid_slug", "主题名称无效");
  }
  return slug;
}

const secretPatterns = [
  /sk-[A-Za-z0-9_-]{20,}/gi,
  /AIza[0-9A-Za-z_-]{30,}/g,
  /(?:ghp_|github_pat_)[A-Za-z0-9_]{20,}/g,
  /Bearer\s+[A-Za-z0-9._-]{20,}/gi,
  /-----BEGIN [^-]*PRIVATE KEY-----/g,
  /\b(?:api[_-]?key|password)\s*[:=]\s*["']?[^\s"']{8,}/gi,
];
export function assertNoSecrets(value: string): void {
  if (
    secretPatterns.some((pattern) => {
      pattern.lastIndex = 0;
      return pattern.test(value);
    })
  ) {
    throw new BotError(
      "secret_detected",
      "检测到疑似密钥或敏感凭据，已阻止写入记忆",
    );
  }
}
export function redactSecrets(value: string): string {
  return secretPatterns.reduce((text, pattern) => {
    pattern.lastIndex = 0;
    return text.replace(pattern, "[REDACTED]");
  }, value);
}

/** Reject symlinks anywhere inside the bot tree, including the final component. */
export async function safeBotPath(
  dataRoot: string,
  ...parts: string[]
): Promise<string> {
  const base = resolve(dataRoot);
  await fs.mkdir(base, { recursive: true });
  const root = join(base, "bot");
  const target = resolve(root, ...parts);
  if (!isWithinRoot(root, target))
    throw new BotError("invalid_path", "路径超出助手数据目录");
  const relativeParts = relative(base, target).split(sep).filter(Boolean);
  let current = base;
  const realBase = await fs.realpath(base);
  for (const part of relativeParts) {
    current = join(current, part);
    try {
      const stat = await fs.lstat(current);
      if (stat.isSymbolicLink())
        throw new BotError("invalid_path", "助手数据路径不允许符号链接");
      const real = await fs.realpath(current);
      if (!isWithinRoot(realBase, real))
        throw new BotError("invalid_path", "路径超出助手数据目录");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return target;
}
export async function ensureBotParent(
  dataRoot: string,
  ...parts: string[]
): Promise<string> {
  const target = await safeBotPath(dataRoot, ...parts);
  await fs.mkdir(dirname(target), { recursive: true });
  return safeBotPath(dataRoot, ...parts);
}
