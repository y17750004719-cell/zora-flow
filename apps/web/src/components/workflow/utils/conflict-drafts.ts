import {
  legacyStorageKey,
  removeMigratedStorageItem,
  writeMigratedStorageItem,
} from "@/lib/legacy-storage";
import {
  type WorkflowCanvasContent,
  workflowCanvasContentSchema,
} from "@zora/shared";
export type WorkflowConflictDraft = {
  id: string;
  baseVersion: number;
  createdAt: number;
  content: WorkflowCanvasContent;
};

function parseDraft(value: unknown): WorkflowConflictDraft | undefined {
  if (!value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  const { id, baseVersion, createdAt } = record;
  if (
    typeof id !== "string" ||
    !/^[0-9a-f-]{36}$/i.test(id) ||
    typeof baseVersion !== "number" ||
    !Number.isSafeInteger(baseVersion) ||
    baseVersion < 0 ||
    typeof createdAt !== "number" ||
    !Number.isFinite(createdAt)
  )
    return undefined;
  const content = workflowCanvasContentSchema.safeParse(record.content);
  if (content.success)
    return { id, baseVersion, createdAt, content: content.data };
}

const MAX_DRAFTS = 8;
const MAX_DRAFT_CHARS = 1_000_000;
const DRAFT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function conflictDraftPrefix(projectId: string, canvasId: string) {
  return `zora:canvas-draft:${encodeURIComponent(projectId)}:${encodeURIComponent(canvasId)}:`;
}

function draftPrefixPair(prefix: string) {
  return [prefix, legacyStorageKey(prefix)] as const;
}

export function readConflictDrafts(prefix: string): WorkflowConflictDraft[] {
  try {
    const storage = window.localStorage;
    const keys = Array.from({ length: storage.length }, (_, index) =>
      storage.key(index),
    );
    const drafts: WorkflowConflictDraft[] = [];
    const prefixes = draftPrefixPair(prefix);
    for (const key of keys) {
      const matchedPrefix = prefixes.find((candidate) =>
        key?.startsWith(candidate),
      );
      if (!matchedPrefix || !key) continue;
      if (
        matchedPrefix !== prefix &&
        storage.getItem(prefix + key.slice(matchedPrefix.length)) !== null
      )
        continue;
      const raw = storage.getItem(key);
      if (!raw || raw.length > MAX_DRAFT_CHARS) continue;
      let json: unknown;
      try {
        json = JSON.parse(raw);
      } catch {
        continue;
      }
      const draft = parseDraft(json);
      if (!draft || key !== matchedPrefix + draft.id) continue;
      if (Date.now() - draft.createdAt >= DRAFT_TTL_MS) {
        removeMigratedStorageItem(
          prefix + draft.id,
          legacyStorageKey(prefix + draft.id),
        );
      } else {
        if (matchedPrefix !== prefix)
          writeMigratedStorageItem(prefix + draft.id, key, raw);
        drafts.push(draft);
      }
    }
    return drafts.sort((a, b) => b.createdAt - a.createdAt);
  } catch {
    return [];
  }
}

export function writeConflictDraft(
  prefix: string,
  id: string,
  content: WorkflowCanvasContent,
  baseVersion: number,
) {
  const draft = {
    id,
    content: workflowCanvasContentSchema.parse(content),
    baseVersion,
    createdAt: Date.now(),
  };
  const serialized = JSON.stringify(draft);
  try {
    if (serialized.length > MAX_DRAFT_CHARS) return { draft, stored: false };
    const existing = readConflictDrafts(prefix);
    if (
      existing.length >= MAX_DRAFTS &&
      !existing.some((item) => item.id === id)
    )
      return { draft, stored: false };
    const stored = writeMigratedStorageItem(
      prefix + id,
      legacyStorageKey(prefix + id),
      serialized,
    );
    return { draft, stored };
  } catch {
    return { draft, stored: false };
  }
}

export function discardConflictDraft(prefix: string, id: string): void {
  try {
    removeMigratedStorageItem(prefix + id, legacyStorageKey(prefix + id));
  } catch {
    /* The current page can still remove its in-memory copy. */
  }
}

export function downloadConflictDraft(draft: WorkflowConflictDraft) {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(draft, null, 2)], { type: "application/json" }),
  );
  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = `zora-canvas-draft-${draft.id}.json`;
    link.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
