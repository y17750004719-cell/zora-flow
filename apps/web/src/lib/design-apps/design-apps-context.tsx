"use client";

import { useToast } from "@/components/toast";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import { useAuth } from "@/lib/auth-context";
import type { DesignAppId, DesignAppInfo } from "@zora/shared";
import {
  type ReactNode,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { fetchDesignApps } from "./api";

export const designAppNames = {
  "open-pencil": "OpenPencil",
  photocraft: "PhotoCraft",
};

export function designAppSettingsUrl(id: DesignAppId) {
  return `/settings?tab=design-apps&app=${id}`;
}

type DesignAppsValue = {
  apps: DesignAppInfo[] | null;
  error: string | null;
  refresh: (signal?: AbortSignal) => Promise<void>;
  updateApp: (app: DesignAppInfo) => void;
  isEnabled: (id: DesignAppId) => boolean;
  explainDisabled: (id: DesignAppId) => Promise<void>;
};

const DesignAppsContext = createContext<DesignAppsValue | null>(null);

export function DesignAppsProvider({
  children,
  navigate,
}: {
  children: ReactNode;
  navigate: (href: string) => Promise<void>;
}) {
  const { session } = useAuth();
  const token = session.access_token;
  const [apps, setApps] = useState<DesignAppInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const revision = useRef(0);
  const { confirm, dialog } = useConfirmDialog();
  const toastError = useToast(true)?.error;
  const refresh = useCallback(
    async (signal?: AbortSignal) => {
      const requested = ++revision.current;
      try {
        const result = await fetchDesignApps(token, signal);
        if (signal?.aborted || requested !== revision.current) return;
        setApps(result);
        setError(null);
      } catch (error) {
        if (signal?.aborted || requested !== revision.current) return;
        setError(error instanceof Error ? error.message : "无法载入设计应用。");
      }
    },
    [token],
  );
  useEffect(() => {
    const controller = new AbortController();
    const reload = () => void refresh(controller.signal);
    reload();
    window.addEventListener("focus", reload);
    return () => {
      controller.abort();
      window.removeEventListener("focus", reload);
    };
  }, [refresh]);

  const installing = apps?.some((app) => app.state === "installing") ?? false;
  useEffect(() => {
    if (!installing) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      if (!controller.signal.aborted)
        timer = setTimeout(
          () => void refresh(controller.signal).then(schedule),
          800,
        );
    };
    schedule();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [installing, refresh]);

  const updateApp = useCallback((app: DesignAppInfo) => {
    revision.current++;
    setError(null);
    setApps(
      (current) =>
        current?.map((item) => (item.id === app.id ? app : item)) ?? null,
    );
  }, []);
  const isEnabled = useCallback(
    (id: DesignAppId) => apps?.find((app) => app.id === id)?.enabled !== false,
    [apps],
  );
  const explainDisabled = useCallback(
    async (id: DesignAppId) => {
      if (
        !(await confirm({
          title: `${designAppNames[id]} 已停用`,
          description: "前往设置 → 设计应用重新启用后，即可继续编辑这份作品。",
          confirmLabel: "前往设置重新启用",
          cancelLabel: "返回画布",
          neutral: true,
        }))
      )
        return;
      try {
        await navigate(designAppSettingsUrl(id));
      } catch (error) {
        toastError?.(
          error instanceof Error ? error.message : "无法打开设计应用设置。",
        );
      }
    },
    [confirm, navigate, toastError],
  );

  return (
    <DesignAppsContext.Provider
      value={{ apps, error, refresh, updateApp, isEnabled, explainDisabled }}
    >
      {children}
      {dialog}
    </DesignAppsContext.Provider>
  );
}

export const useDesignApps = () => useContext(DesignAppsContext);
