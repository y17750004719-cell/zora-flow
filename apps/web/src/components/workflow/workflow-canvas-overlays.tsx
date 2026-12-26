"use client";
import type { WorkflowConflictDraft } from "./utils/conflict-drafts";
export function WorkflowCanvasStatusAlertPanel({
  saveError,
  editError,
  imageImportError,
  drafts,
  restoredDraft,
  undurableDraftId,
  onRestoreDraft,
  onDownloadDraft,
  onDiscardDraft,
}: {
  saveError?: string | null;
  editError?: string | null;
  imageImportError?: string | null;
  drafts: WorkflowConflictDraft[];
  restoredDraft?: string | null;
  undurableDraftId?: string | undefined;
  onRestoreDraft: (draft: WorkflowConflictDraft) => Promise<void>;
  onDownloadDraft: (draft: WorkflowConflictDraft) => void;
  onDiscardDraft: (id: string) => void;
}) {
  if (
    !saveError &&
    !editError &&
    !imageImportError &&
    drafts.length === 0 &&
    !restoredDraft
  )
    return null;
  return (
    <div className="absolute left-3 top-14 z-20 max-w-sm rounded-xl border border-destructive bg-card p-3 text-xs">
      {(saveError || editError || imageImportError) && (
        <p role="alert" className="text-destructive">
          {saveError || editError || imageImportError}
        </p>
      )}
      {restoredDraft && (
        <output className="block">已恢复到编辑区，等待保存画布。</output>
      )}
      {drafts.length > 0 && (
        <section aria-label="画布冲突草稿" className="mt-2 space-y-2">
          <p>草稿只引用仍可访问的素材。</p>
          {drafts.map((draft) => (
            <div key={draft.id} className="space-y-1">
              <p>
                {new Date(draft.createdAt).toLocaleString()} · 版本{" "}
                {draft.baseVersion}
              </p>
              {draft.id === undurableDraftId && (
                <p>浏览器无法保存此草稿，请下载后再离开。</p>
              )}
              <div className="flex gap-3 underline">
                <button
                  type="button"
                  onClick={() =>
                    void onRestoreDraft(draft).catch(() => undefined)
                  }
                >
                  恢复草稿
                </button>
                <button type="button" onClick={() => onDownloadDraft(draft)}>
                  下载草稿
                </button>
                <button type="button" onClick={() => onDiscardDraft(draft.id)}>
                  丢弃草稿
                </button>
              </div>
            </div>
          ))}
        </section>
      )}
    </div>
  );
}
