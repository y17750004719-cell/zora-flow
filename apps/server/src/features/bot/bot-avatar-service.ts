import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import { BOT_BUDGET } from "@zora/shared";
import sharp from "sharp";
import { AGENT_IMAGE_PIXEL_LIMIT } from "../../agent/image-limits.js";
import { detectRasterImageMimeType } from "../../lib/file-validation.js";
import { BotError, ensureBotParent, safeBotPath } from "./bot-path-guard.js";
import type { BotStorageService } from "./bot-storage-service.js";

export class BotAvatarService {
  constructor(private readonly storage: BotStorageService) {}
  async upload(buffer: Buffer) {
    if (buffer.length > BOT_BUDGET.CUSTOM_AVATAR_MAX_BYTES)
      throw new BotError("avatar_too_large", "头像超过 2MB 限制", 413);
    if (!(await detectRasterImageMimeType(buffer)))
      throw new BotError(
        "invalid_avatar_type",
        "仅支持 PNG、JPEG、WebP、GIF 或 AVIF 头像",
      );
    let encoded: Buffer;
    try {
      encoded = await sharp(buffer, {
        limitInputPixels: AGENT_IMAGE_PIXEL_LIMIT,
      })
        .rotate()
        .resize(256, 256, { fit: "cover" })
        .webp({ quality: 88 })
        .toBuffer();
    } catch {
      throw new BotError("invalid_avatar_type", "头像图片无效或像素过大");
    }
    return this.storage.transaction(async () => {
      const path = await ensureBotParent(this.storage.dataRoot, "avatar.webp");
      const profile = await this.storage.profile();
      let previous: Buffer | null;
      try {
        previous = await fs.readFile(path);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") previous = null;
        else throw error;
      }
      const writeBinary = async (contents: Buffer) => {
        const temp = `${path}.${process.pid}.${randomUUID()}.tmp`;
        try {
          await fs.writeFile(temp, contents, { mode: 0o644, flag: "wx" });
          await fs.rename(temp, path);
        } catch (error) {
          await fs.rm(temp, { force: true });
          throw error;
        }
      };
      await writeBinary(encoded);
      const hash = createHash("sha256")
        .update(encoded)
        .digest("hex")
        .slice(0, 12);
      const next = {
        ...profile,
        avatarMode: "custom" as const,
        customAvatar: {
          fileName: "avatar.webp",
          mimeType: "image/webp" as const,
          hash,
          updatedAt: new Date().toISOString(),
        },
        updatedAt: new Date().toISOString(),
      };
      try {
        await this.storage.write(["bot.json"], JSON.stringify(next, null, 2));
      } catch (error) {
        try {
          if (previous === null) await fs.rm(path, { force: true });
          else await writeBinary(previous);
        } catch (rollbackError) {
          throw new AggregateError(
            [error, rollbackError],
            "头像保存失败且无法恢复原文件",
          );
        }
        throw error;
      }
      return { profile: next, avatarUrl: `/api/bot/avatar?v=${hash}` };
    });
  }
  async read(): Promise<Buffer> {
    try {
      return await fs.readFile(
        await safeBotPath(this.storage.dataRoot, "avatar.webp"),
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT")
        throw new BotError("avatar_not_found", "头像不存在", 404);
      throw error;
    }
  }
  async remove() {
    return this.storage.transaction(async () => {
      const profile = await this.storage.profile();
      const next = {
        ...profile,
        avatarMode: "ghost" as const,
        customAvatar: null,
        updatedAt: new Date().toISOString(),
      };
      await this.storage.write(["bot.json"], JSON.stringify(next, null, 2));
      await this.storage.remove(["avatar.webp"]);
      return { profile: next, avatarUrl: null };
    });
  }
}
