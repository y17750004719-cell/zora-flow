"use client";

import { usePathname, useRouter } from "next/navigation";
import {
  type MouseEvent,
  type ReactNode,
  type RefObject,
  createContext,
  useCallback,
  useRef,
} from "react";

import { AppSidebar } from "@/components/app-sidebar";
import { OpenPencilHost } from "@/components/editors/open-pencil-host";
import { PhotoCraftHost } from "@/components/editors/photocraft-host";
import { WorkspaceQuotaStatusBar } from "@/components/status-bar/workspace-quota-status-bar";
import { useToast } from "@/components/toast";
import { DesignAppsProvider } from "@/lib/design-apps/design-apps-context";
import { OpenPencilProvider } from "@/lib/open-pencil/open-pencil-context";
import { PhotoCraftProvider } from "@/lib/photocraft/photocraft-context";

export const BeforeLeaveContext = createContext<RefObject<
  (() => Promise<void>) | null
> | null>(null);

export function AppShell({ children }: { children: ReactNode }) {
  const beforeLeaveRef = useRef<(() => Promise<void>) | null>(null);
  const router = useRouter();
  const settingsOpen = usePathname() === "/settings";
  const { error: toastError } = useToast();
  const navigateTo = useCallback(
    async (href: string) => {
      await beforeLeaveRef.current?.();
      router.push(href);
    },
    [router],
  );
  const navigate = (event: MouseEvent<HTMLElement>) => {
    if (
      !beforeLeaveRef.current ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    const link = (event.target as Element).closest("a");
    if (!link || link.target === "_blank") return;
    event.preventDefault();
    const href = link.getAttribute("href");
    if (!href) return;
    // Global navigation must honor the canvas's existing save/upload guard.
    void navigateTo(href).catch((error: unknown) =>
      toastError(error instanceof Error ? error.message : "操作失败，请重试。"),
    );
  };

  return (
    <BeforeLeaveContext.Provider value={beforeLeaveRef}>
      <OpenPencilProvider>
        <PhotoCraftProvider>
          <DesignAppsProvider navigate={navigateTo}>
            <div className="group/shell flex h-[100dvh] flex-col overflow-hidden pb-[calc(56px+env(safe-area-inset-bottom))] md:pb-0 md:pl-[60px]">
              <a
                href="#main"
                className="sr-only focus:not-sr-only focus:fixed focus:top-4 focus:left-4 focus:z-50 focus:rounded-md focus:bg-background focus:px-4 focus:py-2 focus:text-foreground focus:shadow-lg"
              >
                跳到主内容
              </a>
              <div
                onClickCapture={navigate}
                className="group-has-[[data-design-apps]]/shell:[--accent:var(--muted)] group-has-[[data-design-apps]]/shell:[--accent-foreground:var(--foreground)] group-has-[[data-design-apps]]/shell:[--primary:var(--foreground)] group-has-[[data-design-apps]]/shell:[--ring:var(--foreground)]"
              >
                <AppSidebar />
              </div>
              <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
                <main
                  onClickCapture={(event) => {
                    if (
                      (event.target as Element).closest(
                        "a[data-guard-navigation]",
                      )
                    )
                      navigate(event);
                  }}
                  id="main"
                  tabIndex={-1}
                  className="relative min-h-0 min-w-0 flex-1 overflow-auto has-[[data-settings-shell]]:z-[37] has-[[data-settings-shell]]:bg-background"
                >
                  {children}
                </main>
                {/* Keep live editor bridges responsive while settings covers their frames. */}
                <div className="contents" inert={settingsOpen}>
                  <OpenPencilHost />
                  <PhotoCraftHost />
                </div>
              </div>
              <div onClickCapture={navigate} className="shrink-0">
                <WorkspaceQuotaStatusBar />
              </div>
            </div>
          </DesignAppsProvider>
        </PhotoCraftProvider>
      </OpenPencilProvider>
    </BeforeLeaveContext.Provider>
  );
}
