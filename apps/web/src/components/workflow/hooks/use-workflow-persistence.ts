import {
  thumbnailAssetId,
  useWorkflowThumbnail,
} from "@/hooks/use-workflow-thumbnail";
import { sanitizeErrorMessage } from "@/lib/error-message";
import { applyDesignDocumentChanges } from "@/lib/project-tree-sync";
import { fetchWorkflowCanvas, saveWorkflowCanvas } from "@/lib/server-api";
import type { Edge } from "@xyflow/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { WorkflowCanvasProps, WorkflowNode } from "../types";
import { createCanvasAgentWriteLock } from "../utils/agent-write-lock";
import {
  type WorkflowConflictDraft,
  conflictDraftPrefix,
  discardConflictDraft,
  readConflictDrafts,
  writeConflictDraft,
} from "../utils/conflict-drafts";
import type { GraphSnapshot } from "../utils/history";
import { serializeGraph } from "../utils/serialization";
import {
  mergeWorkflowRemote,
  normalizeWorkflowEdges,
  reconcileWorkflowNodes,
  workflowContentKey,
} from "../utils/sync";
import type { WorkflowGraph } from "./use-workflow-graph";

export function useWorkflowPersistence(
  {
    canvas,
    accessToken,
    beforeLeaveRef,
  }: Pick<WorkflowCanvasProps, "canvas" | "accessToken" | "beforeLeaveRef">,
  graph: WorkflowGraph,
  acceptExternal?: (snapshot: GraphSnapshot) => void,
  layerHistoryAssetIds?: string[],
  onAgentNodesAdded?: (nodes: WorkflowNode[]) => void,
  agentBusy = false,
  designChanges?: ReadonlyMap<string, string | undefined>,
) {
  const {
    nodes,
    edges,
    viewport,
    backgroundColor,
    nodesRef,
    edgesRef,
    viewportRef,
    backgroundColorRef,
    setNodes,
    setEdges,
    setViewport,
    setBackgroundColor,
  } = graph;
  const [agentLock] = useState(createCanvasAgentWriteLock);
  const busyRef = useRef(agentBusy);
  busyRef.current = agentBusy;
  const [agentSyncNodeIds, setAgentSyncNodeIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const syncExpiry = useRef(new Set<number>());
  useEffect(() => {
    const timers = syncExpiry.current;
    return () => {
      for (const timer of timers) window.clearTimeout(timer);
    };
  }, []);
  const markAgentSyncNodes = useCallback((nodes: WorkflowNode[]) => {
    const ids = nodes.map(({ id }) => id);
    setAgentSyncNodeIds((previous) => new Set([...previous, ...ids]));
    const timer = window.setTimeout(() => {
      syncExpiry.current.delete(timer);
      setAgentSyncNodeIds((previous) => {
        const remaining = new Set(previous);
        for (const id of ids) remaining.delete(id);
        return remaining;
      });
    }, 2600);
    syncExpiry.current.add(timer);
  }, []);
  const layerHistoryRef = useRef(layerHistoryAssetIds);
  layerHistoryRef.current = layerHistoryAssetIds;
  const onAgentNodesAddedRef = useRef(onAgentNodesAdded);
  onAgentNodesAddedRef.current = onAgentNodesAdded;
  const snapshotKey = useMemo(
    () =>
      workflowContentKey(
        serializeGraph(
          nodes,
          edges,
          viewport,
          backgroundColor,
          undefined,
          layerHistoryAssetIds,
        ),
      ),
    [nodes, edges, viewport, backgroundColor, layerHistoryAssetIds],
  );
  const [savedSnapshot, setSavedSnapshot] = useState(snapshotKey);
  const [pendingSaves, setPendingSaves] = useState(0);
  const [saveError, setSaveError] = useState<string | null>(null);
  const prefix = conflictDraftPrefix(canvas.projectId, canvas.id);
  const [drafts, setDrafts] = useState<WorkflowConflictDraft[]>([]);
  const [undurableDraft, setUndurableDraft] =
    useState<WorkflowConflictDraft | null>(null);
  const [restoredDraft, setRestoredDraft] = useState<string | null>(null);
  const ownDraft = useRef<string | null>(null);
  const restoredRef = useRef<string | null>(null);
  useEffect(() => setDrafts(readConflictDrafts(prefix)), [prefix]);
  const dirty = snapshotKey !== savedSnapshot;
  const saveState = saveError
    ? "error"
    : pendingSaves
      ? "saving"
      : dirty
        ? "dirty"
        : "saved";
  const baseRef = useRef({
    ...canvas.content,
    edges: normalizeWorkflowEdges(canvas.content.edges, canvas.content.nodes),
  });
  const versionRef = useRef(canvas.version);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const snapshot = useCallback(
    () =>
      applyDesignDocumentChanges(
        serializeGraph(
          nodesRef.current,
          edgesRef.current,
          viewportRef.current,
          backgroundColorRef.current,
          baseRef.current.actions,
          layerHistoryRef.current,
        ),
        designChanges,
      ),
    [nodesRef, edgesRef, viewportRef, backgroundColorRef, designChanges],
  );
  const discardDraft = useCallback(
    (id: string) => {
      discardConflictDraft(prefix, id);
      setDrafts((previous) => previous.filter((draft) => draft.id !== id));
      setUndurableDraft((previous) => (previous?.id === id ? null : previous));
      if (ownDraft.current === id) ownDraft.current = null;
    },
    [prefix],
  );
  const captureConflict = useCallback(
    (content: ReturnType<typeof snapshot>, version: number) => {
      const uploading = new Set(
        nodesRef.current
          .filter((node) => node.data.uploading && !node.data.assetId)
          .map((node) => node.id),
      );
      const safe = {
        ...content,
        nodes: content.nodes.filter((node) => !uploading.has(node.id)),
        edges: content.edges.filter(
          (edge) => !uploading.has(edge.source) && !uploading.has(edge.target),
        ),
      };
      const id = ownDraft.current ?? crypto.randomUUID();
      ownDraft.current = id;
      const { draft, stored } = writeConflictDraft(prefix, id, safe, version);
      setDrafts(readConflictDrafts(prefix));
      setUndurableDraft(stored ? null : draft);
    },
    [nodesRef, prefix],
  );
  const generateThumbnail = useWorkflowThumbnail(
    canvas.projectId,
    accessToken,
    nodes,
  );
  const sync = useCallback(async () => {
    agentLock.beginWrite();
    try {
      const { canvas: remote } = await fetchWorkflowCanvas(
        accessToken,
        canvas.id,
      );
      if (!mounted.current || remote.version <= versionRef.current) return;
      const remoteContent = {
        ...remote.content,
        edges: normalizeWorkflowEdges(
          remote.content.edges,
          remote.content.nodes,
        ),
      };
      const local = snapshot();
      let content: ReturnType<typeof snapshot>;
      try {
        content = mergeWorkflowRemote(
          applyDesignDocumentChanges(baseRef.current, designChanges),
          local,
          applyDesignDocumentChanges(remoteContent, designChanges),
        );
      } catch (error) {
        captureConflict(local, versionRef.current);
        throw error;
      }
      const previousIds = new Set(nodesRef.current.map((node) => node.id));
      const nextNodes = reconcileWorkflowNodes(content.nodes, nodesRef.current);
      const addedAgentNodes = nextNodes.filter(
        (node) =>
          !previousIds.has(node.id) &&
          node.id.startsWith("agent-") &&
          node.data.origin === "agent",
      );
      if (addedAgentNodes.length) agentLock.markPending();
      const nextEdges = content.edges as Edge[];
      acceptExternal?.({ nodes: nextNodes, edges: nextEdges });
      nodesRef.current = nextNodes;
      edgesRef.current = nextEdges;
      backgroundColorRef.current = content.backgroundColor;
      setNodes(nextNodes);
      setEdges(nextEdges);
      if (!addedAgentNodes.length) {
        viewportRef.current = content.viewport;
        setViewport(content.viewport);
      }
      setBackgroundColor(content.backgroundColor);
      baseRef.current = remoteContent;
      versionRef.current = remote.version;
      setSavedSnapshot(workflowContentKey(remoteContent));
      if (addedAgentNodes.length) {
        markAgentSyncNodes(addedAgentNodes);
        onAgentNodesAddedRef.current?.(addedAgentNodes);
      }
    } finally {
      agentLock.clearPending();
      agentLock.endWrite();
    }
  }, [
    agentLock,
    captureConflict,
    designChanges,
    markAgentSyncNodes,
    accessToken,
    canvas.id,
    snapshot,
    acceptExternal,
    nodesRef,
    edgesRef,
    viewportRef,
    backgroundColorRef,
    setNodes,
    setEdges,
    setViewport,
    setBackgroundColor,
  ]);
  const enqueue = useCallback((operation: () => Promise<void>) => {
    setPendingSaves((count) => count + 1);
    setSaveError(null);
    const next = queue.current
      .catch(() => undefined)
      .then(operation)
      .catch((error) => {
        if (mounted.current)
          setSaveError(
            sanitizeErrorMessage(
              error,
              "保存失败，请重试；如有版本冲突，请保留当前页面。",
            ),
          );
        throw error;
      })
      .finally(() => {
        if (mounted.current) setPendingSaves((count) => count - 1);
      });
    queue.current = next;
    return next;
  }, []);
  const restoreDraft = useCallback(
    (draft: WorkflowConflictDraft) =>
      enqueue(async () => {
        const { canvas: remote } = await fetchWorkflowCanvas(
          accessToken,
          canvas.id,
        );
        if (!mounted.current) return;
        const local = snapshot();
        if (
          dirty &&
          workflowContentKey(local) !== workflowContentKey(draft.content)
        ) {
          captureConflict(local, versionRef.current);
        }
        ownDraft.current = null;
        const nextNodes = reconcileWorkflowNodes(
          draft.content.nodes,
          nodesRef.current,
        );
        const nextEdges = normalizeWorkflowEdges(
          draft.content.edges as Edge[],
          nextNodes,
        );
        acceptExternal?.({ nodes: nextNodes, edges: nextEdges });
        nodesRef.current = nextNodes;
        edgesRef.current = nextEdges;
        viewportRef.current = draft.content.viewport;
        backgroundColorRef.current = draft.content.backgroundColor;
        setNodes(nextNodes);
        setEdges(nextEdges);
        setViewport(draft.content.viewport);
        setBackgroundColor(draft.content.backgroundColor);
        baseRef.current = {
          ...remote.content,
          edges: normalizeWorkflowEdges(
            remote.content.edges,
            remote.content.nodes,
          ),
        };
        versionRef.current = remote.version;
        setSavedSnapshot(workflowContentKey(baseRef.current));
        restoredRef.current = draft.id;
        setRestoredDraft(draft.id);
      }),
    [
      enqueue,
      snapshot,
      dirty,
      captureConflict,
      accessToken,
      canvas.id,
      nodesRef,
      edgesRef,
      viewportRef,
      backgroundColorRef,
      acceptExternal,
      setNodes,
      setEdges,
      setViewport,
      setBackgroundColor,
    ],
  );
  const persistContent = useCallback(
    (skipUnchanged = false, confirmRestore = false) =>
      enqueue(async () => {
        if (restoredRef.current && !confirmRestore)
          throw new Error("恢复的草稿待保存，请点击保存画布。");
        for (let attempt = 0; attempt < 2; attempt++) {
          const content = snapshot();
          if (
            skipUnchanged &&
            workflowContentKey(content) === workflowContentKey(baseRef.current)
          )
            return;
          const version = versionRef.current;
          try {
            const result = await saveWorkflowCanvas(
              accessToken,
              canvas.id,
              content,
              version,
            );
            versionRef.current = result.version;
            baseRef.current = content;
            if (mounted.current) {
              setSavedSnapshot(workflowContentKey(content));
              if (restoredRef.current) discardDraft(restoredRef.current);
              if (ownDraft.current) discardDraft(ownDraft.current);
              restoredRef.current = null;
              setRestoredDraft(null);
            }
            return;
          } catch (error) {
            if (
              !(
                error &&
                typeof error === "object" &&
                "code" in error &&
                error.code === "canvas_version_conflict"
              )
            )
              throw error;
            if (!attempt) {
              try {
                await sync();
              } catch (mergeError) {
                captureConflict(content, version);
                throw mergeError;
              }
            } else {
              captureConflict(content, version);
              throw error;
            }
          }
        }
      }),
    [
      enqueue,
      snapshot,
      accessToken,
      canvas.id,
      sync,
      captureConflict,
      discardDraft,
    ],
  );
  const persistNow = useCallback(
    async (confirmRestore = false) => {
      await persistContent(false, confirmRestore);
      await generateThumbnail(thumbnailAssetId(snapshot().nodes));
    },
    [persistContent, generateThumbnail, snapshot],
  );
  const syncRemote = useCallback(() => enqueue(sync), [enqueue, sync]);
  const flush = useCallback(
    async (confirmRestore = false) => {
      if (nodesRef.current.some((node) => node.data.uploading)) {
        const message = "图片正在上传，请等待上传完成后继续。";
        setSaveError(message);
        throw new Error(message);
      }
      await persistNow(confirmRestore);
    },
    [nodesRef, persistNow],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: Every persistent edit restarts the existing debounce.
  useEffect(() => {
    if (!dirty || restoredDraft) return;
    let timer: number;
    const save = () => {
      if (!agentLock.isLive() || busyRef.current) {
        timer = window.setTimeout(save, 1500);
        return;
      }
      // enqueue reports failures through saveError.
      void persistContent(true).catch(() => undefined);
    };
    timer = window.setTimeout(save, 1500);
    return () => window.clearTimeout(timer);
  }, [snapshotKey, dirty, persistContent, restoredDraft, agentLock]);
  useEffect(() => {
    if (beforeLeaveRef) beforeLeaveRef.current = flush;
    return () => {
      if (beforeLeaveRef) beforeLeaveRef.current = null;
    };
  }, [beforeLeaveRef, flush]);
  useEffect(() => {
    if (!dirty && !nodes.some((node) => node.data.uploading)) return;
    const guard = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [dirty, nodes]);
  return {
    persistNow,
    agentSyncNodeIds,
    syncRemote,
    flush,
    saveError,
    saveState,
    drafts: undurableDraft
      ? [
          undurableDraft,
          ...drafts.filter((draft) => draft.id !== undurableDraft.id),
        ]
      : drafts,
    undurableDraftId: undurableDraft?.id,
    restoredDraft,
    restoreDraft,
    discardDraft,
  };
}
