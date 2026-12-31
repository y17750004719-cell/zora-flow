import { randomUUID } from "node:crypto";
import type { FileState, RecordData } from "../../database/file-store.js";

export const DELETION_GRACE_MS = 7 * 86400_000;
export const REFERENCE_TABLES = [
  "projects",
  "canvases",
  "design_documents",
  "chat_sessions",
  "chat_messages",
  "agent_runs",
  "background_jobs",
  "asset_objects",
  "asset_references",
  "assets",
  "agent_store",
  "checkpoint_assets",
];

export type AssetReferenceType =
  | "design_document"
  | "canvas"
  | "chat"
  | "agent_run"
  | "job"
  | "project"
  | "agent_store";

function record(value: unknown): RecordData {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as RecordData)
    : {};
}

function strings(value: unknown): string[] {
  if (typeof value === "string") {
    if (value.startsWith("data:")) return [];
    try {
      const decoded = decodeURIComponent(value);
      return decoded === value ? [value] : [value, decoded];
    } catch {
      return [value];
    }
  }
  if (Array.isArray(value)) return value.flatMap(strings);
  return Object.values(record(value)).flatMap(strings);
}

type MatchNode = {
  edges: Map<string, MatchNode>;
  matches: RecordData[];
  fallback?: MatchNode;
};

function indexAssetMentions(assets: RecordData[]) {
  const exact = new Map<string, RecordData[]>();
  const root: MatchNode = { edges: new Map(), matches: [] };
  for (const asset of assets) {
    const id = String(asset.id);
    const path = String(asset.object_path);
    for (const key of new Set([id, path])) {
      const matches = exact.get(key) ?? [];
      matches.push(asset);
      exact.set(key, matches);
    }
    for (const marker of new Set([
      `oss://${id}`,
      `/uploads/${id}/`,
      `${asset.bucket}/${path}`,
    ])) {
      let node = root;
      for (const char of marker) {
        let next = node.edges.get(char);
        if (!next) {
          next = { edges: new Map(), matches: [] };
          node.edges.set(char, next);
        }
        node = next;
      }
      node.matches.push(asset);
    }
  }
  // Aho–Corasick preserves historical substring matches in one pass over each value.
  const pending = [...root.edges.values()];
  for (const child of pending) child.fallback = root;
  for (const node of pending) {
    for (const [char, child] of node.edges) {
      let fallback = node.fallback;
      while (fallback && !fallback.edges.has(char))
        fallback = fallback.fallback;
      child.fallback = fallback?.edges.get(char) ?? root;
      for (const match of child.fallback.matches) child.matches.push(match);
      pending.push(child);
    }
  }
  return (values: string[]) => {
    const found = new Set<RecordData>();
    for (const value of values) {
      for (const asset of exact.get(value) ?? []) found.add(asset);
      if (!value.includes("/")) continue;
      let node = root;
      for (const char of value) {
        while (node.fallback && !node.edges.has(char)) node = node.fallback;
        node = node.edges.get(char) ?? root;
        for (const asset of node.matches) found.add(asset);
      }
    }
    return found;
  };
}

export type ReferenceDocument = {
  type: AssetReferenceType;
  row: RecordData;
  values: string[];
  projectId?: unknown;
};

export const referenceKey = (type: unknown, id: unknown) =>
  JSON.stringify([type, id]);

export function collectReferenceDocuments(
  state: FileState,
): ReferenceDocument[] {
  const documents: ReferenceDocument[] = [];
  const add = (
    type: AssetReferenceType,
    row: RecordData,
    value: unknown,
    projectId?: unknown,
  ) => {
    documents.push({ type, row, values: strings(value), projectId });
  };
  for (const row of state.canvases ?? [])
    add("canvas", row, row.content, row.project_id);
  for (const row of state.design_documents ?? [])
    add(
      "design_document",
      row,
      [row.source_asset_id, row.preview_asset_id],
      row.project_id,
    );
  for (const row of state.chat_messages ?? []) add("chat", row, row);
  for (const row of state.agent_runs ?? []) add("agent_run", row, row);
  for (const row of state.checkpoint_assets ?? [])
    add("agent_run", row, row.values);
  for (const row of state.background_jobs ?? [])
    add("job", row, [row.payload, row.result], row.project_id);
  for (const row of state.agent_store ?? [])
    add(
      "agent_store",
      { ...row, id: JSON.stringify([row.namespace, row.key]) },
      row.value,
    );
  for (const row of state.projects ?? []) {
    if (typeof row.thumbnail_path === "string")
      add("project", row, `oss://project-assets/${row.thumbnail_path}`, row.id);
  }

  return documents;
}

