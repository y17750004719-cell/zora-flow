"use client";

import { useToast } from "@/components/toast";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import type { OpenPencilEditor } from "@open-pencil/embed";
import type { OpenPencilDocument } from "@zora/shared";
import {
  type ReactNode,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  OpenPencilConflictError,
  copyOpenPencilDocument,
  fetchOpenPencilDocument,
  fetchOpenPencilSource,
  fetchOpenPencilStatus,
  saveOpenPencilDocument,
} from "./api";
import {
  assertOpenPencilSaveTarget,
  connectOpenPencilDocument,
  unsafeOpenPencilSave,
} from "./bridge";
import { supportsOpenPencilDocuments } from "./capabilities";
import {
  type OpenPencilBinding,
  type OpenPencilSession,
  type ProjectDocumentSession,
  applyEditorDirtyState,
  applySavedDocument,
} from "./session";

type Entry = {
  source: "sidebar" | "node";
  nodeId?: string;
  documentId?: string | undefined;
  beforeEnter?: () => void | Promise<void>;
  onAfterReturn?: () => void;
  resolveDocument?: () => Promise<OpenPencilBinding>;
};
type Stage = {
  status: "idle" | "loading" | "open" | "hidden-alive" | "error";
  url?: string;
  origin?: string;
  error?: string;
  session?: OpenPencilSession;
};

const messageFrom = (error: unknown, fallback: string) =>
  error instanceof Error && error.name !== "TimeoutError"
    ? error.message
    : fallback;

