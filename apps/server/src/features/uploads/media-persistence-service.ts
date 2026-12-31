import type { ServerEnv } from "../../config/env.js";
import {
  FileDatabase,
  type FileState,
  type RecordChange,
  type RecordData,
  type TransactionContext,
} from "../../database/file-store.js";
import { sqlTable } from "../../database/sqlite-connection.js";
import {
  REFERENCE_TABLES,
  collectReferenceDocuments,
  referenceKey,
  synchronizeAssetReferences,
} from "./asset-reference-service.js";
import { externalizeMedia, mediaWorkspace } from "./inline-media.js";

const SOURCE_TABLES = [
  "projects",
  "canvases",
  "design_documents",
  "chat_messages",
  "agent_runs",
  "background_jobs",
  "agent_store",
  "checkpoint_assets",
];

export function createMediaDatabase(
  env: Pick<ServerEnv, "localStorageRoot" | "port"> & { dataRoot?: string },
) {
  const service = new MediaPersistenceService(`http://localhost:${env.port}`);
  return new FileDatabase(env.dataRoot, env.localStorageRoot, (context) =>
    service.prepare(context),
  );
}

/** Media/reference changes join the source transaction before its durable commit. */
export class MediaPersistenceService {
  constructor(readonly baseUrl: string) {}

  async synchronizeAll(database: FileDatabase) {
    await database.transaction(
      async (state) => {
        for (const table of SOURCE_TABLES) {
          const rows = state[table] ?? [];
          for (const [index, row] of rows.entries()) {
            rows[index] = await externalizeMedia(
              row,
              database.storageRoot,
              state.asset_objects ?? [],
              mediaWorkspace(state, row),
              this.baseUrl,
            );
          }
        }
        synchronizeAssetReferences(state);
      },
      [...REFERENCE_TABLES, "workspaces"],
    );
  }

  async prepare(context: TransactionContext): Promise<unknown> {
    const { state, database, load } = context;
    const initial = context.changes();
    if (!initial.length) return context.result;
    let externalized = false;
    for (const change of initial) {
      const row = change.after;
      if (!row) continue;
      if (
        ["asset_objects", "asset_references", "checkpoint_assets"].includes(
          change.table,
        ) ||
        !JSON.stringify(row).includes("data:image/")
      )
        continue;
      const assets = load("asset_objects");
      load("projects");
      load("workspaces");
      // Keep the returned row object in sync with the persisted representation.
      Object.assign(
        row,
        await externalizeMedia(
          row,
          database.storageRoot,
          assets,
          mediaWorkspace(state, row),
          this.baseUrl,
        ),
      );
      externalized = true;
    }
    const changes = context.changes();
    const changed: FileState = {};
    const removed: FileState = {};
    for (const change of changes) {
      if (!SOURCE_TABLES.includes(change.table)) continue;
      if (change.after) {
        changed[change.table] ??= [];
        changed[change.table]?.push(change.after);
      }
      if (change.before) {
        removed[change.table] ??= [];
        removed[change.table]?.push(change.before);
      }
    }
    const documents = collectReferenceDocuments(changed);
    const keys = new Set(
      [...documents, ...collectReferenceDocuments(removed)].map((doc) =>
        referenceKey(doc.type, doc.row.id),
      ),
    );
    // Late asset registration can resolve old URLs; SQL returns only candidate records.
    const registered = changes.filter(
      (change) =>
        change.table === "asset_objects" &&
        change.after &&
        (!change.before ||
          change.before.object_path !== change.after.object_path ||
          change.before.bucket !== change.after.bucket),
    );
    const byTable = new Map<string, Map<string, RecordChange>>();
    for (const change of changes) {
      const row = change.before ?? change.after;
      if (!row) continue;
      const map = byTable.get(change.table) ?? new Map();
      map.set(
        String(row.id ?? JSON.stringify([row.namespace, row.key])),
        change,
      );
      byTable.set(change.table, map);
    }
    for (const change of registered) {
      const asset = change.after;
      if (!asset) continue;
      for (const table of SOURCE_TABLES) {
        const candidates = database.sqlite
          .prepare(
            `SELECT data FROM ${sqlTable(table)} WHERE instr(data, ?) > 0 OR instr(data, ?) > 0`,
          )
          .all(String(asset.id), String(asset.object_path)) as {
          data: string;
        }[];
        const updates = byTable.get(table);
        const rows: RecordData[] = candidates.flatMap(({ data }) => {
          const saved = JSON.parse(data) as RecordData;
          const change = updates?.get(
            String(saved.id ?? JSON.stringify([saved.namespace, saved.key])),
          );
          return change ? (change.after ? [change.after] : []) : [saved];
        });
        for (const doc of collectReferenceDocuments({ [table]: rows })) {
          const key = referenceKey(doc.type, doc.row.id);
          if (!keys.has(key)) {
            documents.push(doc);
            keys.add(key);
          }
        }
      }
    }
    if (keys.size) {
      load("asset_objects");
      load("asset_references");
      load("projects");
      synchronizeAssetReferences(state, Date.now(), { documents, keys });
    }
    return externalized
      ? externalizeMedia(
          context.result,
          database.storageRoot,
          load("asset_objects"),
          mediaWorkspace(state),
          this.baseUrl,
        )
      : context.result;
  }
}
