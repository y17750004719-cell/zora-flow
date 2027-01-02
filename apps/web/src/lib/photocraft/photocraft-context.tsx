"use client";

import { useToast } from "@/components/toast";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import { useAuth } from "@/lib/auth-context";
import { fetchStandaloneOpenPencilWorkspace } from "@/lib/open-pencil/api";
import { useOpenPencil } from "@/lib/open-pencil/open-pencil-context";
import { notifyProjectTreeChanged } from "@/lib/project-tree-sync";
import { fetchJob } from "@/lib/server-api/canvas-jobs";
import {
  type PhotoCraftDocument,
  type PhotoCraftFillOptions,
  type PhotoCraftSelection,
  type PhotoCraftStatus,
  photoCraftFillSnapshotMetaSchema,
  photoCraftFillTokenSchema,
  photoCraftStatus,
} from "@zora/shared";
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
  cancelPhotoCraftFill,
  fetchPhotoCraftFillResult,
  fetchPhotoCraftSource,
  fetchPhotoCraftStatus,
  savePhotoCraftSnapshot,
  submitPhotoCraftFill,
} from "./api";
import type { PhotoCraftBridge } from "./bridge";
import {
  type PhotoCraftFillPreview,
  createFillBlurPreview,
} from "./fill-geometry";
import { readLocalFont, rememberLocalFont } from "./local-fonts";

type FillStage =
  | "snapshotting"
  | "submitting"
  | "running"
  | "applying"
  | "canceling";
export type FillProgress = {
  stage: FillStage;
  preview?: PhotoCraftFillPreview | null;
};
type FillRun = { controller: AbortController; done: Promise<boolean> };

type Binding = {
  nodeId?: string;
  documentId: string;
  persisted: boolean;
  projectId: string;
  accessToken: string;
  title: string;
  onSaved: (document: PhotoCraftDocument, aspectRatio: string) => Promise<void>;
};

type Entry = {
  nodeId?: string;
  tree?: { documentId: string; projectId: string; title: string };
  file?: File;
  newDocument?: boolean;
  onReturn?: (() => void) | undefined;
};

type PrepareCanvas = (nodeId?: string) => Promise<{
  binding?: Binding;
  onReturn?: () => void;
}>;

type Session = {
  seq: number;
  entry: Entry;
  controller: AbortController;
  url?: string | undefined;
  origin?: string;
  binding?: Binding | undefined;
  document?: PhotoCraftDocument;
  bridge?: PhotoCraftBridge;
  engineId?: string;
  requiresSave: boolean;
  ready: boolean;
  dirty: boolean;
  saving: boolean;
  error?: string | undefined;
  circuitOpen?: boolean;
  selection?: PhotoCraftSelection | null;
  canUndo?: boolean;
  canRedo?: boolean;
  filling?: FillProgress | undefined;
  fillRun?: FillRun | undefined;
  fillMessage?: string | undefined;
  loadedFontIds: Set<string>;
  loadingFontIds: Set<string>;
  fontMessage?: string | undefined;
  commit?: { revision: number; id: string };
  pendingStandaloneId?: string;
};

function message(error: unknown) {
  return error instanceof Error ? error.message : "PhotoCraft 操作失败。";
}

