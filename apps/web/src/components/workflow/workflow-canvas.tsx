"use client";
import { resolveCanvasSurfaceTheme } from "@/components/agent-bot-avatar";
import { CanvasEmptyHint } from "@/components/canvas-empty-hint";
import {
  CanvasNodeMenu,
  type CanvasNodeMenuItem,
} from "@/components/canvas/canvas-node-menu";
import {
  type CanvasTool,
  CanvasToolbar,
} from "@/components/canvas/canvas-toolbar";
import { OpenPencilIcon } from "@/components/icons/open-pencil-icon";
import { PhotoCraftIcon } from "@/components/icons/photocraft-icon";
import { useToast } from "@/components/toast";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import { useBreakpoint } from "@/hooks/use-breakpoint";
import { SIDEBAR_MAX } from "@/hooks/use-sidebar-resize";
import { useDesignApps } from "@/lib/design-apps/design-apps-context";
import { localMediaUrl } from "@/lib/local-media-url";
import { createOpenPencilDocument } from "@/lib/open-pencil/api";
import { useOpenPencil } from "@/lib/open-pencil/open-pencil-context";
import { usePhotoCraft } from "@/lib/photocraft/photocraft-context";
import {
  notifyProjectTreeChanged,
  registerDesignAttachment,
  subscribeDesignDocumentChanges,
} from "@/lib/project-tree-sync";
import { authHeaders } from "@/lib/server-api/client";
import {
  type Edge,
  ReactFlow,
  ReactFlowProvider,
  SelectionMode,
  type XYPosition,
  useNodesInitialized,
  useReactFlow,
} from "@xyflow/react";
import {
  type OpenPencilDocument,
  isLayerDecompositionOnlyModel,
} from "@zora/shared";
import { useReducedMotion } from "framer-motion";
import { Boxes, FileText, ImageUp, Sparkles, Video, X } from "lucide-react";
import { useTheme } from "next-themes";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useEdgeBoxSelection } from "./hooks/use-edge-box-selection";
import { useImageAction } from "./hooks/use-image-action";
import { useJobPolling } from "./hooks/use-job-polling";
import { useNodeExecution } from "./hooks/use-node-execution";
import { useTextGeneration } from "./hooks/use-text-generation";
import { useUncertainJobGuard } from "./hooks/use-uncertain-job-guard";
import { useVisualImageEdit } from "./hooks/use-visual-image-edit";
import { useWebImageCanvasImport } from "./hooks/use-web-image-canvas-import";
import { useWorkflowAddonHost } from "./hooks/use-workflow-addon-host";
import { useWorkflowArrange } from "./hooks/use-workflow-arrange";
import { useWorkflowCanvasInteractions } from "./hooks/use-workflow-canvas-interactions";
import { useWorkflowGraph } from "./hooks/use-workflow-graph";
import { useWorkflowHistory } from "./hooks/use-workflow-history";
import { useWorkflowMedia } from "./hooks/use-workflow-media";
import { useWorkflowPersistence } from "./hooks/use-workflow-persistence";
import { useWorkflowRecovery } from "./hooks/use-workflow-recovery";
import { useWorkflowUpload } from "./hooks/use-workflow-upload";
import { useWorkflowViewportMotion } from "./hooks/use-workflow-viewport-motion";
import { useLayerDecomposition } from "./layer-frame/use-layer-decomposition";
import { useLayerFrameComposite } from "./layer-frame/use-layer-frame-composite";
import { useLayerFrameDnd } from "./layer-frame/use-layer-frame-dnd";
import { MultiSelectionCompareBar } from "./nodes/multi-selection-compare-bar";
import type {
  WorkflowCanvasContextValue,
  WorkflowCanvasProps,
  WorkflowNode,
} from "./types";
import { downloadConflictDraft } from "./utils/conflict-drafts";
import { SelectedGenerationComposer, nodeTypes } from "./utils/node-registry";
import { createPreviewQualityController } from "./utils/preview-quality";
import { formatFrameTimecode } from "./utils/video-frame-extract";
import { computeCanvasVisibleBounds } from "./utils/visible-bounds";
import { WorkflowCanvasStatusAlertPanel } from "./workflow-canvas-overlays";
import { WorkflowCanvasContext } from "./workflow-context";
import { WorkflowEdgeDeleteButton, WorkflowFlowEdge } from "./workflow-edge";
import { WorkflowViewportControls } from "./workflow-viewport-controls";
import { WorkflowWorkspaceChrome } from "./workflow-workspace-chrome";

const EDGE_TYPES = { default: WorkflowFlowEdge };
const MULTI_SELECTION_KEYS = ["Shift", "Meta", "Control"];

function designNodeData(document: OpenPencilDocument) {
  return {
    label: document.title,
    editorMode: "document" as const,
    designDocumentId: document.id,
    sourceRevision: document.revision,
    previewAssetId: document.previewAssetId ?? undefined,
    previewRevision: document.previewRevision,
  };
}

