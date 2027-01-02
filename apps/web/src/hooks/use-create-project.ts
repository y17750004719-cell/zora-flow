"use client";

import type {
  ImageGenerationPreference,
  VideoGenerationPreference,
} from "@zora/shared";
import { useRouter } from "next/navigation";
import { useCallback, useRef, useState } from "react";

import { useSidebar } from "@/components/sidebar/sidebar-context";
import { useToast } from "@/components/toast";
import type { ReadyAttachment } from "@/hooks/use-image-attachments";
import { useAuth } from "@/lib/auth-context";
import { notifyProjectTreeChanged } from "@/lib/project-tree-sync";
import { createProject } from "@/lib/server-api";

/** sessionStorage key used to pass attachments from Home → Canvas auto-send. */
export const INITIAL_ATTACHMENTS_KEY = "zora:initial-attachments";
export const INITIAL_IMAGE_GENERATION_PREFERENCE_KEY =
  "zora:initial-image-generation-preference";
export const INITIAL_VIDEO_GENERATION_PREFERENCE_KEY =
  "zora:initial-video-generation-preference";
export const INITIAL_AGENT_MODEL_KEY = "zora:initial-agent-model";

/**
 * Shared hook for creating an Untitled project and navigating to its canvas.
 * Used by Home page, Projects page, and Canvas logo menu.
 */
export function useCreateProject() {
  const { session } = useAuth();
  const router = useRouter();
  const { error: toastError } = useToast(true) ?? {};
  const navigate = useSidebar()?.navigate;
  const [creating, setCreating] = useState(false);

  const routerRef = useRef(router);
  routerRef.current = router;

  const create = useCallback(
    async (opts?: {
      prompt?: string;
      attachments?: ReadyAttachment[];
      imageGenerationPreference?: ImageGenerationPreference;
      videoGenerationPreference?: VideoGenerationPreference;
      model?: string;
      folderId?: string;
      sameTab?: boolean;
    }) => {
      const token = session?.access_token;
      if (!token || creating) return;

      // Persist attachments in sessionStorage BEFORE window.open so the
      // new tab's cloned sessionStorage already contains them.
      // (sessionStorage is per-tab; new tabs get a snapshot at open time.)
      if (opts?.attachments && opts.attachments.length > 0) {
        try {
          sessionStorage.setItem(
            INITIAL_ATTACHMENTS_KEY,
            JSON.stringify(opts.attachments),
          );
        } catch {
          // sessionStorage write failure is non-fatal
        }
      } else {
        sessionStorage.removeItem(INITIAL_ATTACHMENTS_KEY);
      }

      if (opts?.imageGenerationPreference) {
        try {
          sessionStorage.setItem(
            INITIAL_IMAGE_GENERATION_PREFERENCE_KEY,
            JSON.stringify(opts.imageGenerationPreference),
          );
        } catch {
          // sessionStorage write failure is non-fatal
        }
      } else {
        sessionStorage.removeItem(INITIAL_IMAGE_GENERATION_PREFERENCE_KEY);
      }

      if (opts?.videoGenerationPreference) {
        try {
          sessionStorage.setItem(
            INITIAL_VIDEO_GENERATION_PREFERENCE_KEY,
            JSON.stringify(opts.videoGenerationPreference),
          );
        } catch {
          // sessionStorage write failure is non-fatal
        }
      } else {
        sessionStorage.removeItem(INITIAL_VIDEO_GENERATION_PREFERENCE_KEY);
      }

      if (opts?.model) {
        try {
          sessionStorage.setItem(INITIAL_AGENT_MODEL_KEY, opts.model);
        } catch {
          // sessionStorage write failure is non-fatal
        }
      } else {
        sessionStorage.removeItem(INITIAL_AGENT_MODEL_KEY);
      }

      // Open the new tab synchronously within the user gesture so the
      // browser popup-blocker doesn't intervene. We'll set the real URL
      // once the API call returns.
      const newTab = opts?.sameTab
        ? null
        : window.open("/loading-preview", "_blank");

      setCreating(true);
      try {
        const result = await createProject(token, {
          name: "Untitled",
          ...(opts?.folderId && { folderId: opts.folderId }),
        });
        notifyProjectTreeChanged();
        const canvasId = result.project.primaryCanvas.id;
        const url = `/workflow?id=${canvasId}${opts?.prompt ? `&prompt=${encodeURIComponent(opts.prompt)}` : ""}`;

        if (newTab) {
          newTab.location.href = url;
        } else if (opts?.sameTab && navigate) {
          await navigate(url);
        } else {
          // Popup was blocked despite sync open — fallback to in-page navigation
          routerRef.current.push(url);
        }
      } catch (err) {
        // Close the blank tab on failure
        newTab?.close();
        const message =
          opts?.sameTab && err instanceof Error ? err.message : "项目创建失败";
        if (toastError) toastError(message);
        else console.warn(message);
      } finally {
        setCreating(false);
      }
    },
    [session?.access_token, creating, toastError, navigate],
  );

  return { create, creating };
}
