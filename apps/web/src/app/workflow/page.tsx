"use client";

import "@xyflow/react/dist/style.css";
import "./workflow.css";

import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { BeforeLeaveContext } from "@/components/app-shell";
import { LoadingScreen } from "@/components/loading-screen";
import { useToast } from "@/components/toast";
import type { ImageAction } from "@/components/workflow/utils/image-action";
import { WorkflowCanvasView } from "@/components/workflow/workflow-canvas";
import { useWebSocket } from "@/hooks/use-websocket";
import {
  readCachedAgentAvatar,
  subscribeAgentAvatarChanges,
  writeCachedAgentAvatar,
} from "@/lib/agent-avatar-sync";
import { useAuth } from "@/lib/auth-context";
import { sanitizeErrorMessage } from "@/lib/error-message";
import {
  type MjConnectionSummary,
  midjourneyRequest,
} from "@/lib/midjourney-api";
import { subscribeModelDirectoryChanges } from "@/lib/model-directory-sync";
import { useOpenPencil } from "@/lib/open-pencil/open-pencil-context";
import {
  type ImageModelInfo,
  type VideoModelInfo,
  fetchImageModels,
  fetchModels,
  fetchProject,
  fetchVideoModels,
  fetchWorkflowCanvas,
  fetchWorkspaceSettings,
  imageActionsChannel,
} from "@/lib/server-api";
import type {
  AgentAvatarConfig,
  ModelListResponse,
  WorkflowActions,
  WorkflowCanvasDetail,
} from "@zora/shared";
import { normalizeAgentAvatarConfig } from "@zora/shared";

