import { randomUUID } from "node:crypto";
import { tableRows } from "./file-store.js";
import type { FileState, RecordData } from "./file-store.js";

const DEFAULTS: Record<string, RecordData> = {
  profiles: { email: null, display_name: null, avatar_url: null },
  workspaces: { type: "personal" },
  projects: {
    deleted_at: null,
    delete_scheduled_at: null,
    description: null,
    archived_at: null,
    thumbnail_path: null,
    created_by: null,
  },
  design_documents: {
    deleted_at: null,
    preview_asset_id: null,
    preview_revision: null,
    revision: 1,
    last_commit_id: null,
  },
  canvases: {
    canvas_type: "workflow",
    deleted_at: null,
    delete_scheduled_at: null,
    name: "Main Canvas",
    is_primary: false,
    content: {
      format: "zora-workflow",
      version: 1,
      nodes: [],
      edges: [],
      viewport: { x: 0, y: 0, zoom: 1 },
    },
    version: 1,
    created_by: null,
  },
  chat_sessions: {
    agent_engine: null,
    agent_account_id: null,
    external_session_id: null,
    agent_model: null,
    reasoning_effort: null,
    title: "New Chat",
    thread_id: null,
    created_by: null,
    deleted_at: null,
    delete_scheduled_at: null,
  },
  chat_messages: {
    content: "",
    content_blocks: null,
    deleted_at: null,
    delete_scheduled_at: null,
  },
  agent_runs: {
    completed_at: null,
    model: null,
    error_code: null,
    error_message: null,
    performance: null,
    usage: null,
  },
  asset_objects: {
    deleted_at: null,
    delete_scheduled_at: null,
    created_by: null,
    project_id: null,
    mime_type: null,
    byte_size: null,
    orphaned_at: null,
  },
  assets: {
    parent_asset_id: null,
    project_id: null,
    title: null,
    model: null,
    prompt: null,
    mime_type: null,
    width: null,
    height: null,
    version: 1,
    created_by: null,
  },
  background_jobs: {
    status: "queued",
    attempt_count: 0,
    max_attempts: 3,
    vendor_prediction_id: null,
    vendor_name: null,
    vendor_prediction_created_at: null,
    generation_started_at: null,
    generation_completed_at: null,
    vendor_output: null,
    download_completed_at: null,
    payload: {},
    result: null,
    project_id: null,
    canvas_id: null,
    session_id: null,
    thread_id: null,
    error_code: null,
    error_message: null,
    started_at: null,
    completed_at: null,
    failed_at: null,
    canceled_at: null,
  },
  skills: {
    author: "",
    category: "custom",
    description: "",
    version: "1.0.0",
    source: "user",
    skill_content: "",
    icon_name: null,
    is_featured: false,
    license: null,
    metadata: null,
    package_name: null,
    source_url: null,
    created_by: null,
  },
  skill_files: { mime_type: "text/plain" },
  workspace_skills: { enabled: true, config: {}, installed_by: null },
};

export const UNIQUE_KEYS: Record<string, string[][]> = {
  projects: [["workspace_id", "slug"]],
  canvases: [],
  asset_objects: [["bucket", "object_path"]],
  asset_references: [["asset_id", "reference_type", "reference_id"]],
  skills: [["slug"]],
  skill_files: [["skill_id", "file_path"]],
  workspace_settings: [["workspace_id"]],
  workspace_skills: [["workspace_id", "skill_id"]],
};

const REQUIRED: Record<string, string[]> = {
  profiles: ["id"],
  workspaces: ["name", "owner_user_id"],
  projects: ["workspace_id", "name", "slug"],
  canvases: ["project_id", "name"],
  design_documents: [
    "workspace_id",
    "project_id",
    "app_id",
    "title",
    "source_asset_id",
    "editor_version",
    "created_by",
  ],
  chat_sessions: ["canvas_id", "title"],
  chat_messages: ["session_id", "role", "content"],
  agent_runs: ["session_id", "thread_id", "status"],
  asset_objects: ["workspace_id", "bucket", "object_path"],
  asset_references: ["asset_id", "reference_type", "reference_id"],
  assets: ["workspace_id", "url"],
  background_jobs: ["workspace_id", "created_by", "queue_name", "job_type"],
  skills: ["name", "slug"],
  skill_files: ["skill_id", "file_path", "content"],
  workspace_settings: ["workspace_id", "default_model"],
  workspace_skills: ["workspace_id", "skill_id"],
};

