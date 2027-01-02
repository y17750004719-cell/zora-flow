import type { OpenPencilDocument } from "@zora/shared";

export type OpenPencilBinding = {
  accessToken: string;
  projectId: string;
  canvasId: string;
  nodeId?: string;
  standalone?: boolean;
  documentId: string;
  onCopy: (document: OpenPencilDocument) => void | Promise<void>;
  onDocument: (document: OpenPencilDocument) => void;
};

export type ProjectDocumentSession = {
  kind: "project-document";
  seq: number;
  binding: OpenPencilBinding;
  expectedFileName: string;
  document: OpenPencilDocument;
  dirty: boolean;
  dirtySeq: number;
  saving: boolean;
  cleanSignal: number;
  acknowledgedDirtySeq?: number | undefined;
  conflictRevision?: number | undefined;
  circuitOpenReason?: string | undefined;
  saveError?: string | undefined;
  reloading?: boolean;
  remoteUpdatePending?: OpenPencilDocument | undefined;
  remoteConflictDismissed?: boolean;
};

export type StandaloneSession = {
  kind: "standalone";
  seq: number;
  workspaceDraft?: boolean;
  canvasId?: string | undefined;
  dirty?: boolean;
  remoteDocumentPending?: OpenPencilDocument | undefined;
  remoteDocumentDismissed?: boolean;
};
export type OpenPencilSession = StandaloneSession | ProjectDocumentSession;

export function applySavedDocument(
  active: ProjectDocumentSession,
  snapshot: ProjectDocumentSession,
  document: OpenPencilDocument,
  exportedForLeave: boolean,
): Partial<ProjectDocumentSession> {
  const reedited = active.dirtySeq !== snapshot.dirtySeq;
  // The SDK only reports boolean transitions. A write receipt alone
  // cannot tell whether edits arrived while the document was already dirty.
  return {
    document,
    saving: false,
    dirty:
      reedited ||
      (!exportedForLeave &&
        active.dirty &&
        active.cleanSignal === snapshot.cleanSignal),
    acknowledgedDirtySeq: reedited ? undefined : snapshot.dirtySeq,
    conflictRevision: undefined,
    saveError: undefined,
  };
}

export function applyEditorDirtyState(
  session: ProjectDocumentSession,
  edited: boolean,
): Partial<ProjectDocumentSession> {
  if (edited) {
    return {
      dirty: true,
      dirtySeq: session.dirtySeq + 1,
      acknowledgedDirtySeq: undefined,
    };
  }
  const savedCurrentEdit =
    session.acknowledgedDirtySeq === session.dirtySeq &&
    !session.saving &&
    !session.saveError &&
    !session.circuitOpenReason;
  return {
    cleanSignal: session.cleanSignal + 1,
    dirty: savedCurrentEdit ? false : session.dirty,
  };
}