function WorkflowCanvasEditor(props: WorkflowCanvasProps) {
  const {
    canvas,
    accessToken,
    imageModels,
    midjourneyConnections = [],
    videoModels = [],
    chatModels,
    defaultChatModel,
    openProviderSettings,
    imageActions: actions,
    refreshImageActions,
    openImageTools,
  } = props;
  const breakpoint = useBreakpoint();
  const reducedMotion = useReducedMotion();
  const { resolvedTheme } = useTheme();
  const { confirm, dialog: confirmDialog } = useConfirmDialog();
  const [chatOpen, setChatOpen] = useState(
    () => typeof window === "undefined" || window.innerWidth >= 1024,
  );
  const [sidebarWidth, setSidebarWidth] = useState(SIDEBAR_MAX);
  const [activeTool, setActiveTool] =
    useState<Exclude<CanvasTool, "image">>("selection");
  const [nodeMenu, setNodeMenu] = useState<{
    position: XYPosition;
    flowPosition: XYPosition;
  } | null>(null);
  const [photoCraftMenu, setPhotoCraftMenu] = useState<{
    position: XYPosition;
    node: WorkflowNode;
  } | null>(null);
  const closeNodeMenu = useCallback(() => {
    setNodeMenu(null);
    setPhotoCraftMenu(null);
  }, []);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const photoCraftInput = useRef<HTMLInputElement>(null);
  const photoCraftImportPosition = useRef<XYPosition | null>(null);
  const figInputRef = useRef<HTMLInputElement>(null);
  const importPosition = useRef<XYPosition | null>(null);
  const creatingDesign = useRef(false);
  const canvasMounted = useRef(false);
  useEffect(() => {
    canvasMounted.current = true;
    return () => {
      canvasMounted.current = false;
    };
  }, []);
  const composerBoundaryRef = useRef<HTMLDivElement>(null);
  const canvasViewportRef = useRef<HTMLDivElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const bottomBarControlsRef = useRef<HTMLDivElement>(null);
  const topLeftChromeRef = useRef<HTMLDivElement>(null);
  const canvasPasteTargetRef = useRef<HTMLElement>(null);
  const [imageImportError, setImageImportError] = useState<string | null>(null);
  const [referenceSelection, setReferenceSelection] = useState<{
    nodeId: string;
    portId?: string | undefined;
  } | null>(null);
  const [edgeCut, setEdgeCut] = useState<{
    id: string;
    position: { x: number; y: number };
  } | null>(null);
  const editor = useOpenPencil();
  const openPencilVisible =
    editor?.status === "open" || editor?.status === "loading";
  const effectiveSidebarOpen = chatOpen && !openPencilVisible;
  const rightInset =
    breakpoint === "desktop" && effectiveSidebarOpen ? sidebarWidth : 0;
  const photoCraft = usePhotoCraft();
  const designApps = useDesignApps();
  const canCreateOpenPencil =
    !!editor && designApps?.isEnabled("open-pencil") !== false;
  const openPhotoCraft =
    designApps?.isEnabled("photocraft") === false
      ? undefined
      : photoCraft?.open;
  const openPencilOpen =
    !!photoCraft?.session ||
    (!!editor && editor.status !== "idle" && editor.status !== "hidden-alive");
  const setChatRightInset = editor?.setChatRightInset;
  const setReopenChat = editor?.setReopenChat;
  useEffect(() => {
    setChatRightInset?.(rightInset);
    return () => setChatRightInset?.(0);
  }, [rightInset, setChatRightInset]);
  useEffect(() => {
    setReopenChat?.(() => (chatOpen ? null : () => setChatOpen(true)));
    return () => setReopenChat?.(null);
  }, [chatOpen, setReopenChat]);
  const rightInsetRef = useRef(rightInset);
  rightInsetRef.current = rightInset;
  const graph = useWorkflowGraph(canvas, rightInset);
  const {
    nodes,
    edges,
    nodesRef,
    edgesRef,
    setEdges,
    onNodesChange,
    onEdgesChange,
    onConnect,
    setViewport,
    backgroundColor,
    setBackgroundColor,
    isValidConnection,
    addNode,
    availableImages,
    updateNodeData,
    resolveIncomingImages,
    reorderNodeReferences,
    removeNodeReference,
    reorderNodeTextReferences,
    removeNodeTextReference,
  } = graph;
  const nodesInitialized = useNodesInitialized();
  const [previewQuality] = useState(createPreviewQualityController);
  const [nodeDragging, setNodeDragging] = useState(false);
  const [followAgent, setFollowAgent] = useState(true);
  const [agentBusy, setAgentBusy] = useState(false);
  useEffect(() => {
    try {
      setFollowAgent(
        window.localStorage.getItem("zora:canvas:follow-agent") !== "false",
      );
    } catch (error) {
      console.warn("无法读取跟随助手偏好", error);
    }
  }, []);
  const toggleFollowAgent = useCallback(() => {
    const next = !followAgent;
    setFollowAgent(next);
    try {
      window.localStorage.setItem("zora:canvas:follow-agent", String(next));
    } catch (error) {
      console.warn("无法保存跟随助手偏好", error);
    }
  }, [followAgent]);
  const {
    focusNode,
    scheduleAgentFocus,
    isInteracting: _isInteracting,
    ...viewportMotionHandlers
  } = useWorkflowViewportMotion(
    canvasPasteTargetRef,
    reducedMotion,
    (viewport) => {
      setViewport(viewport);
      previewQuality.settle();
    },
    () => previewQuality.start(),
    rightInset,
    followAgent,
  );
  const onAgentNodesAdded = useCallback(
    (added: WorkflowNode[]) => {
      const latest = added.at(-1);
      if (latest) scheduleAgentFocus(latest);
    },
    [scheduleAgentFocus],
  );
  useEdgeBoxSelection(graph.setEdges);
  const history = useWorkflowHistory(graph);
  const { alignSelected, arrangeSelected } = useWorkflowArrange(graph, history);
  const [editingTextNodeId, setEditingTextNode] = useState<string | null>(null);
  useEffect(() => {
    if (
      editingTextNodeId &&
      !nodes.some(({ id, type }) => id === editingTextNodeId && type === "text")
    ) {
      setEditingTextNode((current) =>
        current === editingTextNodeId ? null : current,
      );
    }
  }, [editingTextNodeId, nodes]);
  const updateTextNodeContent = useCallback(
    (nodeId: string, text: string) => {
      const node = nodesRef.current.find(({ id }) => id === nodeId);
      if (node?.type !== "text" || (node.data.text ?? "") === text) return;
      history.commit();
      updateNodeData(nodeId, { text });
      history.commit();
    },
    [nodesRef, history.commit, updateNodeData],
  );
  const toast = useToast(true)?.toast;
  const frameDnd = useLayerFrameDnd(
    graph,
    history.commit,
    toast ?? graph.setEditError,
    Boolean(referenceSelection),
  );
  const { exitEdit } = frameDnd;
  const { ensureFresh, refreshAll, failures } = useLayerFrameComposite(
    accessToken,
    graph,
    toast ?? graph.setEditError,
  );
  const textGeneration = useTextGeneration(
    accessToken,
    graph,
    updateTextNodeContent,
    ensureFresh,
  );
  const { cancel: cancelTextGeneration } = textGeneration;
  const setEditingTextNodeId = useCallback(
    (id: string | null, previousId?: string) => {
      if (id) cancelTextGeneration(id);
      setEditingTextNode((current) =>
        previousId === undefined || current === previousId ? id : current,
      );
    },
    [cancelTextGeneration],
  );
  const designChanges = useRef(new Map<string, string | undefined>()).current;
  const {
    persistNow,
    agentSyncNodeIds,
    syncRemote,
    flush,
    saveError,
    saveState,
    drafts,
    undurableDraftId,
    restoredDraft,
    restoreDraft,
    discardDraft,
  } = useWorkflowPersistence(
    { canvas, accessToken },
    graph,
    history.acceptExternal,
    history.layerHistoryAssetIds,
    onAgentNodesAdded,
    agentBusy,
    designChanges,
  );

  const guardBeforeLeave = editor?.guardBeforeLeave;
  const guardPhotoCraftLeave = photoCraft?.guardBeforeLeave;
  const flushBeforeLeave = useCallback(async () => {
    await flush();
    await guardBeforeLeave?.();
    await guardPhotoCraftLeave?.();
  }, [flush, guardBeforeLeave, guardPhotoCraftLeave]);
  useEffect(() => {
    const ref = props.beforeLeaveRef;
    if (!ref) return;
    ref.current = flushBeforeLeave;
    return () => {
      if (ref.current === flushBeforeLeave) ref.current = null;
    };
  }, [props.beforeLeaveRef, flushBeforeLeave]);

  const { selectOutput } = useWorkflowMedia(graph);
  const { uploadImage, uploadAsset, appendImage, insertPersistedImageNode } =
    useWorkflowUpload(props, graph, history.commit, rightInset);
  const extractVideoFrame = useCallback<
    NonNullable<WorkflowCanvasContextValue["extractVideoFrame"]>
  >(
    async (nodeId, output, { blob, width, height, timeSeconds }, signal) => {
      const verifyTarget = () => {
        signal.throwIfAborted();
        if (nodesRef.current.length >= 500)
          throw new Error("画布已达到 500 个节点，请先删除部分节点。");
        const source = nodesRef.current.find(({ id }) => id === nodeId);
        if (
          source?.type !== "video-generator" ||
          !source.data.outputs?.some(
            ({ id, assetId }) => id === output.id && assetId === output.assetId,
          )
        )
          throw new Error("视频素材已切换或移除，请重新选取视频。");
        if (graph.edgesRef.current.length >= 2000)
          throw new Error("画布连线已达到上限，请先删除部分连线。");
      };
      verifyTarget();
      const timecode = formatFrameTimecode(timeSeconds);
      const fileName = `视频帧-${timecode.replace(":", "-")}.${blob.type === "image/webp" ? "webp" : "png"}`;
      const assetId = await uploadAsset(
        new File([blob], fileName, { type: blob.type }),
        signal,
      );
      verifyTarget();
      history.commit();
      const id = appendImage(
        nodeId,
        {
          label: `视频帧 ${timecode}`,
          assetId,
          fileName,
          mimeType: blob.type,
          aspectRatio: `${width}:${height}`,
          status: "idle",
        },
        "image-input",
        32,
      );
      const edge: Edge = {
        id: crypto.randomUUID(),
        source: nodeId,
        sourceHandle: "frame",
        target: id,
        targetHandle: "lineage",
      };
      const nextEdges = [...graph.edgesRef.current, edge];
      graph.edgesRef.current = nextEdges;
      setEdges(nextEdges);
      history.commit();
      const node = nodesRef.current.find((item) => item.id === id);
      if (node) focusNode(node);
      await persistNow();
    },
    [
      appendImage,
      focusNode,
      graph.edgesRef,
      history.commit,
      nodesRef,
      persistNow,
      setEdges,
      uploadAsset,
    ],
  );
  const runVisualImageEdit = useVisualImageEdit({
    accessToken,
    canvas,
    imageModels,
    graph,
    appendImage,
    updateNodeData,
    commit: history.commit,
    persistNow,
    focusNode,
  });
  const runImageActionBase = useImageAction(
    { ...props, syncRemote },
    graph,
    actions,
    appendImage,
    persistNow,
  );
  const { addedWebImages, handleAddWebImageToCanvas } = useWebImageCanvasImport(
    {
      accessToken,
      canvas,
      nodesRef: graph.nodesRef,
      nodes,
      insertPersistedImageNode,
      focusNode,
      persistNow,
      toast,
    },
  );
  const { retrySavedDownload, runWithUncertainConfirmation, runImageAction } =
    useUncertainJobGuard({
      accessToken,
      canvasId: canvas.id,
      nodesRef: graph.nodesRef,
      updateNodeData,
      persistNow,
      toast,
      confirm,
      runImageActionBase,
    });
  const runLayerDecomposition = useLayerDecomposition(runImageAction);
  const runNodeRef = useRef<(nodeId: string) => void | Promise<void>>(() => {});
  const { addonHost, addonCanvasContexts, enabledAddonNodes } =
    useWorkflowAddonHost({
      accessToken,
      canvas,
      nodesRef: graph.nodesRef,
      edgesRef: graph.edgesRef,
      setEdges: graph.setEdges,
      updateNodeData,
      availableImages,
      runNodeRef,
      selectOutput,
      persistNow,
    });
  const runNodeBase = useNodeExecution(
    {
      ...props,
      imageModels: imageModels.filter(
        (model) => !isLayerDecompositionOnlyModel(model.imageCapabilities),
      ),
    },
    graph,
    persistNow,
    addonHost,
    ensureFresh,
  );
  const runNode = useCallback(
    async (nodeId: string) => {
      await runWithUncertainConfirmation(nodeId, () => runNodeBase(nodeId));
    },
    [runWithUncertainConfirmation, runNodeBase],
  );
  runNodeRef.current = runNode;
  useWorkflowRecovery(props, graph);
  useJobPolling(accessToken, graph, addonHost);
  const {
    fitView,
    getViewport,
    screenToFlowPosition,
    setViewport: moveViewport,
  } = useReactFlow<WorkflowNode, Edge>();
  const canvasEntry = editor?.canvasEntry;
  const reportDesignError = useToast(true)?.error;
  const addDesignNode = useCallback(
    async (document: OpenPencilDocument, at?: XYPosition) => {
      if (!canvasMounted.current) throw new Error("画布已关闭。");
      const nodeId = addNode("open-pencil", at, designNodeData(document));
      if (!nodeId) throw new Error("画布已满，无法添加设计稿节点。");
      await flush();
      return nodeId;
    },
    [addNode, flush],
  );
  const createDesignNode = async (at: XYPosition, file?: File) => {
    if (creatingDesign.current || nodesRef.current.length >= 500) {
      reportDesignError?.("画布已满或正在添加设计稿。");
      return;
    }
    creatingDesign.current = true;
    try {
      const document = await createOpenPencilDocument(
        accessToken,
        canvas.projectId,
        file,
      );
      notifyProjectTreeChanged();
      await addDesignNode(document, at);
    } catch (error) {
      reportDesignError?.(
        error instanceof Error ? error.message : "无法添加设计稿。",
      );
    } finally {
      creatingDesign.current = false;
    }
  };
  const setNodes = graph.setNodes;
  const deletedDesign = useCallback(
    (id: string) =>
      designChanges.has(id) && designChanges.get(id) === undefined,
    [designChanges],
  );
  const clearDeletedDesignNodes = useCallback(() => {
    const links = nodesRef.current.filter(
      (node) =>
        node.data.designDocumentId && deletedDesign(node.data.designDocumentId),
    );
    if (!links.length) return;
    const ids = new Set(links.map((node) => node.id));
    const nextNodes = nodesRef.current.filter((node) => !ids.has(node.id));
    const nextEdges = edgesRef.current.filter(
      (edge) => !ids.has(edge.source) && !ids.has(edge.target),
    );
    nodesRef.current = nextNodes;
    edgesRef.current = nextEdges;
    setNodes(nextNodes);
    setEdges(nextEdges);
  }, [nodesRef, edgesRef, setNodes, setEdges, deletedDesign]);
  useEffect(
    () =>
      subscribeDesignDocumentChanges(({ id, title }) => {
        if (deletedDesign(id)) return;
        designChanges.set(id, title);
        if (title === undefined) {
          clearDeletedDesignNodes();
        } else {
          for (const node of nodesRef.current)
            if (node.data.designDocumentId === id)
              updateNodeData(node.id, { label: title });
        }
      }),
    [
      clearDeletedDesignNodes,
      deletedDesign,
      designChanges,
      nodesRef,
      updateNodeData,
    ],
  );
  useEffect(() => {
    if (
      nodes.some(
        (node) =>
          node.data.designDocumentId &&
          deletedDesign(node.data.designDocumentId),
      )
    )
      clearDeletedDesignNodes();
  }, [nodes, clearDeletedDesignNodes, deletedDesign]);

  useEffect(
    () =>
      registerDesignAttachment(canvas.id, async (item) => {
        if (deletedDesign(item.id)) throw new Error("设计稿已删除。");
        const existing = nodesRef.current.find(
          (node) => node.data.designDocumentId === item.id,
        );
        let nodeId = existing?.id;
        if (!nodeId) {
          const rect = canvasPasteTargetRef.current?.getBoundingClientRect();
          if (!rect) throw new Error("当前画布尚未就绪。");
          const position = screenToFlowPosition({
            x: rect.left + (rect.width - rightInsetRef.current) / 2,
            y: rect.top + rect.height / 2,
          });
          nodeId =
            addNode(item.kind, position, {
              label: item.title,
              appId: item.kind,
              editorMode: "document",
              designDocumentId: item.id,
              sourceRevision: item.revision,
            }) ?? undefined;
          if (!nodeId) throw new Error("画布已满，无法添加设计稿节点。");
          await flush();
        }
        setNodes((current) =>
          current.map((node) => ({ ...node, selected: node.id === nodeId })),
        );
        if (existing) focusNode(existing);
      }),
    [
      canvas.id,
      addNode,
      deletedDesign,
      flush,
      focusNode,
      nodesRef,
      screenToFlowPosition,
      setNodes,
    ],
  );

  useEffect(() => {
    if (!canvasEntry) return;
    const bind = (nodeId: string, documentId: string) => ({
      accessToken,
      projectId: canvas.projectId,
      canvasId: canvas.id,
      nodeId,
      documentId,
      onCopy: async (document: OpenPencilDocument) => {
        notifyProjectTreeChanged();
        await addDesignNode(document);
      },
      onDocument: (document: OpenPencilDocument) => {
        if (!canvasMounted.current) return;
        for (const item of nodesRef.current) {
          if (
            item.data.designDocumentId === document.id &&
            (item.data.sourceRevision ?? 0) <= document.revision
          )
            updateNodeData(item.id, designNodeData(document));
        }
      },
    });
    const enhance: NonNullable<typeof canvasEntry.current> = (entry) => {
      const viewport = getViewport();
      const selectedIds = new Set(
        nodesRef.current.filter((node) => node.selected).map((node) => node.id),
      );
      const focus = document.activeElement;
      return {
        ...entry,
        bindDocument: bind,
        promoteDocument: async (file) => {
          if (nodesRef.current.length >= 500 || creatingDesign.current)
            throw new Error("画布已满或正在添加设计稿。");
          creatingDesign.current = true;
          try {
            const document = await createOpenPencilDocument(
              accessToken,
              canvas.projectId,
              file,
            );
            notifyProjectTreeChanged();
            const nodeId = await addDesignNode(document);
            return { document, binding: bind(nodeId, document.id) };
          } finally {
            creatingDesign.current = false;
          }
        },
        resolveDocument: async () => {
          const node = nodesRef.current.find(
            (item) => item.id === entry.nodeId && item.type === "open-pencil",
          );
          if (!node) throw new Error("设计稿节点已移除。");
          let documentId = node.data.designDocumentId;
          if (!documentId) {
            const blank = await createOpenPencilDocument(
              accessToken,
              canvas.projectId,
            );
            if (
              !canvasMounted.current ||
              !nodesRef.current.some((item) => item.id === node.id)
            )
              throw new Error("设计稿节点已移除。");
            notifyProjectTreeChanged();
            documentId = blank.id;
            updateNodeData(node.id, designNodeData(blank));
            await flush();
          }
          return bind(node.id, documentId);
        },
        beforeEnter: async () => {
          closeNodeMenu();
          setEdgeCut(null);
          setReferenceSelection(null);
          await flush();
          await entry.beforeEnter?.();
        },
        onAfterReturn: () => {
          const section = canvasPasteTargetRef.current;
          if (!section?.isConnected) return;
          void moveViewport?.(viewport);
          setNodes((items) =>
            items.map((node) =>
              node.selected === selectedIds.has(node.id)
                ? node
                : { ...node, selected: selectedIds.has(node.id) },
            ),
          );
          requestAnimationFrame(() => {
            if (
              entry.nodeId &&
              !nodesRef.current.some((node) => node.id === entry.nodeId)
            ) {
              section.focus({ preventScroll: true });
            } else if (entry.onAfterReturn) {
              entry.onAfterReturn();
            } else if (
              focus instanceof HTMLElement &&
              focus.isConnected &&
              section.contains(focus)
            ) {
              focus.focus({ preventScroll: true });
            } else {
              section.focus({ preventScroll: true });
            }
          });
        },
      };
    };
    canvasEntry.current = enhance;
    return () => {
      if (canvasEntry.current === enhance) canvasEntry.current = null;
    };
  }, [
    accessToken,
    addDesignNode,
    canvas.id,
    canvas.projectId,
    canvasEntry,
    closeNodeMenu,
    flush,
    getViewport,
    moveViewport,
    nodesRef,
    setNodes,
    updateNodeData,
  ]);
  const preparePhotoCraft = photoCraft?.prepareCanvas;
  useEffect(() => {
    if (!preparePhotoCraft) return;
    const prepare: NonNullable<typeof preparePhotoCraft.current> = async (
      nodeId,
    ) => {
      closeNodeMenu();
      setEdgeCut(null);
      setReferenceSelection(null);
      await flush();
      const onReturn = () =>
        canvasPasteTargetRef.current?.focus({ preventScroll: true });
      if (!nodeId) return { onReturn };
      const node = nodesRef.current.find(
        (item) => item.id === nodeId && item.type === "photocraft",
      );
      if (!node) throw new Error("PhotoCraft 节点已移除。");
      const documentId = node.data.designDocumentId ?? node.id;
      return {
        onReturn,
        binding: {
          nodeId,
          documentId,
          persisted: !!node.data.designDocumentId,
          projectId: canvas.projectId,
          accessToken,
          title: node.data.label,
          onSaved: async (document, aspectRatio) => {
            if (
              !canvasMounted.current ||
              !nodesRef.current.some((item) => item.id === nodeId)
            )
              throw new Error("PhotoCraft 设计稿已保存，但原画布节点已移除。");
            for (const item of nodesRef.current) {
              if (
                (item.id === nodeId ||
                  item.data.designDocumentId === document.id) &&
                (item.data.sourceRevision ?? 0) <= document.revision
              )
                updateNodeData(item.id, {
                  label: document.title,
                  appId: document.appId,
                  designDocumentId: document.id,
                  sourceRevision: document.revision,
                  previewRevision: document.previewRevision,
                  previewAssetId: document.previewAssetId ?? undefined,
                  aspectRatio,
                });
            }
            await flush();
          },
        },
      };
    };
    preparePhotoCraft.current = prepare;
    return () => {
      if (preparePhotoCraft.current === prepare)
        preparePhotoCraft.current = null;
    };
  }, [
    accessToken,
    canvas.projectId,
    closeNodeMenu,
    flush,
    nodesRef,
    preparePhotoCraft,
    updateNodeData,
  ]);

  const createPhotoCraftNode = useCallback(
    async (at?: XYPosition, file?: File) => {
      if (!canvasMounted.current) return;
      const nodeId = addNode(
        "photocraft",
        at,
        file
          ? {
              label:
                file.name
                  .replace(/\.[^.]+$/, "")
                  .trim()
                  .slice(0, 200) || "未命名图像",
            }
          : undefined,
      );
      if (file && nodeId) await openPhotoCraft?.({ nodeId, file });
      else await flush();
    },
    [addNode, flush, openPhotoCraft],
  );

  const editInPhotoCraft = useCallback(
    (assetId: string, mimeType: string, label: string) => {
      if (!openPhotoCraft) return;
      void (async () => {
        const response = await fetch(localMediaUrl("", assetId), {
          headers: authHeaders(accessToken),
        });
        if (!response.ok) throw new Error("无法读取图片原稿。");
        const blob = await response.blob();
        const extension = {
          "image/jpeg": "jpg",
          "image/webp": "webp",
          "image/png": "png",
        }[mimeType];
        if (!extension)
          throw new Error("PhotoCraft 支持 PNG、JPEG 与 WebP 图片。");
        await createPhotoCraftNode(
          undefined,
          new File([blob], `${label}.${extension}`, { type: mimeType }),
        );
      })().catch((error: unknown) =>
        reportDesignError?.(
          error instanceof Error ? error.message : "无法在 PhotoCraft 中精修。",
        ),
      );
    },
    [accessToken, createPhotoCraftNode, openPhotoCraft, reportDesignError],
  );

  const getCanvasVisibleBounds = useCallback(() => {
    const viewport = getViewport();
    const rect = canvasPasteTargetRef.current?.getBoundingClientRect();
    const measured = rect && rect.width > 0 && rect.height > 0;
    return computeCanvasVisibleBounds(
      viewport,
      measured
        ? rect.width
        : typeof window !== "undefined"
          ? window.innerWidth
          : 0,
      measured
        ? rect.height
        : typeof window !== "undefined"
          ? window.innerHeight
          : 0,
      rightInsetRef.current,
    );
  }, [getViewport]);
  const interactions = useWorkflowCanvasInteractions({
    nodes,
    edges,
    nodesRef,
    edgesRef,
    setEdges,
    onConnect,
    addNode,
    uploadImage,
    imageInputRef,
    canvasPasteTargetRef,
    screenToFlowPosition,
    referenceSelection,
    setReferenceSelection,
    edgeCut,
    setEdgeCut,
    activeTool,
    setActiveTool,
    nodeMenu,
    setNodeMenu,
    closeNodeMenu,
    setImageImportError,
    openPencilOpen,
    exitEdit,
    frameDnd,
  });
  const {
    images,
    selectedImageIds,
    startImageSelection,
    handleCanvasNodeClick,
    dragPoint,
    onToolChange,
    canOpenNodeMenu,
    handleCanvasDoubleClick,
    createNodeFromMenu,
    openToolbarNodeMenu,
    importImage,
    handleCanvasPaste,
    focusCanvasPasteTarget,
    createToolbarNode,
  } = interactions;
  const fitViewOptions = {
    duration: reducedMotion ? 0 : 220,
    padding: {
      top: "64px" as const,
      bottom: "96px" as const,
      left: "32px" as const,
      right: `${rightInset + 32}px` as `${number}px`,
    },
  };
  const contextValue = useMemo<WorkflowCanvasContextValue>(
    () => ({
      accessToken,
      alignSelected,
      arrangeSelected,
      extractVideoFrame,
      runVisualImageEdit,
      ...(agentBusy ? { agentSyncNodeIds } : {}),
      ...(openPhotoCraft ? { editInPhotoCraft } : {}),
      canvas,
      nodesRef: graph.nodesRef,
      edgesRef: graph.edgesRef,
      setEdges: graph.setEdges,
      cancelJob: addonHost.cancelJob,
      imageModels,
      midjourneyConnections,
      videoModels,
      chatModels,
      defaultChatModel,
      openProviderSettings,
      textGeneration,
      availableImages,
      startImageSelection,
      uploadImage,
      uploadAsset,
      persistNow,
      syncRemote,
      actions,
      refreshImageActions,
      openImageTools,
      runImageAction,
      runLayerDecomposition,
      appendImage,
      updateNodeData,
      editingTextNodeId,
      setEditingTextNodeId,
      updateTextNodeContent,
      resolveIncomingImages,
      reorderNodeReferences,
      removeNodeReference,
      reorderNodeTextReferences,
      removeNodeTextReference,
      runNode,
      retrySavedDownload,
      selectOutput,
      addonHost,
      addonCanvasContexts,
      imageConnection: graph.imageConnection,
      isValidConnection,
      composerBoundaryRef,
      overlayBlocked: chatOpen && breakpoint !== "desktop",
      layerFrames: {
        ...frameDnd,
        ensureFresh,
        compositeFailures: failures,
        commit: history.commit,
      },
      previewQuality,
    }),
    [
      accessToken,
      alignSelected,
      arrangeSelected,
      extractVideoFrame,
      runVisualImageEdit,
      agentBusy,
      agentSyncNodeIds,
      editInPhotoCraft,
      openPhotoCraft,
      canvas,
      graph.nodesRef,
      graph.edgesRef,
      graph.setEdges,
      addonHost,
      addonCanvasContexts,
      graph.imageConnection,
      isValidConnection,
      imageModels,
      midjourneyConnections,
      videoModels,
      chatModels,
      defaultChatModel,
      openProviderSettings,
      textGeneration,
      availableImages,
      startImageSelection,
      uploadImage,
      uploadAsset,
      persistNow,
      syncRemote,
      actions,
      refreshImageActions,
      openImageTools,
      runImageAction,
      runLayerDecomposition,
      appendImage,
      updateNodeData,
      editingTextNodeId,
      setEditingTextNodeId,
      updateTextNodeContent,
      resolveIncomingImages,
      reorderNodeReferences,
      removeNodeReference,
      reorderNodeTextReferences,
      removeNodeTextReference,
      runNode,
      retrySavedDownload,
      selectOutput,
      chatOpen,
      breakpoint,
      frameDnd,
      failures,
      ensureFresh,
      history.commit,
      previewQuality,
    ],
  );
  return (
    <WorkflowCanvasContext.Provider value={contextValue}>
      <div
        ref={canvasViewportRef}
        className="relative flex h-full min-h-0 w-full overflow-hidden bg-background"
      >
        <section
          ref={canvasPasteTargetRef}
          aria-label="工作流画布"
          tabIndex={-1}
          onPaste={handleCanvasPaste}
          onDoubleClick={handleCanvasDoubleClick}
          inert={openPencilOpen}
          onKeyDownCapture={(event) => {
            if (
              event.key !== "Enter" ||
              event.repeat ||
              event.nativeEvent.isComposing ||
              !(event.target instanceof Element) ||
              event.target.closest(
                "input, textarea, button, [contenteditable=true], [role=menu]",
              )
            )
              return;
            const selected = nodesRef.current.filter((node) => node.selected);
            const node = selected[0];
            if (
              selected.length !== 1 ||
              !node ||
              !["open-pencil", "photocraft"].includes(node.type)
            )
              return;
            event.preventDefault();
            event.stopPropagation();
            const appId =
              node.type === "photocraft" ? "photocraft" : "open-pencil";
            if (designApps?.isEnabled(appId) === false)
              void designApps.explainDisabled(appId);
            else if (appId === "photocraft")
              void openPhotoCraft?.({ nodeId: node.id });
            else void editor?.openDocument(node.id, node.data.designDocumentId);
          }}
          className="relative min-h-0 min-w-0 flex-1 overflow-hidden outline-none"
        >
          {/* Keep node controls in the canvas layer below the Agent sidebar. */}
          <div
            ref={composerBoundaryRef}
            className="pointer-events-none absolute inset-y-0 left-0 z-[25] overflow-hidden"
            style={{ right: rightInset }}
          />
          <ReactFlow<WorkflowNode, Edge>
            // Measure every handle first so edges to offscreen nodes have valid endpoints.
            onlyRenderVisibleElements={nodesInitialized}
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            edgeTypes={EDGE_TYPES}
            onNodesChange={onNodesChange}
            onNodeDragStart={(_, node) => {
              closeNodeMenu();
              frameDnd.startDrag(node);
              history.commit();
              setNodeDragging(true);
            }}
            onNodeDrag={(event, node, dragged) => {
              frameDnd.highlight(node, dragged.length <= 1, dragPoint(event));
            }}
            onNodeDragStop={(event, node, dragged) => {
              setNodeDragging(false);
              frameDnd.absorb(node, dragged.length <= 1, dragPoint(event));
            }}
            onEdgesChange={onEdgesChange}
            onConnect={onConnect}
            connectOnClick={false}
            connectionRadius={48}
            onNodeClick={handleCanvasNodeClick}
            onNodeContextMenu={(event, node) => {
              if (
                !openPhotoCraft ||
                node.type !== "image-input" ||
                !node.data.assetId ||
                !["image/png", "image/jpeg", "image/webp"].includes(
                  node.data.mimeType ?? "image/png",
                )
              )
                return;
              event.preventDefault();
              closeNodeMenu();
              const bounds =
                canvasPasteTargetRef.current?.getBoundingClientRect();
              if (!bounds) return;
              setPhotoCraftMenu({
                position: {
                  x: event.clientX - bounds.left,
                  y: event.clientY - bounds.top,
                },
                node,
              });
            }}
            onEdgeClick={(event, edge) => {
              if (referenceSelection) return;
              setEdgeCut({
                id: edge.id,
                position: screenToFlowPosition({
                  x: event.clientX,
                  y: event.clientY,
                }),
              });
            }}
            onSelectionStart={() => {
              closeNodeMenu();
              setEdgeCut(null);
            }}
            onPaneClick={focusCanvasPasteTarget}
            {...viewportMotionHandlers}
            onMoveStart={(event, viewport) => {
              closeNodeMenu();
              viewportMotionHandlers.onMoveStart(event, viewport);
            }}
            isValidConnection={isValidConnection}
            deleteKeyCode={openPencilOpen ? null : ["Backspace", "Delete"]}
            onBeforeDelete={async ({ nodes, edges }) => {
              history.commit();
              const frameId = frameDnd.editingFrameId;
              if (!nodes.some(({ id }) => id === frameId)) return true;
              const remaining = nodes.filter(({ id }) => id !== frameId);
              const removedIds = new Set(remaining.map(({ id }) => id));
              return {
                nodes: remaining,
                edges: edges.filter(
                  ({ source, target }) =>
                    (source !== frameId && target !== frameId) ||
                    removedIds.has(source) ||
                    removedIds.has(target),
                ),
              };
            }}
            selectionMode={SelectionMode.Partial}
            multiSelectionKeyCode={MULTI_SELECTION_KEYS}
            defaultViewport={canvas.content.viewport}
            panOnDrag={activeTool === "hand" ? true : [1, 2]}
            selectionOnDrag={activeTool === "selection" && !referenceSelection}
            elementsSelectable={!referenceSelection}
            nodesDraggable={activeTool !== "hand" && !referenceSelection}
            nodesConnectable={activeTool !== "hand" && !referenceSelection}
            fitView={nodes.length === 0}
            zoomOnDoubleClick={false}
            minZoom={0.2}
            maxZoom={2}
            className={`workflow-flow${referenceSelection ? " workflow-flow--picking-reference" : ""}`}
            style={{
              backgroundColor: backgroundColor ?? "var(--background)",
            }}
          >
            <SelectedGenerationComposer
              hideToolbar={Boolean(referenceSelection)}
              nodeDragging={nodeDragging}
            />
            <MultiSelectionCompareBar
              edges={edges}
              hideToolbar={Boolean(referenceSelection)}
              nodeDragging={nodeDragging}
            />
            {edgeCut &&
              edges.some((edge) => edge.id === edgeCut.id && edge.selected) && (
                <WorkflowEdgeDeleteButton
                  id={edgeCut.id}
                  position={edgeCut.position}
                  onDelete={() => setEdgeCut(null)}
                />
              )}
          </ReactFlow>
          {photoCraftMenu && openPhotoCraft && !openPencilOpen && (
            <CanvasNodeMenu
              title="图片操作"
              position={photoCraftMenu.position}
              rightInset={rightInset}
              onClose={closeNodeMenu}
              items={[
                {
                  id: "photocraft-retouch",
                  label: "在 PhotoCraft 中精修",
                  icon: <PhotoCraftIcon size={16} />,
                  onSelect: () => {
                    const { data } = photoCraftMenu.node;
                    closeNodeMenu();
                    if (data.assetId)
                      editInPhotoCraft(
                        data.assetId,
                        data.mimeType ?? "image/png",
                        data.label,
                      );
                  },
                },
              ]}
            />
          )}
          {nodeMenu && canOpenNodeMenu && (
            <CanvasNodeMenu
              position={nodeMenu.position}
              rightInset={rightInset}
              onClose={closeNodeMenu}
              items={[
                {
                  id: "image-generator",
                  label: "图片生成",
                  icon: <Sparkles className="size-4" />,
                  onSelect: () => createNodeFromMenu("image-generator"),
                },
                {
                  id: "video-generator",
                  label: "视频生成",
                  icon: <Video className="size-4" />,
                  onSelect: () => createNodeFromMenu("video-generator"),
                },
                {
                  id: "text",
                  label: "文本",
                  icon: <FileText className="size-4" />,
                  onSelect: () => createNodeFromMenu("text"),
                },
                ...(canCreateOpenPencil || openPhotoCraft
                  ? ([
                      {
                        id: "applications",
                        label: "应用",
                        icon: <Boxes className="size-4" />,
                        children: [
                          ...(canCreateOpenPencil
                            ? [
                                {
                                  id: "open-pencil",
                                  label: "OpenPencil",
                                  icon: <OpenPencilIcon className="size-4" />,
                                  children: [
                                    {
                                      id: "open-pencil-blank",
                                      label: "新建空白设计稿",
                                      onSelect: () => {
                                        closeNodeMenu();
                                        void createDesignNode(
                                          nodeMenu.flowPosition,
                                        );
                                      },
                                    },
                                    {
                                      id: "open-pencil-import",
                                      label: "导入本地 .fig 文件",
                                      onSelect: () => {
                                        importPosition.current =
                                          nodeMenu.flowPosition;
                                        closeNodeMenu();
                                        figInputRef.current?.click();
                                      },
                                    },
                                  ],
                                },
                              ]
                            : []),
                          ...(openPhotoCraft
                            ? [
                                {
                                  id: "photocraft",
                                  label: "PhotoCraft",
                                  icon: <PhotoCraftIcon className="size-4" />,
                                  children: [
                                    {
                                      id: "photocraft-blank",
                                      label: "新建空白画布",
                                      onSelect: () => {
                                        closeNodeMenu();
                                        void createPhotoCraftNode(
                                          nodeMenu.flowPosition,
                                        ).catch((error: unknown) =>
                                          reportDesignError?.(
                                            error instanceof Error
                                              ? error.message
                                              : "无法添加 PhotoCraft 节点。",
                                          ),
                                        );
                                      },
                                    },
                                    {
                                      id: "photocraft-import",
                                      label: "导入图片、.pcraft 或 PSD",
                                      onSelect: () => {
                                        photoCraftImportPosition.current =
                                          nodeMenu.flowPosition;
                                        closeNodeMenu();
                                        photoCraftInput.current?.click();
                                      },
                                    },
                                  ],
                                },
                              ]
                            : []),
                        ],
                      },
                    ] satisfies CanvasNodeMenuItem[])
                  : []),
                ...enabledAddonNodes.map((node) => ({
                  id: node.type,
                  label: node.menuLabel,
                  iconSrc: node.menuIconSrc,
                  onSelect: () => createNodeFromMenu(node.type),
                })),
              ]}
            />
          )}
        </section>
        {referenceSelection && (
          <output
            style={{ left: `calc(50% - ${rightInset / 2}px)` }}
            className="absolute left-1/2 top-3 z-40 flex max-w-[calc(100%-24px)] -translate-x-1/2 items-center gap-3 rounded-lg border border-border bg-card/95 px-3 py-2 text-sm text-foreground shadow-card backdrop-blur"
          >
            <ImageUp size={16} aria-hidden="true" />
            <span className="whitespace-nowrap">图片/视频选择模式</span>
            <button
              type="button"
              onClick={() => setReferenceSelection(null)}
              aria-label="退出"
              title="退出图片/视频选择模式（Esc）"
              className="inline-flex min-h-7 items-center gap-1 rounded-md px-2 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <X size={14} aria-hidden="true" />
              退出
              <kbd className="ml-1 rounded border border-border px-1 py-0.5 text-[10px] font-medium text-muted-foreground">
                Esc
              </kbd>
            </button>
          </output>
        )}
        <WorkflowViewportControls
          followAgent={followAgent}
          onToggleFollowAgent={toggleFollowAgent}
          rightInset={rightInset}
          controlsRef={bottomBarControlsRef}
          backgroundColor={backgroundColor}
          onBackgroundColorChange={setBackgroundColor}
        />
        <WorkflowWorkspaceChrome
          onAgentBusyChange={setAgentBusy}
          addedWebImages={addedWebImages}
          onAddWebImageToCanvas={handleAddWebImageToCanvas}
          props={props}
          actions={{
            undo: history.undo,
            redo: history.redo,
            duplicate: history.duplicate,
            canUndo: history.canUndo,
            canRedo: history.canRedo,
            importImage,
            fitAll: () => void fitView(fitViewOptions),
            save: () => persistNow(true),
            saveState,
            addPreview: () => addNode("image-preview"),
          }}
          chatOpen={effectiveSidebarOpen}
          openPencilVisible={openPencilVisible}
          setChatOpen={setChatOpen}
          onWidthChange={setSidebarWidth}
          onFocusCanvasNode={(id) => {
            const node = graph.nodesRef.current.find((item) => item.id === id);
            if (!node) return false;
            graph.setNodes((items) =>
              items.map((item) => ({ ...item, selected: item.id === id })),
            );
            focusNode(node);
            return true;
          }}
          getCanvasVisibleBounds={getCanvasVisibleBounds}
          images={images}
          selectedImageIds={selectedImageIds}
          flush={flushBeforeLeave}
          beforeSend={async () => {
            await editor?.flushDirtyBeforeSend();
            const replacements = await refreshAll();
            await flush();
            return replacements;
          }}
          syncRemote={syncRemote}
          rightInset={rightInset}
          canvasViewportRef={canvasViewportRef}
          toolbarRef={toolbarRef}
          bottomBarControlsRef={bottomBarControlsRef}
          topLeftChromeRef={topLeftChromeRef}
          overlayBlocked={
            openPencilOpen || (chatOpen && breakpoint !== "desktop")
          }
          canvasSurfaceTheme={resolveCanvasSurfaceTheme(
            backgroundColor,
            resolvedTheme,
          )}
        />
        <CanvasToolbar
          toolbarRef={toolbarRef}
          activeTool={activeTool}
          onToolChange={onToolChange}
          onCreateImage={() => createToolbarNode("image-generator")}
          workflowTools={enabledAddonNodes.map((node) => ({
            type: node.type,
            label: node.menuLabel,
            iconSrc: node.menuIconSrc,
            create: () => createToolbarNode(node.type),
          }))}
          onCreateVideo={() => createToolbarNode("video-generator")}
          onCreateText={() => createToolbarNode("text")}
          onAddNode={openToolbarNodeMenu}
          chatOpen={chatOpen && breakpoint === "desktop"}
          sidebarWidth={sidebarWidth}
        />
        <input
          ref={imageInputRef}
          type="file"
          aria-label="上传画布图片"
          accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml"
          multiple
          className="hidden"
          onChange={(event) => {
            for (const file of Array.from(event.currentTarget.files ?? []))
              importImage(file);
            event.currentTarget.value = "";
          }}
        />
        {openPhotoCraft && (
          <input
            ref={photoCraftInput}
            type="file"
            accept="image/png,image/jpeg,image/webp,.pcraft,.psd"
            aria-label="导入 PhotoCraft 文件"
            className="hidden"
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              const position = photoCraftImportPosition.current;
              event.currentTarget.value = "";
              photoCraftImportPosition.current = null;
              if (file && position)
                void createPhotoCraftNode(position, file).catch(
                  (error: unknown) =>
                    reportDesignError?.(
                      error instanceof Error
                        ? error.message
                        : "PhotoCraft 导入失败。",
                    ),
                );
            }}
          />
        )}
        {canCreateOpenPencil && (
          <input
            ref={figInputRef}
            type="file"
            accept=".fig"
            aria-label="导入本地 .fig 文件"
            className="hidden"
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              const position = importPosition.current;
              event.currentTarget.value = "";
              importPosition.current = null;
              if (file && position) void createDesignNode(position, file);
            }}
          />
        )}
        <CanvasEmptyHint
          empty={nodes.length === 0}
          onOpenChat={() => setChatOpen(true)}
        />
        <WorkflowCanvasStatusAlertPanel
          saveError={saveError}
          editError={graph.editError}
          imageImportError={imageImportError}
          drafts={drafts}
          restoredDraft={restoredDraft}
          undurableDraftId={undurableDraftId}
          onRestoreDraft={restoreDraft}
          onDownloadDraft={downloadConflictDraft}
          onDiscardDraft={discardDraft}
        />
      </div>
      {confirmDialog}
    </WorkflowCanvasContext.Provider>
  );
}

export function WorkflowCanvasView(props: WorkflowCanvasProps) {
  return (
    <ReactFlowProvider>
      <WorkflowCanvasEditor {...props} />
    </ReactFlowProvider>
  );
}