export const REFERENCES: Record<string, Record<string, string>> = {
  workspaces: { owner_user_id: "profiles" },
  projects: { workspace_id: "workspaces" },
  canvases: { project_id: "projects" },
  design_documents: {
    workspace_id: "workspaces",
    project_id: "projects",
  },
  chat_sessions: { canvas_id: "canvases" },
  chat_messages: { session_id: "chat_sessions" },
  agent_runs: { session_id: "chat_sessions" },
  asset_objects: { workspace_id: "workspaces", project_id: "projects" },
  asset_references: { asset_id: "asset_objects" },
  assets: {
    workspace_id: "workspaces",
    project_id: "projects",
    parent_asset_id: "assets",
  },
  background_jobs: {
    workspace_id: "workspaces",
    project_id: "projects",
    canvas_id: "canvases",
    session_id: "chat_sessions",
  },
  skill_files: { skill_id: "skills" },
  workspace_settings: { workspace_id: "workspaces" },
  workspace_skills: { workspace_id: "workspaces", skill_id: "skills" },
};

export function visibilityTables(table: string): string[] {
  if (
    [
      "canvases",
      "design_documents",
      "chat_sessions",
      "chat_messages",
      "agent_runs",
      "background_jobs",
      "asset_objects",
      "assets",
    ].includes(table)
  )
    return ["projects", "canvases", "chat_sessions"];
  return [];
}

export function isVisibleRecord(
  state: FileState,
  table: string,
  row: RecordData,
): boolean {
  if (row.deleted_at || (table === "projects" && row.archived_at)) return false;
  for (const [column, parent] of Object.entries(REFERENCES[table] ?? {})) {
    if (
      !["projects", "canvases", "chat_sessions"].includes(parent) ||
      row[column] == null
    )
      continue;
    const owner = state[parent]?.find(
      (candidate) => candidate.id === row[column],
    );
    if (owner && !isVisibleRecord(state, parent, owner)) return false;
  }
  return true;
}

export function recordTables(table: string, deleting = false): string[] {
  const tables = new Set([
    table,
    ...(!deleting ? Object.values(REFERENCES[table] ?? {}) : []),
  ]);
  if (deleting) {
    for (const parent of tables) {
      for (const [child, references] of Object.entries(REFERENCES)) {
        if (Object.values(references).includes(parent)) tables.add(child);
      }
    }
  }
  return [...tables];
}

export function dataError(
  message: string,
  code = "local_storage_error",
): Error & { code: string } {
  return Object.assign(new Error(message), { code });
}

export function validateRecord(
  state: FileState,
  table: string,
  row: RecordData,
  previous?: RecordData,
) {
  for (const key of REQUIRED[table] ?? []) {
    if (row[key] == null)
      throw dataError(`${table}.${key} is required`, "23502");
  }
  for (const keys of [["id"], ...(UNIQUE_KEYS[table] ?? [])]) {
    if (keys.some((key) => row[key] == null)) continue;
    if (
      tableRows(state, table).some(
        (other) =>
          other !== previous && keys.every((key) => other[key] === row[key]),
      )
    ) {
      throw dataError(`Duplicate ${table} ${keys.join(", ")}`, "23505");
    }
  }
  for (const [column, parent] of Object.entries(REFERENCES[table] ?? {})) {
    if (
      row[column] != null &&
      !tableRows(state, parent).some((item) => item.id === row[column])
    ) {
      throw dataError(`Missing ${table}.${column} reference`, "23503");
    }
    const owner = state[parent]?.find((item) => item.id === row[column]);
    if (owner && !isVisibleRecord(state, parent, owner))
      throw dataError(`Deleted ${table}.${column} reference`, "23503");
  }
}

export function insertRecord(
  state: FileState,
  table: string,
  input: RecordData,
): RecordData {
  if (!state[table]) throw dataError(`Unknown table: ${table}`);
  const now = new Date().toISOString();
  const row = {
    id: randomUUID(),
    created_at: now,
    updated_at: now,
    ...(table === "workspace_skills" ? { installed_at: now } : {}),
    ...structuredClone(DEFAULTS[table] ?? {}),
    ...input,
  };
  validateRecord(state, table, row);
  state[table].push(row);
  return row;
}

export function deleteRecords(
  state: FileState,
  table: string,
  rows: RecordData[],
) {
  const ids = new Set(rows.map((row) => row.id));
  for (const [child, references] of Object.entries(REFERENCES)) {
    for (const [column, parent] of Object.entries(references)) {
      if (parent !== table) continue;
      const children = tableRows(state, child).filter((row) =>
        ids.has(row[column]),
      );
      if (
        child === "background_jobs" ||
        child === "asset_objects" ||
        child === "assets"
      ) {
        for (const childRow of children) childRow[column] = null;
      } else {
        deleteRecords(state, child, children);
      }
    }
  }
  const deleted = new Set(rows);
  state[table] = tableRows(state, table).filter((row) => !deleted.has(row));
}
