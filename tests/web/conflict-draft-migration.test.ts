import {
  conflictDraftPrefix,
  discardConflictDraft,
  readConflictDrafts,
} from "@/components/workflow/utils/conflict-drafts";
// @vitest-environment jsdom
import { beforeEach, expect, it } from "vitest";
const prefix = conflictDraftPrefix("p", "c");
const old = "loomic:canvas-draft:p:c:";
const id = "00000000-0000-4000-8000-000000000001";
const draft = (version: number, createdAt = Date.now()) =>
  JSON.stringify({
    id,
    baseVersion: version,
    createdAt,
    content: {
      format: "loomic-workflow",
      version: 1,
      nodes: [],
      edges: [],
      viewport: { x: 0, y: 0, zoom: 1 },
    },
  });
beforeEach(() => localStorage.clear());
it("migrates an old draft and discards both copies", () => {
  const value = draft(1);
  localStorage.setItem(old + id, value);
  expect(readConflictDrafts(prefix)[0]?.baseVersion).toBe(1);
  expect(localStorage.getItem(prefix + id)).toBe(value);
  expect(localStorage.getItem(old + id)).toBeNull();
  localStorage.setItem(old + id, value);
  discardConflictDraft(prefix, id);
  expect(readConflictDrafts(prefix)).toEqual([]);
  expect(localStorage.getItem(old + id)).toBeNull();
});
it("prefers the new draft on ID collision and deletes both on expiration", () => {
  localStorage.setItem(old + id, draft(1));
  localStorage.setItem(prefix + id, draft(2));
  expect(readConflictDrafts(prefix).map((x) => x.baseVersion)).toEqual([2]);
  localStorage.setItem(prefix + id, draft(2, Date.now() - 8 * 86400000));
  expect(readConflictDrafts(prefix)).toEqual([]);
  expect(localStorage.getItem(old + id)).toBeNull();
});
it("does not overwrite malformed new drafts with old data", () => {
  localStorage.setItem(prefix + id, "broken");
  localStorage.setItem(old + id, draft(1));
  expect(readConflictDrafts(prefix)).toEqual([]);
  expect(localStorage.getItem(prefix + id)).toBe("broken");
  expect(localStorage.getItem(old + id)).not.toBeNull();
});
