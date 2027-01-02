"use client";

import { ChatSidebar } from "@/components/chat-sidebar-runtime";
import { ToastProvider, useToast } from "@/components/toast";
import { useWebSocket } from "@/hooks/use-websocket";
import { useAuth } from "@/lib/auth-context";
import type { useOpenPencil } from "@/lib/open-pencil/open-pencil-context";
import { useCallback, useEffect, useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";

type Editor = NonNullable<ReturnType<typeof useOpenPencil>>;
const noop = () => {};

function StandaloneChatSession({
  canvasId,
  accessToken,
  editor,
}: {
  canvasId: string;
  accessToken: string;
  editor: Editor;
}) {
  const {
    canConnectStandaloneChat,
    standaloneSocketActive,
    flushDirtyBeforeSend,
  } = editor;
  const getToken = useCallback(
    () => (canConnectStandaloneChat() ? accessToken : null),
    [accessToken, canConnectStandaloneChat],
  );
  useLayoutEffect(() => {
    standaloneSocketActive.current = true;
  }, [standaloneSocketActive]);
  const ws = useWebSocket(getToken);
  // The hook closes its socket before the external owner can acquire a token.
  useEffect(() => {
    standaloneSocketActive.current = true;
    return () => {
      standaloneSocketActive.current = false;
    };
  }, [standaloneSocketActive]);
  return (
    <ChatSidebar
      accessToken={accessToken}
      canvasId={canvasId}
      ws={ws}
      dockOwner="standalone"
      open={false}
      onToggle={noop}
      beforeSend={flushDirtyBeforeSend}
    />
  );
}

export function OpenPencilStandaloneChatHost({ editor }: { editor: Editor }) {
  const {
    status,
    session,
    resolveStandaloneWorkspace,
    standaloneWorkspace,
    chatDockHost,
  } = editor;
  const token = useAuth().session.access_token;
  const toast = useToast(true);
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState<string>();
  const eligible =
    session?.kind === "standalone"
      ? session.workspaceDraft && !session.canvasId
      : session?.binding.standalone;
  useEffect(() => {
    if (!eligible) return;
    let active = true;
    setError(undefined);
    void resolveStandaloneWorkspace(attempt > 0).catch((error: unknown) => {
      if (active)
        setError(
          error instanceof Error ? error.message : "无法连接 Zora 助手。",
        );
    });
    return () => {
      active = false;
    };
  }, [eligible, attempt, resolveStandaloneWorkspace]);

  if (!eligible) return null;
  if (error && status === "open" && chatDockHost)
    return createPortal(
      <div className="pointer-events-auto flex items-center gap-2 rounded-xl bg-[var(--chat-canvas)] px-3 py-2 text-xs text-foreground shadow-md ring-1 ring-foreground/[0.11]">
        <span role="alert">{error}</span>
        <button
          type="button"
          aria-label="重试连接助手"
          className="shrink-0 rounded px-1.5 py-0.5 text-muted-foreground hover:bg-foreground/[0.08] hover:text-foreground"
          onClick={() => setAttempt((value) => value + 1)}
        >
          重试连接
        </button>
      </div>,
      chatDockHost,
    );
  if (!standaloneWorkspace) return null;
  const chat = (
    <StandaloneChatSession
      key={standaloneWorkspace.canvasId}
      canvasId={standaloneWorkspace.canvasId}
      accessToken={token}
      editor={editor}
    />
  );
  return toast ? chat : <ToastProvider>{chat}</ToastProvider>;
}
