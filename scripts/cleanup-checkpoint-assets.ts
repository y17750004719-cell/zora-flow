import { existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { resolveDataRoot } from "../apps/server/src/config/data-root.js";
import {
  FileDatabase,
  tableRows,
} from "../apps/server/src/database/file-store.js";
import {
  LEGACY_SQLITE_DB_FILENAME,
  SQLITE_DB_FILENAME,
  resolveSqliteDbPath,
} from "../apps/server/src/database/sqlite-connection.js";
import {
  REFERENCE_TABLES,
  synchronizeAssetReferences,
} from "../apps/server/src/features/uploads/asset-reference-service.js";

/** Online SQLite backup captures the WAL before compacting the reference index. */
export async function cleanupCheckpointAssets(dataRoot: string) {
  // Preserve the existing refusal to create a database during maintenance.
  if (
    !existsSync(join(dataRoot, SQLITE_DB_FILENAME)) &&
    !existsSync(join(dataRoot, LEGACY_SQLITE_DB_FILENAME))
  )
    throw new Error(
      "Cannot clean checkpoint assets: SQLite database not found.",
    );
  const db = new FileDatabase(dataRoot);
  // Opening the connection performs any legacy filename migration first.
  const sqlite = db.sqlite;
  const path = resolveSqliteDbPath(dataRoot);
  const backupPath = `${path}.backup-${Date.now()}`;
  const beforeBytes = (await stat(path)).size;
  await sqlite.backup(backupPath);
  const result = await db.transaction((state) => {
    const rows = tableRows(state, "checkpoint_assets");
    const beforeValues = rows.reduce(
      (sum, row) => sum + (Array.isArray(row.values) ? row.values.length : 0),
      0,
    );
    const ids = new Set(rows.map((row) => row.id));
    const retained = tableRows(state, "asset_references").filter(
      (ref) => ref.reference_type === "agent_run" && ids.has(ref.reference_id),
    );
    synchronizeAssetReferences(state);
    for (const ref of retained)
      if (
        !tableRows(state, "asset_references").some((next) => next.id === ref.id)
      )
        throw new Error(`Checkpoint reference lost: ${ref.id}`);
    return {
      checkpoints: rows.length,
      beforeValues,
      afterValues: rows.reduce(
        (sum, row) => sum + (Array.isArray(row.values) ? row.values.length : 0),
        0,
      ),
      preservedReferences: retained.length,
    };
  }, REFERENCE_TABLES);
  return {
    ...result,
    backupPath,
    beforeBytes,
    afterBytes: (await stat(path)).size,
  };
}
if (basename(process.argv[1] ?? "") === "cleanup-checkpoint-assets.ts")
  cleanupCheckpointAssets(resolveDataRoot())
    .then((result) => console.log(JSON.stringify(result, null, 2)))
    .catch((error) => {
      console.error(error);
      process.exitCode = 1;
    });