export function downloadPhotoCraft(
  bytes: ArrayBuffer,
  name: string,
  mime: string,
) {
  const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

function usePhotoCraftController() {
  const { session: authSession } = useAuth();
  const accessToken = authSession.access_token;
  const openPencil = useOpenPencil();
  const releaseOpenPencil = openPencil?.releaseForEditorSwitch;
  const beforeEditorEnter = openPencil?.beforeEditorEnter;
  const toast = useToast(true)?.error;
  const { confirm, confirmWithAlternate, dialog } = useConfirmDialog();
  const [session, setSession] = useState<Session | null>(null);
  const active = useRef<Session | null>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const sequence = useRef(0);
  const changing = useRef(false);
  const prepareCanvas = useRef<PrepareCanvas | null>(null);
  const lastFocus = useRef<HTMLElement | null>(null);

  const update = useCallback((target: Session, patch: Partial<Session>) => {
    if (active.current !== target) return;
    Object.assign(target, patch);
    setSession({ ...target });
  }, []);

  const release = useCallback((restoreFocus = true) => {
    const target = active.current;
    if (!target) return;
    active.current = null;
    target.controller.abort();
    target.fillRun?.controller.abort();
    target.bridge?.close();
    if (frame.current) frame.current.src = "about:blank";
    setSession(null);
    if (target.entry.tree) notifyProjectTreeChanged();
    if (restoreFocus) {
      target.entry.onReturn?.();
      requestAnimationFrame(() =>
        lastFocus.current?.focus({ preventScroll: true }),
      );
    }
  }, []);

  const observe = useCallback(
    (target: Session, meta: unknown): PhotoCraftStatus => {
      const next = photoCraftStatus.parse(meta);
      if (
        target.engineId &&
        (!next.hasDocument || next.documentId !== target.engineId)
      ) {
        update(target, {
          circuitOpen: true,
          dirty: true,
          error:
            "编辑器中的文档已变更。请导出当前内容，再关闭并重新打开画布设计稿。",
        });
        return next;
      }
      if (next.hasDocument && !target.engineId) {
        target.engineId = next.documentId;
        target.requiresSave = !target.document;
      }
      const dirty =
        !!target.circuitOpen ||
        (next.hasDocument && (next.dirty || target.requiresSave));
      const selection = next.hasDocument ? next.selection : null;
      const canUndo = next.hasDocument && next.canUndo;
      const canRedo = next.hasDocument && next.canRedo;
      if (
        target.dirty !== dirty ||
        canUndo !== target.canUndo ||
        canRedo !== target.canRedo ||
        JSON.stringify(selection) !== JSON.stringify(target.selection)
      )
        update(target, { dirty, selection, canUndo, canRedo });

      return next;
    },
    [update],
  );

  const save = useCallback(
    async (target = active.current) => {
      const bridge = target?.bridge;
      if (
        !target ||
        !bridge ||
        !target.ready ||
        active.current !== target ||
        target.saving ||
        target.filling
      )
        return false;
      if (target.circuitOpen) return false;
      update(target, { saving: true, error: undefined });
      try {
        const snapshot = await bridge.request("snapshot");
        const status = observe(target, snapshot.meta);
        if (
          !status.hasDocument ||
          !snapshot.project ||
          !snapshot.image ||
          target.circuitOpen
        )
          throw new Error("无法获取同版 PhotoCraft 源稿与封面。");
        const binding = target.binding;
        const signal = AbortSignal.any([
          target.controller.signal,
          AbortSignal.timeout(60_000),
        ]);
        const token = binding?.accessToken ?? accessToken;
        const projectId =
          binding?.projectId ??
          (await fetchStandaloneOpenPencilWorkspace(token, signal)).projectId;
        if (!binding) target.pendingStandaloneId ??= crypto.randomUUID();
        const documentId = binding?.documentId ?? target.pendingStandaloneId;
        if (!documentId) throw new Error("PhotoCraft 未分配设计稿编号。");
        const title =
          binding?.title ??
          (status.name
            .replace(/\.(pcraft|psd|png|jpe?g|webp)$/i, "")
            .trim()
            .slice(0, 200) ||
            "PhotoCraft");
        const commit =
          target.commit?.revision === status.revision
            ? target.commit
            : { revision: status.revision, id: crypto.randomUUID() };
        target.commit = commit;
        const document = await savePhotoCraftSnapshot(
          token,
          documentId,
          {
            projectId,
            title,
            baseRevision: target.document?.revision ?? 0,
            commitId: commit.id,
          },
          snapshot.project,
          snapshot.image,
          signal,
        );
        target.controller.signal.throwIfAborted();
        const savedTarget = {
          documentId: document.id,
          projectId: document.projectId,
          title: document.title,
        };
        update(target, {
          document,
          binding: {
            accessToken: token,
            onSaved: async () => notifyProjectTreeChanged(),
            ...binding,
            ...savedTarget,
            persisted: true,
          },
          ...(!binding && { entry: { ...target.entry, tree: savedTarget } }),
        });
        if (!binding?.persisted) notifyProjectTreeChanged();
        await binding?.onSaved(document, `${status.width}:${status.height}`);
        const { meta } = await bridge.request("saved", {
          documentId: status.documentId,
          revision: status.revision,
        });
        const acknowledged = photoCraftStatus.parse(meta);
        if (
          acknowledged.hasDocument &&
          acknowledged.documentId === status.documentId &&
          acknowledged.revision === status.revision &&
          !acknowledged.dirty
        )
          target.requiresSave = false;
        observe(target, meta);
        return !target.dirty;
      } catch (error) {
        target.requiresSave = true;
        update(target, { dirty: true, error: message(error) });
        if (!target.controller.signal.aborted) toast?.(message(error));
        return false;
      } finally {
        update(target, { saving: false });
      }
    },
    [accessToken, observe, toast, update],
  );

  const fillSelection = useCallback(
    (
      iframe: HTMLIFrameElement,
      options: PhotoCraftFillOptions,
      references: File[],
    ) => {
      const target = active.current;
      const bridge = target?.bridge;
      if (
        !target?.ready ||
        !bridge ||
        !target.engineId ||
        !target.selection ||
        target.selection.editing ||
        target.saving ||
        target.circuitOpen ||
        target.fillRun ||
        changing.current
      )
        return Promise.resolve(false);

      const sessionSeq = target.seq;
      const documentId = target.engineId;
      const controller = new AbortController();
      const signal = AbortSignal.any([
        controller.signal,
        target.controller.signal,
      ]);
      const requestId = crypto.randomUUID();
      const token = target.binding?.accessToken ?? accessToken;

      async function run() {
        let fillToken: number | undefined;
        let jobId: string | undefined;
        let applied = false;
        let feedback: string | undefined;

        function checkSession() {
          signal.throwIfAborted();
          if (
            active.current !== target ||
            target?.seq !== sessionSeq ||
            target.bridge !== bridge ||
            target.engineId !== documentId ||
            target.circuitOpen
          )
            throw new Error("PhotoCraft 文档会话已变更，已停止填充。");
        }

        if (!target || !bridge) return false;
        try {
          const pending = bridge.request("fillSnapshot", {
            snapshotRequestId: requestId,
          });
          iframe.inert = true;
          iframe.blur();
          const reply = await pending;
          const parsedToken = photoCraftFillTokenSchema.safeParse(
            (reply.meta as { fillToken?: unknown } | null)?.fillToken,
          );
          if (parsedToken.success) fillToken = parsedToken.data;
          checkSession();
          const snapshot = photoCraftFillSnapshotMetaSchema.parse(reply.meta);
          if (snapshot.documentId !== documentId || !reply.image || !reply.mask)
            throw new Error("PhotoCraft 没有返回当前文档的裁切图和选区蒙版。");

          update(target, { filling: { stage: "submitting" } });
          // Preview decoding is independent of the upload and never delays cancellation.
          void createFillBlurPreview(reply.image, reply.mask, snapshot.crop)
            .then((preview) => {
              if (
                target.fillRun?.controller === controller &&
                target.filling &&
                !signal.aborted
              )
                update(target, { filling: { ...target.filling, preview } });
            })
            .catch((error: unknown) => {
              console.warn("PhotoCraft 无法绘制填充预览", error);
            });
          const submitted = await submitPhotoCraftFill(
            token,
            {
              ...options,
              snapshot,
              requestId,
              ...(target.binding
                ? { projectId: target.binding.projectId }
                : {}),
            },
            { image: reply.image, mask: reply.mask, references },
            // Keep the receipt available when cancellation races with submission.
            AbortSignal.timeout(60_000),
          );
          jobId = submitted.jobId;
          checkSession();
          update(target, { filling: { ...target.filling, stage: "running" } });

          // Queue time is independent of the provider's generation deadline.
          // The job's terminal status authoritatively ends the wait.
          for (;;) {
            const pollTimeout = AbortSignal.timeout(60_000);
            const status = await fetchJob(
              token,
              jobId,
              AbortSignal.any([signal, pollTimeout]),
            ).catch((error: unknown) => {
              signal.throwIfAborted();
              if (!pollTimeout.aborted || error !== pollTimeout.reason)
                throw error;
              return undefined;
            });
            const job = status?.job;
            checkSession();
            if (job?.status === "succeeded") break;
            if (job && job.status !== "queued" && job.status !== "running")
              throw new Error(
                job.error_message ||
                  "PhotoCraft 生成式填充失败。请核对模型连接后重试。",
              );
            await new Promise<void>((resolve) =>
              window.setTimeout(resolve, 350),
            );
            checkSession();
          }

          const result = await fetchPhotoCraftFillResult(
            token,
            jobId,
            AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
          );
          checkSession();
          const current = photoCraftStatus.parse(
            (await bridge.request("status")).meta,
          );
          checkSession();
          if (
            !current.hasDocument ||
            current.documentId !== snapshot.documentId ||
            current.revision !== snapshot.revision ||
            fillToken !== snapshot.fillToken
          )
            throw new Error("PhotoCraft 文档版本已变更，已停止写入填充结果。");
          update(target, { filling: { ...target.filling, stage: "applying" } });
          const resultMeta = await bridge.request(
            "applyFill",
            {
              fillToken,
              name: "生成式填充",
            },
            result,
          );
          applied = true;
          observe(target, resultMeta.meta);
        } catch (error) {
          feedback = controller.signal.aborted
            ? "已取消生成式填充。"
            : error instanceof DOMException && error.name === "TimeoutError"
              ? "PhotoCraft 请求超时，请先核对任务状态。"
              : message(error);
        } finally {
          const cancellation =
            jobId && !applied && signal.aborted
              ? cancelPhotoCraftFill(token, jobId).catch((error: unknown) => {
                  feedback = `PhotoCraft 取消任务失败：${message(error)}`;
                  if (active.current !== target) console.warn(feedback);
                })
              : undefined;
          try {
            if (active.current === target && target.bridge === bridge)
              await bridge.request(
                "fillFinish",
                fillToken !== undefined
                  ? { fillToken }
                  : { snapshotRequestId: requestId },
              );
          } catch (error) {
            feedback = `PhotoCraft 无法确认选区已解锁：${message(error)}`;
            update(target, { circuitOpen: true, error: feedback });
          } finally {
            iframe.inert = false;
          }
          await cancellation;
          update(target, {
            filling: undefined,
            fillRun: undefined,
            fillMessage: feedback,
          });
          if (applied && active.current === target) {
            try {
              iframe.focus({ preventScroll: true });
              await bridge.request("focus");
            } catch (error) {
              toast?.(message(error));
            }
          }
        }
        return applied;
      }

      update(target, {
        filling: { stage: "snapshotting" },
        fillMessage: undefined,
      });
      const done = run();
      target.fillRun = { controller, done };
      return done;
    },
    [accessToken, observe, toast, update],
  );

  const cancelFill = useCallback(
    async (target = active.current) => {
      const run = target?.fillRun;
      if (!target || !run || target.filling?.stage === "applying") return false;
      update(target, { filling: { ...target.filling, stage: "canceling" } });
      run.controller.abort();
      await run.done;
      return true;
    },
    [update],
  );

  const allowLeave = useCallback(
    async (target: Session, switching = false) => {
      const wasFilling = !!target.filling;
      if (target.filling?.stage === "applying") {
        toast?.("PhotoCraft 正在写入填充，请稍候。");
        return false;
      }
      if (wasFilling) {
        const leave = await confirm({
          title: "正在生成填充，确认离开编辑器？",
          description: "离开会取消当前填充。",
          confirmLabel: "取消生成并离开",
          cancelLabel: "继续生成",
          neutral: true,
        });
        if (!leave) return false;
        if (target.fillRun && !(await cancelFill(target))) return false;
      }
      if (target.saving) {
        toast?.("PhotoCraft 正在保存，请稍候。");
        return false;
      }
      if (target.ready && target.bridge && !target.circuitOpen) {
        try {
          observe(target, (await target.bridge.request("status")).meta);
        } catch (error) {
          update(target, {
            dirty: true,
            error: message(error),
            circuitOpen: true,
          });
        }
      }
      if (target.dirty) {
        const decision = await confirmWithAlternate({
          title: "PhotoCraft 有未保存的修改",
          description: switching
            ? "保存或放弃修改后切换编辑会话。"
            : "保存或放弃修改后关闭编辑器。",
          confirmLabel: "放弃修改",
          ...(target.circuitOpen ? {} : { alternateLabel: "保存后继续" }),
          neutral: true,
        });
        if (decision === "alternate") return save(target);
        return decision === true && !target.saving;
      }
      if (wasFilling || !switching || !target.url) return true;
      return confirm({
        title: "关闭当前 PhotoCraft 会话？",
        description: "切换时会释放当前编辑器的内存。",
        confirmLabel: "切换编辑器",
        neutral: true,
      });
    },
    [cancelFill, confirm, confirmWithAlternate, observe, save, toast, update],
  );

  const close = useCallback(
    async (switching = false) => {
      if (changing.current) return false;
      const target = active.current;
      if (!target) return true;
      changing.current = true;
      try {
        if (!(await allowLeave(target, switching))) return false;
        release(!switching);
        return true;
      } finally {
        changing.current = false;
      }
    },
    [allowLeave, release],
  );

  useEffect(() => {
    if (!beforeEditorEnter) return;
    const guard = () => close(true);
    beforeEditorEnter.current = guard;
    return () => {
      if (beforeEditorEnter.current === guard) beforeEditorEnter.current = null;
    };
  }, [beforeEditorEnter, close]);

  const open = useCallback(
    async (entry: Entry = {}) => {
      if (changing.current) return;
      const previous = active.current;
      if (
        previous?.ready &&
        entry.nodeId === previous.entry.nodeId &&
        entry.tree?.documentId === previous.entry.tree?.documentId &&
        entry.tree?.projectId === previous.entry.tree?.projectId &&
        !entry.file &&
        !entry.newDocument
      )
        return;
      changing.current = true;
      const controller = new AbortController();
      const candidate: Session = {
        seq: ++sequence.current,
        entry,
        controller,
        ready: false,
        dirty: false,
        saving: false,
        requiresSave: !!entry.file,
        loadedFontIds: new Set(),
        loadingFontIds: new Set(),
      };
      const focus = document.activeElement;
      try {
        if (previous && !(await allowLeave(previous, true))) return;
        const prepared = entry.tree
          ? undefined
          : await prepareCanvas.current?.(entry.nodeId);
        if (entry.nodeId && !prepared?.binding)
          throw new Error("画布中的 PhotoCraft 节点已移除。");
        candidate.binding = entry.tree
          ? {
              ...entry.tree,
              accessToken,
              persisted: true,
              onSaved: async () => notifyProjectTreeChanged(),
            }
          : prepared?.binding;
        candidate.entry = {
          ...entry,
          onReturn: entry.onReturn ?? prepared?.onReturn,
        };
        const url = await fetchPhotoCraftStatus(
          AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
        );
        if (releaseOpenPencil && !(await releaseOpenPencil())) return;
        release(false);
        lastFocus.current = focus instanceof HTMLElement ? focus : null;
        url.searchParams.set("hostOrigin", location.origin);
        url.searchParams.set("sessionSeq", String(candidate.seq));
        candidate.url = url.href;
        candidate.origin = url.origin;
        active.current = candidate;
        update(candidate, {});
      } catch (error) {
        if (previous) {
          toast?.(message(error));
          return;
        }
        active.current = candidate;
        update(candidate, { error: message(error) });
      } finally {
        changing.current = false;
      }
    },
    [accessToken, allowLeave, release, releaseOpenPencil, toast, update],
  );

  const openTreeDocument = useCallback(
    (target: NonNullable<Entry["tree"]>) => open({ tree: target }),
    [open],
  );

  const attach = useCallback(
    async (seq: number, bridge: PhotoCraftBridge, theme: object) => {
      const target = active.current;
      if (!target || target.seq !== seq) return;
      target.bridge = bridge;
      try {
        await bridge.connect();
        await bridge.request("theme", theme);
        const { binding, entry } = target;
        if (binding?.persisted) {
          const result = await fetchPhotoCraftSource(
            binding.accessToken,
            binding.documentId,
            target.controller.signal,
          );
          const { meta } = await bridge.request(
            "open",
            { name: `${binding.title}.pcraft` },
            result.bytes,
          );
          update(target, {
            document: result.document,
            binding: { ...binding, projectId: result.document.projectId },
          });
          observe(target, meta);
        } else if (entry.file) {
          const { meta } = await bridge.request(
            "open",
            { name: entry.file.name },
            await entry.file.arrayBuffer(),
          );
          observe(target, meta);
        } else if (binding || entry.newDocument) {
          observe(target, (await bridge.request("new")).meta);
        }
        update(target, { ready: true });
        if (binding && entry.file) await save(target);
      } catch (error) {
        if (
          active.current === target &&
          target.bridge === bridge &&
          !target.controller.signal.aborted
        ) {
          bridge.close();
          update(target, {
            error: message(error),
            url: undefined,
            ready: false,
          });
        }
      }
    },
    [observe, save, update],
  );

  const injectLocalFont = useCallback(
    async (id: string, family: string, relatedIds: string[] = [id]) => {
      const target = active.current;
      if (
        !target?.ready ||
        !target.bridge ||
        target.filling ||
        target.circuitOpen ||
        relatedIds.some((fontId) => target.loadedFontIds.has(fontId)) ||
        relatedIds.some((fontId) => target.loadingFontIds.has(fontId))
      )
        return false;
      const bridge = target.bridge;
      const sessionSeq = target.seq;
      const token = target.binding?.accessToken ?? accessToken;
      target.loadingFontIds = new Set([
        ...target.loadingFontIds,
        ...relatedIds,
      ]);
      update(target, { fontMessage: undefined });
      try {
        const bytes = await readLocalFont(token, id);
        if (
          active.current !== target ||
          target.seq !== sessionSeq ||
          target.bridge !== bridge
        )
          return false;
        await bridge.request("font", {}, bytes);
        if (
          active.current !== target ||
          target.seq !== sessionSeq ||
          target.bridge !== bridge
        )
          return false;
        target.loadedFontIds = new Set([
          ...target.loadedFontIds,
          ...relatedIds,
        ]);
        rememberLocalFont(id);
        update(target, {
          fontMessage: `已载入，请在 PhotoCraft 文字工具字体列表选择「${family}」。`,
        });
        return true;
      } catch (error) {
        update(target, { fontMessage: message(error) });
        return false;
      } finally {
        const loadingFontIds = new Set(target.loadingFontIds);
        for (const fontId of relatedIds) loadingFontIds.delete(fontId);
        target.loadingFontIds = loadingFontIds;
        update(target, {});
      }
    },
    [accessToken, update],
  );

  const refresh = useCallback(
    async (seq: number, bridge: PhotoCraftBridge) => {
      const target = active.current;
      if (
        !target?.ready ||
        target.seq !== seq ||
        target.bridge !== bridge ||
        target.saving ||
        target.filling ||
        changing.current
      )
        return;
      const commit = target.commit;
      try {
        const reply = await bridge.request("status");
        if (
          active.current === target &&
          !target.saving &&
          !target.filling &&
          target.commit === commit
        )
          observe(target, reply.meta);
      } catch (error) {
        if (active.current === target)
          update(target, {
            error: message(error),
            circuitOpen: true,
            dirty: true,
          });
      }
    },
    [observe, update],
  );

  useEffect(() => {
    const unload = (event: BeforeUnloadEvent) => {
      if (
        active.current?.dirty ||
        active.current?.saving ||
        active.current?.filling
      )
        event.preventDefault();
    };
    const cancelOnLeave = () => active.current?.fillRun?.controller.abort();
    window.addEventListener("beforeunload", unload);
    window.addEventListener("pagehide", cancelOnLeave);
    return () => {
      window.removeEventListener("beforeunload", unload);
      window.removeEventListener("pagehide", cancelOnLeave);
      cancelOnLeave();
    };
  }, []);

  const guardBeforeLeave = useCallback(async () => {
    if (
      (active.current?.entry.nodeId || active.current?.filling) &&
      !(await close())
    )
      throw new Error("已取消离开项目。");
  }, [close]);
  return {
    session,
    dialog,
    open,
    openTreeDocument,
    close,
    frame,
    hasLiveInstance: !!session?.url,
    releaseInstance: close,
    save,
    attach,
    fillSelection,
    cancelFill,
    refresh,
    injectLocalFont,
    prepareCanvas,
    guardBeforeLeave,
  };
}

const PhotoCraftContext = createContext<ReturnType<
  typeof usePhotoCraftController
> | null>(null);

export function PhotoCraftProvider({ children }: { children: ReactNode }) {
  const controller = usePhotoCraftController();
  return (
    <PhotoCraftContext.Provider value={controller}>
      {children}
      {controller.dialog}
    </PhotoCraftContext.Provider>
  );
}

export const usePhotoCraft = () => useContext(PhotoCraftContext);
