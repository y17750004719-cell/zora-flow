"use client";

import { useToast } from "@/components/toast";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import { useOpenPencil } from "@/lib/open-pencil/open-pencil-context";
import {
  type PhotoCraftDocument,
  type PhotoCraftStatus,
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
  fetchPhotoCraftSource,
  fetchPhotoCraftStatus,
  savePhotoCraftSnapshot,
} from "./api";
import type { PhotoCraftBridge } from "./bridge";

type Binding = {
  nodeId: string;
  documentId: string;
  persisted: boolean;
  projectId: string;
  accessToken: string;
  title: string;
  onSaved: (document: PhotoCraftDocument, aspectRatio: string) => Promise<void>;
};

type Entry = {
  nodeId?: string;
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
  commit?: { revision: number; id: string };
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
  const openPencil = useOpenPencil();
  const releaseOpenPencil = openPencil?.releaseForEditorSwitch;
  const beforeEditorEnter = openPencil?.beforeEditorEnter;
  const toast = useToast(true)?.error;
  const { confirm, confirmWithAlternate, dialog } = useConfirmDialog();
  const [session, setSession] = useState<Session | null>(null);
  const active = useRef<Session | null>(null);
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
    target.bridge?.close();
    setSession(null);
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
      if (target.dirty !== dirty) update(target, { dirty });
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
        target.saving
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
        const { binding } = target;
        if (binding) {
          const commit =
            target.commit?.revision === status.revision
              ? target.commit
              : { revision: status.revision, id: crypto.randomUUID() };
          target.commit = commit;
          const document = await savePhotoCraftSnapshot(
            binding.accessToken,
            binding.documentId,
            {
              projectId: binding.projectId,
              title: binding.title,
              baseRevision: target.document?.revision ?? 0,
              commitId: commit.id,
            },
            snapshot.project,
            snapshot.image,
            AbortSignal.any([
              target.controller.signal,
              AbortSignal.timeout(60_000),
            ]),
          );
          target.controller.signal.throwIfAborted();
          update(target, { document });
          await binding.onSaved(document, `${status.width}:${status.height}`);
        } else {
          downloadPhotoCraft(
            snapshot.project,
            `${status.name.replace(/\.[^.]+$/, "") || "PhotoCraft"}.pcraft`,
            "application/x-photocraft-project",
          );
        }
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
    [observe, toast, update],
  );

  const allowLeave = useCallback(
    async (target: Session, switching = false) => {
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
      if (!switching || !target.url) return true;
      return confirm({
        title: "关闭当前 PhotoCraft 会话？",
        description: "切换时会释放当前编辑器的内存。",
        confirmLabel: "切换编辑器",
        neutral: true,
      });
    },
    [confirm, confirmWithAlternate, observe, save, toast, update],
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
      };
      const focus = document.activeElement;
      try {
        if (previous && !(await allowLeave(previous, true))) return;
        const prepared = await prepareCanvas.current?.(entry.nodeId);
        if (entry.nodeId && !prepared?.binding)
          throw new Error("画布中的 PhotoCraft 节点已移除。");
        candidate.binding = prepared?.binding;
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
    [allowLeave, release, releaseOpenPencil, toast, update],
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
            binding.projectId,
            target.controller.signal,
          );
          const { meta } = await bridge.request(
            "open",
            { name: `${binding.title}.pcraft` },
            result.bytes,
          );
          update(target, { document: result.document });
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

  const refresh = useCallback(
    async (seq: number, bridge: PhotoCraftBridge) => {
      const target = active.current;
      if (
        !target?.ready ||
        target.seq !== seq ||
        target.bridge !== bridge ||
        target.saving ||
        changing.current
      )
        return;
      const commit = target.commit;
      try {
        const reply = await bridge.request("status");
        if (
          active.current === target &&
          !target.saving &&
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
      if (active.current?.dirty || active.current?.saving)
        event.preventDefault();
    };
    window.addEventListener("beforeunload", unload);
    return () => window.removeEventListener("beforeunload", unload);
  }, []);

  const guardBeforeLeave = useCallback(async () => {
    if (active.current?.entry.nodeId && !(await close()))
      throw new Error("已取消离开项目。");
  }, [close]);
  return {
    session,
    dialog,
    open,
    close,
    save,
    attach,
    refresh,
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