function useOpenPencilController() {
  const [stage, setStage] = useState<Stage>({ status: "idle" });
  const [chatRightInset, setChatRightInset] = useState(0);
  const [chatResizing, setChatResizing] = useState(false);
  const [reopenChat, setReopenChat] = useState<(() => void) | null>(null);
  const [bundleError, setBundleError] = useState<string>();
  const current = useRef(stage);
  const sequence = useRef(0);
  const transitioning = useRef(false);
  const beforeEditorEnter = useRef<(() => Promise<boolean>) | null>(null);
  const request = useRef<AbortController | null>(null);
  const connection = useRef<AbortController | null>(null);
  const frame = useRef<HTMLIFrameElement | null>(null);
  const handle = useRef<OpenPencilEditor | null>(null);
  const returnToCanvas = useRef<(() => void) | undefined>(undefined);
  const canvasEntry = useRef<((entry: Entry) => Entry) | null>(null);
  const retryEntry = useRef<Entry | null>(null);
  const previews = useRef(new Map<string, AbortController>());
  const { confirm, confirmWithAlternate, dialog } = useConfirmDialog();
  const reportError = useToast(true)?.error;

  const update = useCallback((next: Stage) => {
    current.current = next;
    setStage(next);
  }, []);
  const projectSession = useCallback((seq?: number) => {
    const session = current.current.session;
    return session?.kind === "project-document" &&
      (seq === undefined || session.seq === seq)
      ? session
      : undefined;
  }, []);
  const patch = useCallback(
    (seq: number, edited: Partial<ProjectDocumentSession>) => {
      const session = projectSession(seq);
      if (session)
        update({ ...current.current, session: { ...session, ...edited } });
    },
    [projectSession, update],
  );

  const disconnect = useCallback(() => {
    handle.current?.close();
    handle.current = null;
    connection.current?.abort();
    connection.current = null;
  }, []);
  useEffect(() => {
    const pending = previews.current;
    return () => {
      request.current?.abort();
      disconnect();
      for (const controller of pending.values()) controller.abort();
      pending.clear();
    };
  }, [disconnect]);

  const publishDocument = useCallback(
    (binding: OpenPencilBinding, document: OpenPencilDocument) => {
      binding.onDocument(document);
      previews.current.get(document.id)?.abort();
      previews.current.delete(document.id);
      if (document.previewRevision === document.revision) return;
      const polling = new AbortController();
      previews.current.set(document.id, polling);
      const signal = AbortSignal.any([
        polling.signal,
        AbortSignal.timeout(12000),
      ]);
      void (async () => {
        try {
          for (let attempt = 0; attempt < 18 && !signal.aborted; attempt++) {
            const latest = await fetchOpenPencilDocument(
              binding.accessToken,
              document.id,
              signal,
            );
            if (latest.revision !== document.revision) return;
            if (latest.previewRevision === latest.revision) {
              binding.onDocument(latest);
              return;
            }
            await new Promise((resolve) => window.setTimeout(resolve, 500));
          }
          if (!polling.signal.aborted)
            reportError?.(
              "设计稿已保存，封面暂未更新。重新打开设计稿可刷新封面。",
            );
        } catch (error) {
          if (!polling.signal.aborted)
            reportError?.(messageFrom(error, "设计稿已保存，封面更新超时。"));
        } finally {
          if (previews.current.get(document.id) === polling)
            previews.current.delete(document.id);
        }
      })();
    },
    [reportError],
  );

  const assertTarget = useCallback(
    (session: ProjectDocumentSession, file: File) => {
      const active = projectSession(session.seq);
      if (active?.circuitOpenReason) throw new Error(active.circuitOpenReason);
      try {
        assertOpenPencilSaveTarget(
          session.seq,
          active?.seq,
          file,
          session.expectedFileName,
        );
      } catch (error) {
        patch(session.seq, {
          circuitOpenReason: unsafeOpenPencilSave,
          dirty: true,
        });
        throw error;
      }
    },
    [patch, projectSession],
  );

  const keep = useCallback(
    async (seq: number, file: File, exporting?: ProjectDocumentSession) => {
      const session = projectSession(seq);
      const signal = connection.current?.signal;
      if (!session || !signal || signal.aborted)
        throw new Error(unsafeOpenPencilSave);
      assertTarget(session, file);
      if (session.saving && !exporting) throw new Error("设计稿正在保存。");
      const snapshot = exporting ?? session;
      patch(seq, { saving: true, saveError: undefined });
      let document: OpenPencilDocument;
      try {
        document = await saveOpenPencilDocument(
          session.binding.accessToken,
          session.binding.documentId,
          {
            baseRevision: session.document.revision,
            commitId: crypto.randomUUID(),
          },
          file,
          AbortSignal.any([signal, AbortSignal.timeout(60000)]),
        );
      } catch (error) {
        patch(seq, {
          saving: false,
          dirty: true,
          acknowledgedDirtySeq: undefined,
          saveError: messageFrom(error, "保存超时，请重试。"),
          conflictRevision:
            error instanceof OpenPencilConflictError
              ? error.currentRevision
              : undefined,
        });
        throw error;
      }
      const active = projectSession(seq);
      if (active) {
        patch(
          seq,
          applySavedDocument(
            active,
            snapshot,
            document,
            exporting !== undefined,
          ),
        );
        publishDocument(active.binding, document);
      }
      return {};
    },
    [assertTarget, patch, projectSession, publishDocument],
  );

  const edited = useCallback(
    (seq: number, dirty: boolean) => {
      const session = projectSession(seq);
      if (!session) return;
      patch(seq, applyEditorDirtyState(session, dirty));
    },
    [patch, projectSession],
  );

  const allowLeave = useCallback(
    async (description: string) => {
      const session = projectSession();
      if (session?.saving) {
        reportError?.("设计稿正在保存，请稍候。");
        return false;
      }
      if (!session?.dirty) return true;
      const decision = await confirmWithAlternate({
        title: "设计稿有未保存的修改",
        description,
        confirmLabel: "放弃修改",
        alternateLabel: "保存后继续",
        neutral: true,
      });
      if (decision === "alternate") {
        const active = projectSession(session.seq);
        if (
          !active ||
          active.saving ||
          !handle.current ||
          active.circuitOpenReason
        )
          return false;
        patch(active.seq, { saving: true });
        try {
          const file = await handle.current.export();
          await keep(active.seq, file, active);
          return !projectSession(active.seq)?.dirty;
        } catch (error) {
          patch(active.seq, {
            saving: false,
            dirty: true,
            saveError: messageFrom(error, "保存失败，请重试。"),
          });
          reportError?.(messageFrom(error, "保存失败，请重试。"));
          if (current.current.status === "hidden-alive")
            update({ ...current.current, status: "open" });
          return false;
        }
      }
      const active = projectSession(session.seq);
      return decision === true && !!active && !active.saving;
    },
    [confirmWithAlternate, keep, patch, projectSession, reportError, update],
  );

  const leave = useCallback(
    (preserve: boolean) => {
      if (!preserve || current.current.status !== "open") {
        request.current?.abort();
        disconnect();
        if (frame.current) frame.current.src = "about:blank";
        update({ status: "idle" });
      } else {
        update({ ...current.current, status: "hidden-alive" });
      }
      const restore = returnToCanvas.current;
      returnToCanvas.current = undefined;
      restore?.();
    },
    [disconnect, update],
  );

  const confirmStandaloneClose = useCallback(
    () =>
      confirm({
        title: "关闭 OpenPencil 并释放内存？",
        description: "当前独立模式会话将被关闭，请确认未导出的草图已保存。",
        confirmLabel: "关闭编辑器",
        neutral: true,
      }),
    [confirm],
  );

  const openOpenPencil = useCallback(
    async (input: Entry) => {
      if (transitioning.current || current.current.status === "loading") return;
      transitioning.current = true;
      const controller = new AbortController();
      request.current = controller;
      let startedLoading = false;
      try {
        if (beforeEditorEnter.current && !(await beforeEditorEnter.current()))
          return;
        const previous = current.current;
        const entry = canvasEntry.current?.(input) ?? input;
        const sameSession =
          previous.session?.kind === "standalone"
            ? input.source === "sidebar"
            : previous.session?.kind === "project-document" &&
              input.documentId !== undefined &&
              input.documentId === previous.session.binding.documentId;
        if (
          sameSession &&
          (previous.status === "hidden-alive" || previous.status === "open")
        ) {
          if (previous.status === "hidden-alive") {
            await entry.beforeEnter?.();
            returnToCanvas.current = entry.onAfterReturn;
            update({ ...current.current, status: "open" });
          }
          return;
        }
        if (projectSession()?.saving) {
          reportError?.("设计稿正在保存，请稍候。");
          return;
        }
        if (
          input.source === "node" &&
          previous.session?.kind === "standalone" &&
          (previous.status === "open" || previous.status === "hidden-alive") &&
          !(await confirmStandaloneClose())
        )
          return;
        await entry.beforeEnter?.();
        if (!(await allowLeave("保存设计稿后继续，或放弃修改并切换编辑会话。")))
          return;
        controller.signal.throwIfAborted();
        disconnect();
        returnToCanvas.current = entry.onAfterReturn;
        retryEntry.current = input;
        startedLoading = true;
        update({ status: "loading" });
        const signal = AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(15000),
        ]);
        const status = await fetchOpenPencilStatus(signal);
        controller.signal.throwIfAborted();
        if (!status.available || !status.url || !status.origin) {
          throw new Error(
            status.reason === "disabled"
              ? "OpenPencil 已停用，请前往设置 → 设计应用重新启用。"
              : status.reason === "missing_bundle"
                ? "OpenPencil 资源缺失，请前往设置 → 设计应用安装运行包。"
                : status.reason === "invalid_manifest"
                  ? "OpenPencil 资源损坏。请校验或重新安装编辑器资源包。"
                  : "OpenPencil 服务不可用。请检查本地服务后重试。",
          );
        }
        const seq = ++sequence.current;
        let session: OpenPencilSession = { kind: "standalone", seq };
        if (input.source === "node") {
          if (supportsOpenPencilDocuments(status)) {
            if (!entry.resolveDocument)
              throw new Error("当前画布无法访问项目设计稿。");
            const binding = await entry.resolveDocument();
            const document = await fetchOpenPencilDocument(
              binding.accessToken,
              binding.documentId,
              signal,
            );
            if (document.projectId !== binding.projectId)
              throw new Error(unsafeOpenPencilSave);
            session = {
              kind: "project-document",
              seq,
              binding,
              document,
              expectedFileName: `${document.id}.fig`,
              dirty: false,
              dirtySeq: 0,
              saving: false,
              cleanSignal: 0,
            };
            publishDocument(binding, document);
          } else {
            reportError?.("此 OpenPencil 版本仅支持独立模式。");
          }
        }
        controller.signal.throwIfAborted();
        const url = new URL(status.url);
        url.searchParams.set("embedder", window.location.origin);
        url.searchParams.set("zoraTheme", "1");
        setBundleError(undefined);
        update({
          status: "loading",
          url: url.href,
          origin: status.origin,
          session,
        });
      } catch (error) {
        if (controller.signal.aborted) return;
        const message = messageFrom(error, "OpenPencil 加载超时，请重试。");
        if (!startedLoading) {
          reportError?.(message);
          return;
        }
        setBundleError(message);
        update({ status: "error", error: message });
      } finally {
        if (request.current === controller) request.current = null;
        transitioning.current = false;
      }
    },
    [
      allowLeave,
      confirmStandaloneClose,
      disconnect,
      projectSession,
      publishDocument,
      reportError,
      update,
    ],
  );

  const openStandalone = useCallback(
    (onAfterReturn?: () => void) =>
      openOpenPencil(
        onAfterReturn
          ? { source: "sidebar", onAfterReturn }
          : { source: "sidebar" },
      ),
    [openOpenPencil],
  );
  const openDocument = useCallback(
    (nodeId: string, documentId?: string) =>
      openOpenPencil({ source: "node", nodeId, documentId }),
    [openOpenPencil],
  );

  const hideOpenPencil = useCallback(() => leave(true), [leave]);
  const closeOpenPencil = useCallback(async () => {
    if (transitioning.current) return false;
    const { status } = current.current;
    if (status === "idle" || status === "error") {
      leave(false);
      return true;
    }
    transitioning.current = true;
    try {
      const accepted = projectSession()
        ? await allowLeave("保存设计稿后关闭，或放弃修改并关闭编辑器。")
        : await confirmStandaloneClose();
      if (accepted) leave(false);
      return accepted;
    } finally {
      transitioning.current = false;
    }
  }, [allowLeave, confirmStandaloneClose, leave, projectSession]);

  const releaseForEditorSwitch = useCallback(async () => {
    if (transitioning.current) return false;
    const { status } = current.current;
    if (status === "idle" || status === "error") {
      leave(false);
      return true;
    }
    transitioning.current = true;
    try {
      const accepted = projectSession()?.dirty
        ? await allowLeave("保存或放弃修改后切换到 PhotoCraft。")
        : !projectSession()?.saving &&
          (await confirm({
            title: "关闭 OpenPencil 并打开 PhotoCraft？",
            description: "切换时会关闭当前 OpenPencil 会话并释放内存。",
            confirmLabel: "切换编辑器",
            neutral: true,
          }));
      if (accepted) leave(false);
      return accepted;
    } finally {
      transitioning.current = false;
    }
  }, [allowLeave, confirm, leave, projectSession]);

  const guardBeforeLeave = useCallback(async () => {
    if (!projectSession() && current.current.status !== "loading") return;
    if (transitioning.current)
      throw new Error("正在切换 OpenPencil 会话，请稍候。");
    transitioning.current = true;
    try {
      if (!(await allowLeave("保存设计稿后离开项目，或放弃修改并离开。")))
        throw new Error("已取消离开项目。");
      leave(false);
    } finally {
      transitioning.current = false;
    }
  }, [allowLeave, leave, projectSession]);

  useEffect(() => {
    const unload = (event: BeforeUnloadEvent) => {
      const session = projectSession();
      if (session?.dirty || session?.saving) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", unload);
    return () => window.removeEventListener("beforeunload", unload);
  }, [projectSession]);

  const retry = useCallback(() => {
    void openOpenPencil(retryEntry.current ?? { source: "sidebar" });
  }, [openOpenPencil]);
  const frameReady = useCallback(() => {
    if (
      current.current.status === "loading" &&
      current.current.session?.kind === "standalone"
    )
      update({ ...current.current, status: "open" });
  }, [update]);
  const frameFailed = useCallback(
    (error = "OpenPencil 加载超时。请检查编辑器资源或重试。") => {
      if (current.current.status !== "loading") return;
      disconnect();
      setBundleError(error);
      update({ status: "error", error });
    },
    [disconnect, update],
  );

  const mountDocumentFrame = useCallback(
    (frame: HTMLIFrameElement, seq: number) => {
      const controller = new AbortController();
      connection.current = controller;
      const signal = AbortSignal.any([
        controller.signal,
        AbortSignal.timeout(15000),
      ]);
      void (async () => {
        try {
          const session = projectSession(seq);
          if (!session) throw new Error(unsafeOpenPencilSave);
          const { binding } = session;
          const source = await fetchOpenPencilSource(
            binding.accessToken,
            binding.documentId,
            signal,
          );
          if (source.revision !== session.document.revision)
            throw new Error("设计稿版本已更新，请重试打开。");
          const file = new File([source.bytes], session.expectedFileName);
          const editor = await connectOpenPencilDocument(frame, file, {
            signal: controller.signal,
            save: ({ file: next }) => keep(seq, next),
            edited: (dirty) => edited(seq, dirty),
            opened: (name) => {
              if (name !== session.expectedFileName.slice(0, -4))
                patch(seq, { circuitOpenReason: unsafeOpenPencilSave });
            },
          });
          if (controller.signal.aborted || !projectSession(seq)) {
            editor.close();
            return;
          }
          handle.current = editor;
          update({ ...current.current, status: "open" });
        } catch (error) {
          if (!controller.signal.aborted)
            frameFailed(messageFrom(error, "OpenPencil 连接超时，请重试。"));
        }
      })();
      return () => {
        controller.abort();
        if (connection.current === controller) disconnect();
      };
    },
    [disconnect, edited, frameFailed, keep, patch, projectSession, update],
  );

  const copyDocument = useCallback(async () => {
    const session = projectSession();
    const signal = connection.current?.signal;
    if (
      !session ||
      !signal ||
      !handle.current ||
      session.saving ||
      transitioning.current
    )
      return;
    patch(session.seq, { saving: true });
    try {
      const file = await handle.current.export();
      assertTarget(session, file);
      const copy = await copyOpenPencilDocument(
        session.binding.accessToken,
        session.binding.documentId,
        file,
        AbortSignal.any([signal, AbortSignal.timeout(60000)]),
      );
      session.binding.onCopy(copy);
      patch(session.seq, {
        saving: false,
        dirty: true,
        saveError: "副本已添加到画布。原稿仍保留在此会话中。",
      });
    } catch (error) {
      patch(session.seq, {
        saving: false,
        dirty: true,
        saveError: messageFrom(error, "另存副本失败。"),
      });
    }
  }, [assertTarget, patch, projectSession]);

  return {
    ...stage,
    bundleError,
    chatRightInset,
    chatResizing,
    setChatRightInset,
    setChatResizing,
    reopenChat,
    setReopenChat,
    canvasEntry,
    frame,
    beforeEditorEnter,
    releaseForEditorSwitch,
    openOpenPencil,
    openStandalone,
    openDocument,
    hideOpenPencil,
    closeOpenPencil,
    hasLiveInstance:
      stage.status === "open" ||
      stage.status === "hidden-alive" ||
      stage.status === "loading",
    releaseInstance: closeOpenPencil,
    guardBeforeLeave,
    frameReady,
    frameFailed,
    mountDocumentFrame,
    copyDocument,
    retry,
    dialog,
  };
}

const OpenPencilContext = createContext<ReturnType<
  typeof useOpenPencilController
> | null>(null);

export function OpenPencilProvider({ children }: { children: ReactNode }) {
  const controller = useOpenPencilController();
  return (
    <OpenPencilContext.Provider value={controller}>
      {children}
      {controller.dialog}
    </OpenPencilContext.Provider>
  );
}

export const useOpenPencil = () => useContext(OpenPencilContext);
