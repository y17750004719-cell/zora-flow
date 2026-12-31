"use client";

import { useToast } from "@/components/toast";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  type ReactNode,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { fetchOpenPencilStatus } from "./api";

type Entry = {
  source: "sidebar" | "node";
  nodeId?: string;
  beforeEnter?: () => void | Promise<void>;
  onAfterReturn?: () => void;
};
type Stage = {
  status: "idle" | "loading" | "open" | "hidden-alive" | "error";
  url?: string;
  origin?: string;
  error?: string;
};

function useOpenPencilController() {
  const [stage, setStage] = useState<Stage>({ status: "idle" });
  const [chatRightInset, setChatRightInset] = useState(0);
  const [chatResizing, setChatResizing] = useState(false);
  const [reopenChat, setReopenChat] = useState<(() => void) | null>(null);
  const [bundleError, setBundleError] = useState<string>();
  const current = useRef(stage);
  const request = useRef<AbortController | null>(null);
  const returnToCanvas = useRef<(() => void) | undefined>(undefined);
  const canvasEntry = useRef<((entry: Entry) => Entry) | null>(null);
  const retryEntry = useRef<Entry | null>(null);
  const { confirm, dialog } = useConfirmDialog();
  const reportError = useToast(true)?.error;
  const update = useCallback((next: Stage) => {
    current.current = next;
    setStage(next);
  }, []);
  useEffect(() => () => request.current?.abort(), []);

  const openOpenPencil = useCallback(
    async (input: Entry) => {
      const previous = current.current;
      if (
        previous.status === "open" ||
        previous.status === "loading" ||
        request.current
      )
        return;
      const controller = new AbortController();
      request.current = controller;
      try {
        const entry = canvasEntry.current?.(input) ?? input;
        await entry.beforeEnter?.();
        if (controller.signal.aborted) return;
        if (previous.status !== "error")
          returnToCanvas.current = entry.onAfterReturn;
        retryEntry.current = input;
        if (previous.status === "hidden-alive") {
          update({ ...previous, status: "open" });
          return;
        }
        update({ status: "loading" });
        const status = await fetchOpenPencilStatus(
          AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
        );
        if (controller.signal.aborted) return;
        if (!status.available || !status.url || !status.origin) {
          throw new Error(
            status.reason === "missing_bundle"
              ? "OpenPencil 资源缺失。请安装编辑器资源包后重试。"
              : status.reason === "invalid_manifest"
                ? "OpenPencil 资源损坏。请校验或重新安装编辑器资源包。"
                : "OpenPencil 服务不可用。请检查本地服务后重试。",
          );
        }
        const url = new URL(status.url);
        url.searchParams.set("embedder", window.location.origin);
        url.searchParams.set("zoraTheme", "1");
        setBundleError(undefined);
        update({ status: "loading", url: url.href, origin: status.origin });
      } catch (error) {
        if (controller.signal.aborted) return;
        const message =
          error instanceof Error && error.name !== "TimeoutError"
            ? error.message
            : "OpenPencil 加载超时，请重试。";
        if (current.current.status !== "loading") {
          reportError?.(message);
          return;
        }
        setBundleError(message);
        update({ status: "error", error: message });
      } finally {
        if (request.current === controller) request.current = null;
      }
    },
    [reportError, update],
  );

  const leave = useCallback(
    (preserve: boolean) => {
      request.current?.abort();
      request.current = null;
      const previous = current.current;
      update(
        preserve && previous.status === "open"
          ? { ...previous, status: "hidden-alive" }
          : { status: "idle" },
      );
      const restore = returnToCanvas.current;
      returnToCanvas.current = undefined;
      restore?.();
    },
    [update],
  );
  const hideOpenPencil = useCallback(() => leave(true), [leave]);
  const closeOpenPencil = useCallback(async () => {
    if (
      await confirm({
        title: "关闭 OpenPencil 并释放内存？",
        description: "关闭后将释放编辑器。请先保存需要保留的作品。",
        confirmLabel: "关闭编辑器",
        neutral: true,
      })
    )
      leave(false);
  }, [confirm, leave]);
  const retry = useCallback(() => {
    void openOpenPencil(retryEntry.current ?? { source: "sidebar" });
  }, [openOpenPencil]);
  const frameReady = useCallback(() => {
    if (current.current.status === "loading" && current.current.url) {
      update({ ...current.current, status: "open" });
    }
  }, [update]);
  const frameFailed = useCallback(() => {
    if (current.current.status !== "loading") return;
    const error = "OpenPencil 加载超时。请检查编辑器资源或重试。";
    setBundleError(error);
    update({ status: "error", error });
  }, [update]);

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
    openOpenPencil,
    hideOpenPencil,
    closeOpenPencil,
    frameReady,
    frameFailed,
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
