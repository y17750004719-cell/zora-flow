"use client";
import { AgentOpenButton } from "@/components/canvas/agent-open-button";
import {
  type CanvasMenuActions,
  CanvasProjectMenu,
} from "@/components/canvas/canvas-project-menu";
import { ChatSidebar } from "@/components/chat-sidebar";
import type { AddWebImageToCanvas } from "@/components/chat/chat-canvas-actions-context";
import { EditableProjectName } from "@/components/editable-project-name";
import { useToast } from "@/components/toast";
import type { CanvasImageItem } from "@/lib/canvas-transform";
import type {
  CanvasVisibleBounds,
  ImageArtifact,
  VideoArtifact,
} from "@zora/shared";
import { DEFAULT_AGENT_AVATAR_CONFIG } from "@zora/shared";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { RefObject } from "react";
import type { WorkflowCanvasProps } from "./types";

export function WorkflowWorkspaceChrome({
  props,
  actions,
  chatOpen,
  openPencilVisible,
  setChatOpen,
  onWidthChange,
  onFocusCanvasNode,
  addedWebImages,
  onAddWebImageToCanvas,
  getCanvasVisibleBounds,
  images,
  selectedImageIds,
  flush,
  beforeSend,
  syncRemote,
  rightInset,
  canvasViewportRef,
  toolbarRef,
  bottomBarControlsRef,
  topLeftChromeRef,
  overlayBlocked,
  canvasSurfaceTheme,
  onAgentBusyChange,
}: {
  props: WorkflowCanvasProps;
  actions: CanvasMenuActions;
  chatOpen: boolean;
  openPencilVisible?: boolean;
  setChatOpen: (open: boolean) => void;
  addedWebImages?: ReadonlySet<string> | undefined;
  onAddWebImageToCanvas?: AddWebImageToCanvas | undefined;
  onWidthChange: (width: number) => void;
  onFocusCanvasNode: (id: string) => void;
  getCanvasVisibleBounds?: (() => CanvasVisibleBounds | undefined) | undefined;
  images: CanvasImageItem[];
  selectedImageIds: string[];
  flush: () => Promise<void>;
  beforeSend?: () =>
    | Promise<void>
    | Promise<ReadonlyMap<string, string | null>>;
  syncRemote: () => Promise<void>;
  rightInset: number;
  canvasViewportRef: RefObject<HTMLDivElement | null>;
  toolbarRef: RefObject<HTMLDivElement | null>;
  bottomBarControlsRef: RefObject<HTMLDivElement | null>;
  topLeftChromeRef: RefObject<HTMLDivElement | null>;
  overlayBlocked: boolean;
  canvasSurfaceTheme: "light" | "dark";
  onAgentBusyChange?: (busy: boolean) => void;
}) {
  const { canvas, accessToken, projectName, ws } = props;
  const { error: toastError } = useToast();
  const [agentBusy, setAgentBusy] = useState(false);
  useEffect(
    () => onAgentBusyChange?.(Boolean(ws && agentBusy)),
    [agentBusy, onAgentBusyChange, ws],
  );
  const exclusionRefs = useMemo(
    () => [toolbarRef, topLeftChromeRef, bottomBarControlsRef],
    [toolbarRef, topLeftChromeRef, bottomBarControlsRef],
  );
  const sync = useCallback(async () => {
    try {
      await syncRemote();
    } catch (error) {
      toastError(
        error instanceof Error ? error.message : "画布同步失败，请重试。",
      );
    }
  }, [syncRemote, toastError]);
  const onGenerated = useCallback(
    async (artifact: ImageArtifact | VideoArtifact) => {
      await sync();
      if (artifact.canvasInsertError) toastError(artifact.canvasInsertError);
    },
    [sync, toastError],
  );
  useEffect(() => {
    const focus = () => {
      if (document.visibilityState === "visible") void sync();
    };
    window.addEventListener("focus", focus);
    document.addEventListener("visibilitychange", focus);
    return () => {
      window.removeEventListener("focus", focus);
      document.removeEventListener("visibilitychange", focus);
    };
  }, [sync]);
  useEffect(() => {
    if (ws?.connected) void sync();
  }, [ws?.connected, sync]);
  return (
    <>
      <div
        ref={topLeftChromeRef}
        className="absolute top-3 left-3 z-20 flex items-center gap-2"
      >
        <CanvasProjectMenu
          accessToken={accessToken}
          projectId={canvas.projectId}
          beforeLeave={flush}
          actions={actions}
        />
        <EditableProjectName
          accessToken={accessToken}
          projectId={canvas.projectId}
          initialName={projectName}
        />
      </div>
      {!openPencilVisible && (
        <AgentOpenButton
          open={chatOpen}
          onToggle={() => setChatOpen(!chatOpen)}
          avatarConfig={props.agentAvatar ?? DEFAULT_AGENT_AVATAR_CONFIG}
          busy={ws ? agentBusy : false}
          rightInset={rightInset}
          overlayBlocked={overlayBlocked}
          canvasSurfaceTheme={canvasSurfaceTheme}
          containerRef={canvasViewportRef}
          exclusionRefs={exclusionRefs}
          {...(props.openAgentAvatarSettings
            ? { onOpenAppearanceSettings: props.openAgentAvatarSettings }
            : {})}
        />
      )}
      {ws && (
        <ChatSidebar
          addedWebImages={addedWebImages}
          onAddWebImageToCanvas={onAddWebImageToCanvas}
          accessToken={accessToken}
          canvasId={canvas.id}
          onFocusCanvasNode={onFocusCanvasNode}
          open={chatOpen}
          onToggle={() => setChatOpen(!chatOpen)}
          onAgentBusyChange={setAgentBusy}
          ws={ws}
          onWidthChange={onWidthChange}
          getCanvasVisibleBounds={getCanvasVisibleBounds}
          beforeSend={beforeSend ?? flush}
          initialPrompt={props.initialPrompt}
          initialSessionId={props.initialSessionId}
          {...(props.onSessionChange
            ? { onSessionChange: props.onSessionChange }
            : {})}
          onImageGenerated={onGenerated}
          onVideoGenerated={onGenerated}
          onCanvasSync={sync}
          onRequestCanvasImages={() => images}
          selectedCanvasImageIds={selectedImageIds}
        />
      )}
    </>
  );
}
