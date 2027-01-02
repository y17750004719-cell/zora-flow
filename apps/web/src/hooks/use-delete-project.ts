"use client";

import { useToast } from "@/components/toast";
import { useAuth } from "@/lib/auth-context";
import { notifyProjectTreeChanged } from "@/lib/project-tree-sync";
import { deleteProject } from "@/lib/server-api";
import { useCallback, useState } from "react";

/**
 * Shared hook for deleting a project with confirmation dialog state.
 * Used by Home page, Projects page, and Canvas logo menu.
 */
export function useDeleteProject(opts?: {
  onDeleted?: (projectId: string) => void;
}) {
  const { session } = useAuth();
  const { success: toastSuccess, error: toastError } = useToast();
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  /** Step 1: open confirm dialog */
  const requestDelete = useCallback((projectId: string) => {
    setPendingId(projectId);
  }, []);

  /** Step 2: user confirms */
  const confirmDelete = useCallback(
    async (permanent = false) => {
      const token = session?.access_token;
      if (!token || !pendingId) return;

      setDeleting(true);
      try {
        await deleteProject(token, pendingId, permanent);
        notifyProjectTreeChanged();
        toastSuccess(
          permanent ? "项目已立即删除" : "项目已移入回收站，7 天后清除",
        );
        opts?.onDeleted?.(pendingId);
      } catch (err) {
        toastError(err instanceof Error ? err.message : "项目删除失败");
      } finally {
        setDeleting(false);
        setPendingId(null);
      }
    },
    [session?.access_token, pendingId, toastSuccess, toastError, opts],
  );

  /** Step 3: user cancels */
  const cancelDelete = useCallback(() => {
    setPendingId(null);
  }, []);

  return {
    /** The project ID pending confirmation, null if no dialog open */
    pendingId,
    /** Whether the delete API call is in progress */
    deleting,
    /** Open confirm dialog for a project */
    requestDelete,
    /** Confirm and execute deletion */
    confirmDelete,
    /** Cancel and close dialog */
    cancelDelete,
  };
}
