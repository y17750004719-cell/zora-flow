import {
  BOT_BUDGET,
  BOT_PERSONA_PRESETS,
  type BotPersonaPresetId,
} from "@zora/shared";
import { BotHistoryStore } from "./bot-history-store.js";
import { BotError, assertNoSecrets } from "./bot-path-guard.js";
import type { BotStorageService } from "./bot-storage-service.js";

export class BotSoulService {
  readonly history: BotHistoryStore;
  constructor(private readonly storage: BotStorageService) {
    this.history = new BotHistoryStore(storage);
  }
  async update(
    contentOrTransform: string | ((previous: string) => string),
    action: "update_soul" | "apply_preset",
    reason: string,
    expectedUpdatedAt?: string,
    presetId?: BotPersonaPresetId,
  ) {
    return this.storage.transaction(async () => {
      const profile = await this.storage.profile();
      if (expectedUpdatedAt && expectedUpdatedAt !== profile.updatedAt)
        throw new BotError("conflict", "内容已更改，请刷新后重试", 409);
      const previous = await this.storage.soul();
      const content =
        typeof contentOrTransform === "string"
          ? contentOrTransform
          : contentOrTransform(previous);
      assertNoSecrets(content);
      if (Buffer.byteLength(content) > BOT_BUDGET.SOUL_MAX_BYTES)
        throw new BotError("soul_too_large", "灵魂内容超过 4KB 限制");
      const snapshot = await this.history.create(
        { action, scope: "soul", summary: reason.slice(0, 160) },
        { "SOUL.md": previous },
      );
      await this.storage.write(["SOUL.md"], content);
      const updatedAt = new Date(
        Math.max(Date.now(), Date.parse(profile.updatedAt) + 1 || 0),
      ).toISOString();
      await this.storage.write(
        ["bot.json"],
        JSON.stringify(
          {
            ...profile,
            ...(presetId ? { personaPresetId: presetId } : {}),
            updatedAt,
          },
          null,
          2,
        ),
      );
      return {
        content,
        bytes: Buffer.byteLength(content),
        maxBytes: BOT_BUDGET.SOUL_MAX_BYTES,
        snapshotId: snapshot.id,
        updatedAt,
      };
    });
  }
  async preset(presetId: BotPersonaPresetId) {
    const preset = BOT_PERSONA_PRESETS.find((item) => item.id === presetId);
    if (!preset) throw new BotError("invalid_preset", "人格预设无效");
    const result = await this.update(
      preset.content,
      "apply_preset",
      `套用${preset.name}`,
      undefined,
      presetId,
    );
    const profile = await this.storage.profile();
    return { ...result, profile };
  }
  async restore(snapshotId: string) {
    return this.storage.transaction(async () => {
      const snapshot = await this.history.load(snapshotId);
      const paths = Object.keys(snapshot.files);
      for (const path of paths) {
        if (
          path !== "SOUL.md" &&
          path !== "MEMORY.md" &&
          !/^projects\/[A-Za-z0-9_-]{1,128}\/MEMORY\.md$/.test(path) &&
          !/^memory\/[a-z0-9][a-z0-9-]{0,39}\.md$/.test(path)
        )
          throw new BotError("invalid_snapshot", "快照包含非法路径");
      }
      const current = Object.fromEntries(
        await Promise.all(
          paths.map(async (path) => [
            path,
            await this.storage.readOptional(path.split("/")),
          ]),
        ),
      );
      const backup = await this.history.create(
        {
          action: "manual_restore",
          scope: snapshot.meta.scope,
          ...(snapshot.meta.canvasId
            ? { canvasId: snapshot.meta.canvasId }
            : {}),
          summary: `回滚 ${snapshotId}`,
          restoredFromId: snapshotId,
        },
        current,
      );
      for (const [path, content] of Object.entries(snapshot.files)) {
        if (content === null) await this.storage.remove(path.split("/"));
        else await this.storage.write(path.split("/"), content);
      }
      if (paths.includes("SOUL.md")) {
        const profile = await this.storage.profile();
        const updatedAt = new Date(
          Math.max(Date.now(), Date.parse(profile.updatedAt) + 1 || 0),
        ).toISOString();
        await this.storage.write(
          ["bot.json"],
          JSON.stringify({ ...profile, updatedAt }, null, 2),
        );
      }
      const index = await this.history.index();
      if (!index.undoneSnapshotIds.includes(snapshotId))
        index.undoneSnapshotIds.push(snapshotId);
      await this.storage.write(
        ["history", "index.json"],
        JSON.stringify(index),
      );
      return {
        restored: true,
        snapshotId,
        backupSnapshotId: backup.id,
        scope: snapshot.meta.scope,
        ...(snapshot.meta.canvasId ? { canvasId: snapshot.meta.canvasId } : {}),
      };
    });
  }
}
