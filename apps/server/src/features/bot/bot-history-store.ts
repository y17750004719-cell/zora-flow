// Adapted from stablyai/orca (src/main/bots/soul-memory/bot-memory-history.ts @ 01a1c30f), MIT License, Copyright (c) 2026 Lovecast Inc.
import { randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import {
  BOT_BUDGET,
  type BotHistorySnapshotMeta,
  botHistorySnapshotMetaSchema,
} from "@zora/shared";
import { BotError, redactSecrets, safeBotPath } from "./bot-path-guard.js";
import type { BotStorageService } from "./bot-storage-service.js";

type Snapshot = {
  meta: BotHistorySnapshotMeta;
  files: Record<string, string | null>;
};
type HistoryIndex = {
  snapshots: BotHistorySnapshotMeta[];
  undoneSnapshotIds: string[];
};
const snapshotIdPattern = /^[0-9]{8}T[0-9]{6}Z-[a-z_]+-[a-f0-9]{8}$/;
export class BotHistoryStore {
  constructor(private readonly storage: BotStorageService) {}
  async index(): Promise<HistoryIndex> {
    const parsed = JSON.parse(
      await this.storage.read(
        ["history", "index.json"],
        '{"snapshots":[],"undoneSnapshotIds":[]}',
      ),
    ) as HistoryIndex;
    return {
      snapshots: botHistorySnapshotMetaSchema.array().parse(parsed.snapshots),
      undoneSnapshotIds: Array.isArray(parsed.undoneSnapshotIds)
        ? parsed.undoneSnapshotIds.filter(
            (id): id is string =>
              typeof id === "string" && snapshotIdPattern.test(id),
          )
        : [],
    };
  }
  /** Caller holds the storage transaction lock. */
  async create(
    meta: Omit<BotHistorySnapshotMeta, "id" | "createdAt">,
    files: Record<string, string | null>,
  ): Promise<BotHistorySnapshotMeta> {
    const createdAt = new Date().toISOString();
    const id = `${createdAt.replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z")}-${meta.action}-${randomBytes(4).toString("hex")}`;
    const entry = botHistorySnapshotMetaSchema.parse({
      ...meta,
      id,
      createdAt,
    });
    const safeFiles = Object.fromEntries(
      Object.entries(files).map(([path, content]) => [
        path,
        content === null ? null : redactSecrets(content),
      ]),
    );
    await this.storage.write(
      ["history", `${id}.json`],
      JSON.stringify({ meta: entry, files: safeFiles } satisfies Snapshot),
    );
    const index = await this.index();
    const all = [entry, ...index.snapshots];
    const kept = all.slice(0, BOT_BUDGET.HISTORY_MAX_SNAPSHOTS);
    const keptIds = new Set(kept.map((item) => item.id));
    await this.storage.write(
      ["history", "index.json"],
      JSON.stringify({
        snapshots: kept,
        undoneSnapshotIds: index.undoneSnapshotIds.filter((item) =>
          keptIds.has(item),
        ),
      }),
    );
    for (const old of all.slice(BOT_BUDGET.HISTORY_MAX_SNAPSHOTS)) {
      if (snapshotIdPattern.test(old.id))
        await this.storage.remove(["history", `${old.id}.json`]);
    }
    const dir = await safeBotPath(this.storage.dataRoot, "history");
    for (const name of await fs.readdir(dir)) {
      if (!name.endsWith(".tmp")) continue;
      const path = await safeBotPath(this.storage.dataRoot, "history", name);
      const stat = await fs.stat(path);
      if (
        Date.now() - stat.mtimeMs > 300_000 &&
        !name.includes(`.${process.pid}.`)
      )
        await fs.rm(path, { force: true });
    }
    return entry;
  }
  async load(id: string): Promise<Snapshot> {
    if (!snapshotIdPattern.test(id))
      throw new BotError("snapshot_not_found", "快照不存在", 404);
    const index = await this.index();
    if (!index.snapshots.some((entry) => entry.id === id))
      throw new BotError("snapshot_not_found", "快照不存在", 404);
    const raw = await this.storage.read(["history", `${id}.json`]);
    if (!raw) throw new BotError("snapshot_not_found", "快照不存在", 404);
    return JSON.parse(raw) as Snapshot;
  }
}