function WorkflowPageContent() {
  const searchParams = useSearchParams();
  const canvasId = searchParams.get("id");
  const initialSessionId = searchParams.get("session") ?? undefined;
  const [initialPrompt] = useState(
    () => searchParams.get("prompt") ?? undefined,
  );
  const router = useRouter();
  const toast = useToast(true);
  const localBeforeLeaveRef = useRef<(() => Promise<void>) | null>(null);
  const beforeLeaveRef = useContext(BeforeLeaveContext) ?? localBeforeLeaveRef;
  const { session, loading: authLoading } = useAuth();
  const accessToken = session?.access_token;
  const editor = useOpenPencil();
  const registerExternalChat = editor?.registerExternalChat;
  const canConnectExternalChat = editor?.canConnectExternalChat;
  const [canvas, setCanvas] = useState<WorkflowCanvasDetail | null>(null);
  const [projectName, setProjectName] = useState("");
  const [imageModels, setImageModels] = useState<ImageModelInfo[]>([]);
  const [midjourneyConnections, setMidjourneyConnections] = useState<
    MjConnectionSummary[]
  >([]);
  const [videoModels, setVideoModels] = useState<VideoModelInfo[]>([]);
  const [chatDirectory, setChatDirectory] = useState<ModelListResponse>({
    models: [],
  });
  const [imageActions, setImageActions] = useState<WorkflowActions>();
  const [agentAvatar, setAgentAvatar] = useState<AgentAvatarConfig>(() =>
    readCachedAgentAvatar(),
  );
  const refreshSequence = useRef(0);
  const avatarSequence = useRef(0);
  const modelsRefreshSequence = useRef(0);
  const appliedSettingsSequence = useRef(0);
  const appliedModelSequences = useRef({
    images: 0,
    videos: 0,
    chat: 0,
    midjourney: 0,
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [loadVersion, setLoadVersion] = useState(0);
  const externalCanvasId = error ? null : canvasId;
  const externalProjectId =
    canvas?.id === externalCanvasId ? canvas?.projectId : undefined;
  const leaveForTree = useCallback(async () => {
    await beforeLeaveRef.current?.();
    router.push("/projects");
  }, [beforeLeaveRef, router]);
  useLayoutEffect(() => {
    if (externalCanvasId)
      return registerExternalChat?.(externalCanvasId, {
        projectId: externalProjectId,
        leaveForTree,
      });
  }, [externalCanvasId, externalProjectId, leaveForTree, registerExternalChat]);

  const getToken = useCallback(
    () =>
      externalCanvasId && (canConnectExternalChat?.() ?? true)
        ? (accessToken ?? null)
        : null,
    [accessToken, canConnectExternalChat, externalCanvasId],
  );
  const ws = useWebSocket(getToken);

  const refreshMidjourneyConnections = useCallback(
    (token: string, sequence: number, cancelled?: () => boolean) => {
      void midjourneyRequest<{ connections: MjConnectionSummary[] }>(
        token,
        "connections",
      )
        .then(({ connections }) => {
          if (cancelled?.() || sequence !== modelsRefreshSequence.current)
            return;
          appliedModelSequences.current.midjourney = sequence;
          setMidjourneyConnections(connections);
        })
        .catch(() => {});
    },
    [],
  );
  const refreshModelDirectory = useCallback(async () => {
    const sequence = ++modelsRefreshSequence.current;
    if (accessToken) refreshMidjourneyConnections(accessToken, sequence);
    const [images, videos, chat] = await Promise.allSettled([
      fetchImageModels(true),
      fetchVideoModels(),
      fetchModels(accessToken),
    ]);
    if (sequence !== modelsRefreshSequence.current) return;
    if (images.status === "fulfilled") {
      appliedModelSequences.current.images = sequence;
      setImageModels(images.value.models);
    }
    if (videos.status === "fulfilled") {
      appliedModelSequences.current.videos = sequence;
      setVideoModels(videos.value.models);
    }
    if (chat.status === "fulfilled") {
      appliedModelSequences.current.chat = sequence;
      setChatDirectory(chat.value);
    }
  }, [accessToken, refreshMidjourneyConnections]);

  const refreshImageActionSettings = useCallback(async () => {
    if (!accessToken) return;
    const sequence = ++refreshSequence.current;
    const avatarVersion = avatarSequence.current;
    try {
      const { settings } = await fetchWorkspaceSettings(accessToken);
      if (sequence === refreshSequence.current) {
        appliedSettingsSequence.current = sequence;
        setImageActions(settings.imageActions);
        if (avatarVersion === avatarSequence.current) {
          const avatar = normalizeAgentAvatarConfig(settings.agentAvatar);
          setAgentAvatar(avatar);
          writeCachedAgentAvatar(avatar);
        }
      }
    } catch {
      // A failed background refresh leaves the last settings available.
    }
  }, [accessToken]);

  useEffect(
    () =>
      subscribeAgentAvatarChanges({
        onAvatar: (avatar) => {
          avatarSequence.current++;
          setAgentAvatar(avatar);
        },
      }),
    [],
  );

  const refreshImageActions = useCallback(async () => {
    await Promise.all([refreshImageActionSettings(), refreshModelDirectory()]);
  }, [refreshImageActionSettings, refreshModelDirectory]);

  useEffect(() => {
    if (authLoading || !accessToken || !canvasId) return;
    const refresh = () => {
      if (document.visibilityState === "visible") void refreshImageActions();
    };
    const channel =
      typeof BroadcastChannel === "undefined"
        ? undefined
        : new BroadcastChannel(imageActionsChannel);
    channel?.addEventListener("message", refreshImageActionSettings);
    const unsubscribe = subscribeModelDirectoryChanges(refreshModelDirectory);
    window.addEventListener("focus", refresh);
    return () => {
      refreshSequence.current++;
      modelsRefreshSequence.current++;
      unsubscribe();
      channel?.close();
      window.removeEventListener("focus", refresh);
    };
  }, [
    accessToken,
    authLoading,
    canvasId,
    refreshImageActionSettings,
    refreshImageActions,
    refreshModelDirectory,
  ]);

  const openImageTools = useCallback(
    async (action?: ImageAction) => {
      await beforeLeaveRef.current?.();
      router.push(`/settings?tab=tools${action ? `&action=${action}` : ""}`);
    },
    [router, beforeLeaveRef],
  );
  const openProviderSettings = useCallback(async () => {
    await beforeLeaveRef.current?.();
    router.push("/settings?tab=providers");
  }, [router, beforeLeaveRef]);
  const openAgentAvatarSettings = useCallback(async () => {
    try {
      await beforeLeaveRef.current?.();
      router.push("/settings?tab=agent");
    } catch (error) {
      toast?.error(
        error instanceof Error
          ? error.message
          : "无法打开 Agent 设置，请重试。",
      );
    }
  }, [router, beforeLeaveRef, toast]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: loadVersion retries the same canvas after a failed load.
  useEffect(() => {
    if (authLoading) return;
    if (!canvasId) {
      setLoading(false);
      return;
    }
    if (!accessToken) {
      setError("请先登录后再打开工作流画布。");
      setLoading(false);
      return;
    }

    let cancelled = false;
    const settingsSequence = ++refreshSequence.current;
    const avatarVersion = avatarSequence.current;
    const modelsSequence = ++modelsRefreshSequence.current;
    setLoading(true);
    setError(null);
    refreshMidjourneyConnections(accessToken, modelsSequence, () => cancelled);
    Promise.all([
      fetchWorkflowCanvas(accessToken, canvasId),
      fetchImageModels(true).catch(() => ({ models: [] })),
      fetchVideoModels().catch(() => ({ models: [] })),
      fetchModels(accessToken).catch(() => ({ models: [] })),
      fetchWorkspaceSettings(accessToken),
    ])
      .then(
        ([
          { canvas: detail },
          { models },
          { models: videos },
          chat,
          { settings },
        ]) => {
          if (cancelled) return;
          setCanvas(detail);
          setProjectName(detail.name);
          // Background failures must not discard a usable initial result.
          if (modelsSequence > appliedModelSequences.current.images)
            setImageModels(models);
          if (modelsSequence > appliedModelSequences.current.videos)
            setVideoModels(videos);
          if (modelsSequence > appliedModelSequences.current.chat)
            setChatDirectory(chat);
          if (settingsSequence > appliedSettingsSequence.current) {
            setImageActions(settings.imageActions);
            if (avatarVersion === avatarSequence.current) {
              const avatar = normalizeAgentAvatarConfig(settings.agentAvatar);
              setAgentAvatar(avatar);
              writeCachedAgentAvatar(avatar);
            }
          }
          void fetchProject(accessToken, detail.projectId)
            .then(({ project }) => {
              if (!cancelled) setProjectName(project.name);
            })
            .catch(() => undefined);
        },
      )
      .catch((loadError) => {
        if (!cancelled)
          setError(sanitizeErrorMessage(loadError, "无法加载工作流画布。"));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    accessToken,
    authLoading,
    canvasId,
    loadVersion,
    refreshMidjourneyConnections,
  ]);

  if (!canvasId) {
    return <WorkflowMessage message="没有指定画布。" />;
  }
  if (authLoading || loading) return <LoadingScreen />;
  if (error)
    return (
      <WorkflowMessage
        message={error}
        onRetry={() => setLoadVersion((value) => value + 1)}
      />
    );
  if (!canvas || !accessToken) return null;

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-background">
      <div className="min-h-0 flex-1">
        <WorkflowCanvasView
          key={canvas.id}
          canvas={canvas}
          accessToken={accessToken}
          projectName={projectName || canvas.name}
          imageModels={imageModels}
          midjourneyConnections={midjourneyConnections}
          videoModels={videoModels}
          chatModels={chatDirectory.models}
          defaultChatModel={chatDirectory.defaultModel}
          imageActions={imageActions}
          refreshImageActions={refreshImageActions}
          openImageTools={openImageTools}
          openProviderSettings={openProviderSettings}
          beforeLeaveRef={beforeLeaveRef}
          ws={ws}
          agentAvatar={agentAvatar}
          openAgentAvatarSettings={openAgentAvatarSettings}
          initialPrompt={initialPrompt}
          initialSessionId={initialSessionId}
          onSessionChange={(sessionId) =>
            router.replace(`/workflow?id=${canvas.id}&session=${sessionId}`, {
              scroll: false,
            })
          }
        />
      </div>
    </div>
  );
}

function WorkflowMessage({
  message,
  onRetry,
}: { message: string; onRetry?: () => void }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-4 bg-background px-4 text-center">
      <p className="text-sm text-muted-foreground">{message}</p>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="min-h-9 rounded-md border border-border px-3 text-sm text-foreground hover:bg-muted"
        >
          重新加载
        </button>
      )}
      <Link
        href="/projects"
        className="inline-flex min-h-9 items-center gap-2 rounded-md border border-border px-3 text-sm text-foreground transition-colors hover:bg-muted"
      >
        <ArrowLeft size={15} aria-hidden="true" />
        返回项目
      </Link>
    </div>
  );
}

export default function WorkflowPage() {
  return (
    <Suspense fallback={<LoadingScreen />}>
      <WorkflowPageContent />
    </Suspense>
  );
}