/** Full repair and incremental writes use identical matching/deletion rules. */
export function synchronizeAssetReferences(
  state: FileState,
  now = Date.now(),
  scope?: { documents: ReferenceDocument[]; keys: Set<string> },
) {
  const documents = scope?.documents ?? collectReferenceDocuments(state);
  const assets = state.asset_objects ?? [];
  const projects = new Map(
    state.projects?.map((project) => [project.id, project]),
  );
  const paths = new Set(
    assets.map((asset) => `${asset.bucket}/${asset.object_path}`),
  );
  for (const doc of documents) {
    for (const value of doc.values) {
      for (const match of value.matchAll(
        /(?:oss:\/\/|\/api\/local-files\/)(project-assets|chat-attachments)\/([^\s"'<>?#)]+)/g,
      )) {
        const bucket = match[1];
        const objectPath = match[2];
        if (
          !objectPath ||
          objectPath.includes("\\") ||
          objectPath
            .split("/")
            .some((part) => !part || part === "." || part === "..")
        )
          continue;
        const key = `${bucket}/${objectPath}`;
        if (paths.has(key)) continue;
        const project = projects.get(doc.projectId);
        assets.push({
          id: randomUUID(),
          bucket,
          object_path: objectPath,
          workspace_id: project?.workspace_id ?? objectPath.split("/")[0],
          project_id: project?.id ?? null,
          created_at: new Date(now).toISOString(),
          orphaned_at: null,
          deleted_at: null,
          delete_scheduled_at: null,
        });
        paths.add(key);
      }
    }
  }
  state.asset_objects = assets;
  const previous = new Map<string, RecordData>();
  const previouslyReferenced = new Set<unknown>();
  const nextCounts = new Map<unknown, number>();
  const affected = new Set<unknown>();
  const references: RecordData[] = [];
  const byDocument = new Map<string, unknown[]>();
  const append = (ref: RecordData) => {
    references.push(ref);
    nextCounts.set(ref.asset_id, (nextCounts.get(ref.asset_id) ?? 0) + 1);
    const key = referenceKey(ref.reference_type, ref.reference_id);
    const ids = byDocument.get(key) ?? [];
    ids.push(ref.asset_id);
    byDocument.set(key, ids);
  };
  for (const ref of state.asset_references ?? []) {
    previous.set(
      JSON.stringify([ref.asset_id, ref.reference_type, ref.reference_id]),
      ref,
    );
    previouslyReferenced.add(ref.asset_id);
  }
  if (scope)
    for (const ref of previous.values()) {
      if (scope.keys.has(referenceKey(ref.reference_type, ref.reference_id)))
        affected.add(ref.asset_id);
      else append(ref);
    }
  const findMentions = indexAssetMentions(assets);
  const byAsset = new Map<unknown, ReferenceDocument[]>();
  for (const doc of documents) {
    for (const asset of findMentions(doc.values)) {
      const related = byAsset.get(asset.id) ?? [];
      related.push(doc);
      byAsset.set(asset.id, related);
      affected.add(asset.id);
    }
  }
  const timestamp = new Date(now).toISOString();
  const scheduledAt = new Date(now + DELETION_GRACE_MS).toISOString();
  for (const asset of assets) {
    if (scope && !affected.has(asset.id)) continue;
    for (const doc of byAsset.get(asset.id) ?? []) {
      const key = JSON.stringify([asset.id, doc.type, doc.row.id]);
      append(
        previous.get(key) ?? {
          id: randomUUID(),
          asset_id: asset.id,
          reference_type: doc.type,
          reference_id: doc.row.id,
          created_at: timestamp,
        },
      );
    }
    if (nextCounts.has(asset.id)) {
      asset.orphaned_at = null;
      asset.deleted_at = null;
      asset.delete_scheduled_at = null;
    } else if (previouslyReferenced.has(asset.id) && !asset.deleted_at) {
      asset.orphaned_at = timestamp;
      asset.deleted_at = timestamp;
      asset.delete_scheduled_at = scheduledAt;
    }
  }
  state.asset_references = references;
  // Retained checkpoints only need the assets they keep live.
  for (const checkpoint of state.checkpoint_assets ?? []) {
    const key = referenceKey("agent_run", checkpoint.id);
    if (!scope || scope.keys.has(key))
      checkpoint.values = byDocument.get(key) ?? [];
  }
}
