"use client";

import { useAuth } from "@/lib/auth-context";
import {
  broadcastProjectTreeChanged,
  notifyProjectTreeChanged,
  subscribeProjectTreeChanges,
} from "@/lib/project-tree-sync";
import { fetchProjectTree } from "@/lib/server-api";
import type { ProjectTreeResponse } from "@zora/shared";
import {
  type ReactNode,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

export const sidebarNeutral =
  "[--accent:var(--muted)] [--accent-foreground:var(--foreground)] [--primary:var(--foreground)] [--ring:var(--foreground)]";
export const sidebarControl =
  "shrink-0 rounded-md text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground focus-visible:outline focus-visible:outline-foreground/40 disabled:opacity-40";

const storageKey = "zora.sidebar.expanded";
type Tree = ProjectTreeResponse;
type Navigate = (
  href: string,
  beforeNavigate?: () => Promise<void>,
) => Promise<void>;
type SidebarState = ReturnType<typeof useSidebarState>;
const SidebarContext = createContext<SidebarState | null>(null);

function useSidebarState(navigate: Navigate) {
  const token = useAuth().session?.access_token;
  const [layout, setLayout] = useState({ expanded: true, ready: false });
  const [tree, setTree] = useState<Tree | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  const writing = useRef(false);
  const refreshPending = useRef(false);

  useEffect(() => {
    let expanded = true;
    try {
      expanded = localStorage.getItem(storageKey) !== "0";
    } catch (error) {
      console.warn("无法读取侧栏偏好。", error);
    }
    setLayout({ expanded, ready: false });
    // Apply the stored width before enabling transitions.
    const frame = requestAnimationFrame(() =>
      setLayout((current) => ({ ...current, ready: true })),
    );
    return () => cancelAnimationFrame(frame);
  }, []);

  const toggle = useCallback(() => {
    const expanded = !layout.expanded;
    setLayout((current) => ({ ...current, expanded }));
    try {
      localStorage.setItem(storageKey, expanded ? "1" : "0");
    } catch (error) {
      console.warn("无法保存侧栏偏好。", error);
    }
  }, [layout.expanded]);

  const refresh = useCallback(async () => {
    if (!token) return;
    if (writing.current) {
      refreshPending.current = true;
      return;
    }
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    try {
      const snapshot = await fetchProjectTree(token, controller.signal);
      if (controller.signal.aborted) return;
      setTree(snapshot);
      setLoadError(null);
    } catch (error) {
      if (controller.signal.aborted) return;
      setLoadError(error instanceof Error ? error.message : "无法加载项目树。");
    }
  }, [token]);

  useEffect(() => {
    if (!token) return;
    void refresh();
    const unsubscribe = subscribeProjectTreeChanges(() => void refresh());
    return () => {
      request.current?.abort();
      unsubscribe();
    };
  }, [token, refresh]);

  const mutate = useCallback(
    async (
      write: (token: string) => Promise<Tree | undefined>,
      optimistic?: (previous: Tree) => Tree,
    ) => {
      if (!token) throw new Error("无法访问项目树。");
      if (writing.current) throw new Error("项目树正在保存，请稍后重试。");
      writing.current = true;
      refreshPending.current = false;
      request.current?.abort();
      setBusy(true);
      if (tree && optimistic) setTree(optimistic(tree));
      try {
        const snapshot = await write(token);
        if (snapshot) {
          setTree(snapshot);
          setLoadError(null);
          broadcastProjectTreeChanged();
        } else {
          notifyProjectTreeChanged();
        }
      } catch (error) {
        setTree(tree);
        refreshPending.current = true;
        throw error;
      } finally {
        writing.current = false;
        setBusy(false);
        if (refreshPending.current) void refresh();
      }
    },
    [token, tree, refresh],
  );

  return useMemo(
    () => ({
      ...layout,
      toggle,
      tree,
      loadError,
      busy,
      refresh,
      mutate,
      navigate,
    }),
    [layout, toggle, tree, loadError, busy, refresh, mutate, navigate],
  );
}

export function SidebarProvider({
  children,
  navigate,
}: {
  children: ReactNode;
  navigate: Navigate;
}) {
  const state = useSidebarState(navigate);
  return (
    <SidebarContext.Provider value={state}>{children}</SidebarContext.Provider>
  );
}

export function useSidebar() {
  return useContext(SidebarContext);
}
