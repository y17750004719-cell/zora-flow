"use client";
import { resolveCanvasSurfaceTheme } from "@/components/agent-bot-avatar";
import { CanvasEmptyHint } from "@/components/canvas-empty-hint";
import { CanvasNodeMenu } from "@/components/canvas/canvas-node-menu";
import {
  type CanvasTool,
  CanvasToolbar,
} from "@/components/canvas/canvas-toolbar";
import {
  type AddWebImageToCanvas,
  webImageCanvasKey,
} from "@/components/chat/chat-canvas-actions-context";
import { useToast } from "@/components/toast";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import { useBreakpoint } from "@/hooks/use-breakpoint";
import { SIDEBAR_MAX } from "@/hooks/use-sidebar-resize";
import { sanitizeErrorMessage } from "@/lib/error-message";
import { imageDownloadFilename } from "@/lib/image-download-filename";
import { retryMidjourneyDownload } from "@/lib/midjourney-api";
import {
  cancelJob as cancelBackgroundJob,
  persistWebImage,
} from "@/lib/server-api";
import {
  addonNodes,
  getNodeDescriptor,
  useDiscoveredCanvasContexts,
} from "@/providers/addon-nodes";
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
  computeLayerCompositionSignature,
  connectedWorkflowTexts,
  isLayerDecompositionOnlyModel,
} from "@zora/shared";
import { connectedWorkflowImages } from "@zora/shared";
import { useReducedMotion } from "framer-motion";
import { FileText, ImageUp, Sparkles, Video, X } from "lucide-react";
import { useTheme } from "next-themes";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useEdgeBoxSelection } from "./hooks/use-edge-box-selection";
import { useImageAction } from "./hooks/use-image-action";
import { useJobPolling } from "./hooks/use-job-polling";
import { useNodeExecution } from "./hooks/use-node-execution";
import { useTextGeneration } from "./hooks/use-text-generation";
import {
  connectWorkflowImageReference,
  useWorkflowGraph,
} from "./hooks/use-workflow-graph";
import { useWorkflowHistory } from "./hooks/use-workflow-history";
import { useWorkflowMedia } from "./hooks/use-workflow-media";
import { useWorkflowPersistence } from "./hooks/use-workflow-persistence";
import { useWorkflowRecovery } from "./hooks/use-workflow-recovery";
import {
  MAX_WORKFLOW_IMAGE_FILE_SIZE,
  useWorkflowUpload,
} from "./hooks/use-workflow-upload";
import { useWorkflowViewportMotion } from "./hooks/use-workflow-viewport-motion";
import { useLayerDecomposition } from "./layer-frame/use-layer-decomposition";
import { useLayerFrameComposite } from "./layer-frame/use-layer-frame-composite";
import { useLayerFrameDnd } from "./layer-frame/use-layer-frame-dnd";
import { MultiSelectionCompareBar } from "./nodes/multi-selection-compare-bar";
import type {
  WorkflowCanvasContextValue,
  WorkflowCanvasProps,
  WorkflowNode,
  WorkflowNodeType,
} from "./types";
import {
  getWorkflowImageItems,
  selectedWorkflowImageIds,
} from "./utils/canvas-images";
import { downloadConflictDraft } from "./utils/conflict-drafts";
import { hasOpenDialog } from "./utils/dialog-shortcuts";
import { SelectedGenerationComposer, nodeTypes } from "./utils/node-registry";
import { createPreviewQualityController } from "./utils/preview-quality";
import { computeCanvasVisibleBounds } from "./utils/visible-bounds";
import { WorkflowCanvasContext } from "./workflow-context";
import { WorkflowEdgeDeleteButton, WorkflowFlowEdge } from "./workflow-edge";
import { WorkflowViewportControls } from "./workflow-viewport-controls";
import { WorkflowWorkspaceChrome } from "./workflow-workspace-chrome";

const EDGE_TYPES = { default: WorkflowFlowEdge };
const MULTI_SELECTION_KEYS = ["Shift", "Meta", "Control"];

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
  const closeNodeMenu = useCallback(() => setNodeMenu(null), []);
  const imageInputRef = useRef<HTMLInputElement>(null);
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
  const rightInset = breakpoint === "desktop" && chatOpen ? sidebarWidth : 0;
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
  const { focusNode, ...viewportMotionHandlers } = useWorkflowViewportMotion(
    canvasPasteTargetRef,
    reducedMotion,
    (viewport) => {
      setViewport(viewport);
      previewQuality.settle();
    },
    () => previewQuality.start(),
    rightInset,
  );
  const onAgentNodesAdded = useCallback(
    (added: WorkflowNode[]) => {
      const latest = added.at(-1);
      if (latest) focusNode(latest);
    },
    [focusNode],
  );
  useEdgeBoxSelection(graph.setEdges);
  const history = useWorkflowHistory(graph);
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
  const {
    persistNow,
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
    props,
    graph,
    history.acceptExternal,
    history.layerHistoryAssetIds,
    onAgentNodesAdded,
  );

  const { selectOutput } = useWorkflowMedia(graph);
  const { uploadImage, uploadAsset, appendImage, insertPersistedImageNode } =
    useWorkflowUpload(props, graph, history.commit, rightInset);
  const runImageActionBase = useImageAction(
    { ...props, syncRemote },
    graph,
    actions,
    appendImage,
    persistNow,
  );
  const webImageRequests = useRef(new Map<string, Promise<void>>());
  const webImageNodes = useRef(new Map<string, string>());
  const unsavedWebImageNodeIds = useRef(new Set<string>());
  const [addedWebImages, setAddedWebImages] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  useEffect(() => {
    const tracked = webImageNodes.current;
    const present = new Set(nodes.map((node) => node.id));
    const next = new Set<string>();
    for (const [key, id] of tracked) {
      if (present.has(id)) next.add(key);
    }
    setAddedWebImages((previous) =>
      previous.size === next.size && [...previous].every((key) => next.has(key))
        ? previous
        : next,
    );
  }, [nodes]);
  const handleAddWebImageToCanvas = useCallback<AddWebImageToCanvas>(
    (image) => {
      const key = webImageCanvasKey(image);
      const existing = webImageRequests.current.get(key);
      if (existing) return existing;
      const request = (async () => {
        try {
          const existingId = webImageNodes.current.get(key);
          let node = graph.nodesRef.current.find(
            (item) => item.id === existingId,
          );
          let usedFallback = false;
          if (!node) {
            if (graph.nodesRef.current.length >= 500)
              throw new Error("画布最多容纳 500 个节点。");
            const saved = await persistWebImage(accessToken, {
              proxyToken: image.proxyToken,
              projectId: canvas.projectId,
              canvasId: canvas.id,
              title: image.title,
            });
            usedFallback = saved.fallback === "thumbnail";
            node = insertPersistedImageNode({
              assetId: saved.asset.id,
              mimeType: saved.mimeType,
              width: saved.width,
              height: saved.height,
              label: image.title || "参考图",
              fileName: imageDownloadFilename(
                image.title || "参考图",
                saved.mimeType,
              ),
            });
            // Retain the inserted node on a save failure so retrying cannot insert a duplicate.
            webImageNodes.current.set(key, node.id);
            unsavedWebImageNodeIds.current.add(node.id);
          }
          focusNode(node);
          if (!unsavedWebImageNodeIds.current.has(node.id)) {
            toast?.("已在画布中，已为你定位", "info");
            return;
          }
          await persistNow();
          unsavedWebImageNodeIds.current.delete(node.id);
          toast?.(
            usedFallback ? "原图源站受限，已将预览图加入画布" : "已加入画布",
            usedFallback ? "info" : "success",
          );
        } catch (error) {
          const message = sanitizeErrorMessage(error, "加入画布失败，请重试。");
          console.warn("Adding web reference image to canvas failed", {
            canvasId: canvas.id,
            error: message,
          });
          toast?.(message, "error");
          throw error;
        }
      })();
      webImageRequests.current.set(key, request);
      void request
        .finally(() => webImageRequests.current.delete(key))
        .catch(() => undefined);
      return request;
    },
    [
      accessToken,
      canvas.projectId,
      canvas.id,
      graph.nodesRef,
      insertPersistedImageNode,
      focusNode,
      persistNow,
      toast,
    ],
  );
  const activeRedownloadsRef = useRef(new Set<string>());
  const retrySavedDownload = useCallback(
    async (nodeId: string) => {
      const node = graph.nodesRef.current.find((item) => item.id === nodeId);
      const recoveryId = node?.data.recoverableDownloadJobId;
      if (
        !recoveryId ||
        node.data.jobId ||
        node.data.status === "queued" ||
        node.data.status === "running" ||
        activeRedownloadsRef.current.has(nodeId)
      )
        return;
      activeRedownloadsRef.current.add(nodeId);
      try {
        const { job } = await retryMidjourneyDownload(accessToken, recoveryId, {
          canvasId: canvas.id,
          nodeId,
        });
        updateNodeData(nodeId, {
          jobId: job.id,
          status: job.status === "running" ? "running" : "queued",
          mjProgress: "下载中",
          recoverableDownloadJobId: undefined,
          uncertainJobId: undefined,
          error: undefined,
        });
        try {
          await persistNow();
        } catch (error) {
          toast?.(
            sanitizeErrorMessage(error, "重新下载已启动，但保存画布失败。"),
            "error",
          );
        }
      } catch (error) {
        updateNodeData(nodeId, {
          status: "failed",
          jobId: undefined,
          mjProgress: undefined,
          error: sanitizeErrorMessage(
            error,
            "无法重新下载图片，请检查连接的出站代理设置。",
          ),
        });
      } finally {
        activeRedownloadsRef.current.delete(nodeId);
      }
    },
    [accessToken, canvas.id, graph.nodesRef, persistNow, toast, updateNodeData],
  );

  const runWithUncertainConfirmation = useCallback(
    async (nodeId: string, run: () => Promise<void>) => {
      const node = graph.nodesRef.current.find((item) => item.id === nodeId);
      const uncertainJobId = node?.data.uncertainJobId;
      const recoverableDownloadJobId = node?.data.recoverableDownloadJobId;
      const previousError = node?.data.error;
      if (activeRedownloadsRef.current.has(nodeId)) return;
      if (recoverableDownloadJobId) {
        activeRedownloadsRef.current.add(nodeId);
        try {
          if (
            !(await confirm({
              title: "已有已生成的图片",
              description:
                "该任务已在供应商侧出图，只是本地下载未完成。放弃旧图并重新生成会发起新任务并可能再次扣费，建议优先使用「重新下载图片（不扣费）」。",
              confirmLabel: "放弃旧图并重新生成",
              destructive: true,
            }))
          )
            return;
          updateNodeData(nodeId, { recoverableDownloadJobId: undefined });
          try {
            await persistNow();
          } catch {
            updateNodeData(nodeId, {
              recoverableDownloadJobId,
              error: previousError ?? "保存画布状态失败，原图仍可重新下载。",
            });
            return;
          }
          try {
            await run();
          } finally {
            const current = graph.nodesRef.current.find(
              (item) => item.id === nodeId,
            );
            if (current?.data.status === "failed" && !current.data.jobId) {
              updateNodeData(nodeId, {
                recoverableDownloadJobId,
                mjRunKey: undefined,
              });
              try {
                await persistNow();
              } catch (error) {
                toast?.(
                  sanitizeErrorMessage(
                    error,
                    "原图仍可重新下载，但保存画布失败。",
                  ),
                  "error",
                );
              }
            }
          }
        } finally {
          activeRedownloadsRef.current.delete(nodeId);
        }
        return;
      }
      if (uncertainJobId) {
        const confirmed = await confirm({
          title: "供应商回执未知",
          description:
            "原任务可能已提交并扣费。确认忽略待核对状态并重新生成后，可能再次扣费。",
          confirmLabel: "确认重新生成",
          destructive: true,
        });
        if (!confirmed) return;
        updateNodeData(nodeId, { uncertainJobId: undefined });
        try {
          await persistNow();
        } catch {
          updateNodeData(nodeId, {
            uncertainJobId,
            error:
              previousError ?? "保存画布状态失败，原任务仍待核对，请稍后再试。",
          });
          return;
        }
      }
      try {
        await run();
      } finally {
        const current = graph.nodesRef.current.find(
          (item) => item.id === nodeId,
        );
        if (
          uncertainJobId &&
          current &&
          !current.data.jobId &&
          !current.data.uncertainJobId &&
          current.data.status === "failed"
        ) {
          updateNodeData(nodeId, {
            uncertainJobId,
            error: `新的提交回执也无法确认。${current.data.error ?? "原任务仍待核对，请避免直接重试。"}`,
          });
          await persistNow().catch(() => undefined);
        }
      }
    },
    [confirm, graph.nodesRef, persistNow, toast, updateNodeData],
  );
  const runImageAction = useCallback<
    NonNullable<WorkflowCanvasContextValue["runImageAction"]>
  >(
    async (action, retryId, options) => {
      if (retryId)
        return runWithUncertainConfirmation(retryId, () =>
          runImageActionBase(action, retryId, options),
        );
      await runImageActionBase(action, retryId, options);
    },
    [runWithUncertainConfirmation, runImageActionBase],
  );
  const runLayerDecomposition = useLayerDecomposition(runImageAction);
  const runNodeRef = useRef<(nodeId: string) => void | Promise<void>>(() => {});
  const addonHost = useMemo(
    () => ({
      accessToken,
      canvas: { id: canvas.id, projectId: canvas.projectId },
      nodesRef: graph.nodesRef,
      edgesRef: graph.edgesRef,
      setEdges: graph.setEdges,
      updateNodeData: (nodeId: string, patch: Record<string, unknown>) =>
        updateNodeData(nodeId, patch),
      cancelJob: async (jobId: string) => {
        await cancelBackgroundJob(accessToken, jobId);
      },
      availableImages,
      runNode: (nodeId: string) => runNodeRef.current(nodeId),
      selectOutput: (nodeId: string, outputId: string) => {
        void selectOutput(nodeId, outputId);
      },
      persistNow,
      sanitizeErrorMessage,
      resolveIncomingValues: (nodeId: string, allowMissing = false) => {
        const values = connectedWorkflowImages(
          graph.nodesRef.current,
          graph.edgesRef.current,
          nodeId,
          allowMissing,
        );
        const edgesById = new Map(
          graph.edgesRef.current.map((edge) => [edge.id, edge]),
        );
        for (const reference of connectedWorkflowTexts(
          graph.nodesRef.current,
          graph.edgesRef.current,
          nodeId,
        )) {
          const port = edgesById.get(reference.edgeId)?.targetHandle;
          if (port) values[port] = reference.text;
        }
        return values;
      },
    }),
    [
      accessToken,
      canvas.id,
      canvas.projectId,
      graph.nodesRef,
      graph.edgesRef,
      graph.setEdges,
      updateNodeData,
      availableImages,
      selectOutput,
      persistNow,
    ],
  );
  const addonCanvasContexts = useDiscoveredCanvasContexts(addonHost);
  const enabledAddonNodes = addonNodes.filter((node) => {
    const context = addonCanvasContexts[node.manifest.id];
    return !node.isEnabled || node.isEnabled(context);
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
  const { fitView, getViewport, screenToFlowPosition } = useReactFlow<
    WorkflowNode,
    Edge
  >();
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
  const images = useMemo(() => getWorkflowImageItems(nodes), [nodes]);
  const selectedImageIds = useMemo(
    () => selectedWorkflowImageIds(nodes, edges),
    [nodes, edges],
  );
  const startImageSelection = useCallback((nodeId: string, portId?: string) => {
    setReferenceSelection({ nodeId, portId });
  }, []);
  const handleCanvasNodeClick = useCallback(
    (_event: React.MouseEvent, clickedNode: WorkflowNode) => {
      setEdgeCut(null);
      if (!referenceSelection) return;
      const sourceNode =
        clickedNode.type === "image-preview"
          ? nodes.find(
              (node) =>
                node.id ===
                edges.find((edge) => edge.target === clickedNode.id)?.source,
            )
          : clickedNode;
      if (!sourceNode) return;
      const produces = getNodeDescriptor(sourceNode.type)?.produces;
      const hasImage =
        sourceNode.type === "image-input"
          ? typeof sourceNode.data.assetId === "string"
          : sourceNode.type === "layer-frame"
            ? computeLayerCompositionSignature(sourceNode.data) !== "empty"
            : (produces === "image" || produces === "both") &&
              sourceNode.data.outputs?.some(
                (output) =>
                  output.id === sourceNode.data.currentOutputId &&
                  output.mimeType.startsWith("image/"),
              );
      if (!hasImage) return;
      if (referenceSelection.portId) {
        const next = connectWorkflowImageReference(
          nodesRef.current,
          edgesRef.current,
          sourceNode.id,
          referenceSelection.nodeId,
          referenceSelection.portId,
        );
        if (!next) return;
        edgesRef.current = next;
        setEdges(next);
        setReferenceSelection(null);
        return;
      }
      onConnect({
        source: sourceNode.id,
        target: referenceSelection.nodeId,
        sourceHandle: "image",
        targetHandle:
          nodesRef.current.find((node) => node.id === referenceSelection.nodeId)
            ?.type === "text"
            ? "input"
            : "image",
      });
    },
    [referenceSelection, nodes, edges, nodesRef, edgesRef, setEdges, onConnect],
  );
  useEffect(() => {
    if (
      edgeCut &&
      !edges.some((edge) => edge.id === edgeCut.id && edge.selected)
    )
      setEdgeCut(null);
  }, [edgeCut, edges]);
  useEffect(() => {
    if (
      referenceSelection &&
      !nodes.some((node) => node.id === referenceSelection.nodeId)
    )
      setReferenceSelection(null);
  }, [referenceSelection, nodes]);
  const dragPoint = (event: MouseEvent | TouchEvent) => {
    const pointer = "changedTouches" in event ? event.changedTouches[0] : event;
    return (
      pointer &&
      screenToFlowPosition(
        { x: pointer.clientX, y: pointer.clientY },
        { snapToGrid: false },
      )
    );
  };
  const onToolChange = useCallback(
    (tool: CanvasTool) => {
      closeNodeMenu();
      if (tool === "image") {
        imageInputRef.current?.click();
        setActiveTool("selection");
      } else setActiveTool(tool);
    },
    [closeNodeMenu],
  );
  const canOpenNodeMenu =
    !referenceSelection && !frameDnd.editingFrameId && activeTool !== "hand";
  useEffect(() => {
    if (!canOpenNodeMenu) closeNodeMenu();
  }, [canOpenNodeMenu, closeNodeMenu]);
  const handleCanvasDoubleClick = (event: React.MouseEvent<HTMLElement>) => {
    const { target, clientX, clientY } = event;
    if (
      !canOpenNodeMenu ||
      !(target instanceof Element) ||
      !target.closest(".react-flow__pane") ||
      target.closest(
        ".react-flow__node, .react-flow__edge, .react-flow__handle, .react-flow__panel, [data-generator-composer], [role=toolbar], [role=menu]",
      )
    )
      return;
    const bounds = event.currentTarget.getBoundingClientRect();
    setNodeMenu({
      position: { x: clientX - bounds.left, y: clientY - bounds.top },
      flowPosition: screenToFlowPosition({ x: clientX, y: clientY }),
    });
  };
  const createNodeFromMenu = (type: WorkflowNodeType) => {
    if (!nodeMenu) return;
    addNode(type, nodeMenu.flowPosition);
    setActiveTool("selection");
    closeNodeMenu();
  };
  useEffect(() => {
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      const target = event.target instanceof Element ? event.target : null;
      if (hasOpenDialog(target) || target?.closest("[data-canvas-node-menu]"))
        return;
      if (referenceSelection || edgeCut) {
        setReferenceSelection(null);
        setEdgeCut(null);
        return;
      }
      const editable =
        'input, textarea, select, [contenteditable]:not([contenteditable="false"])';
      if (
        target?.closest(editable) ||
        document.activeElement?.closest(editable)
      )
        return;
      exitEdit();
    };
    window.addEventListener("keydown", handleEscape, true);
    return () => window.removeEventListener("keydown", handleEscape, true);
  }, [exitEdit, referenceSelection, edgeCut]);
  useEffect(() => {
    const handleToolKey = (event: KeyboardEvent) => {
      if (
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        hasOpenDialog(event.target) ||
        (event.target instanceof Element &&
          event.target.closest(
            "input, textarea, select, [contenteditable=true]",
          ))
      )
        return;
      if (
        event.key.toLowerCase() === "t" &&
        !event.isComposing &&
        event.keyCode !== 229 &&
        !event.repeat &&
        !referenceSelection &&
        !frameDnd.editingFrameId
      ) {
        event.preventDefault();
        addNode("text");
        onToolChange("selection");
        return;
      }
      const tool =
        event.key.toLowerCase() === "h"
          ? "hand"
          : event.key.toLowerCase() === "v"
            ? "selection"
            : event.key === "9"
              ? "image"
              : null;
      if (tool) {
        event.preventDefault();
        onToolChange(tool);
      }
    };
    window.addEventListener("keydown", handleToolKey);
    return () => window.removeEventListener("keydown", handleToolKey);
  }, [onToolChange, addNode, referenceSelection, frameDnd.editingFrameId]);
  const importImage = useCallback(
    (file: File) => {
      if (!file.type.startsWith("image/")) {
        setImageImportError("请选择图片文件。");
        return;
      }
      if (file.size === 0) {
        setImageImportError("图片文件无效。");
        return;
      }
      if (file.size > MAX_WORKFLOW_IMAGE_FILE_SIZE) {
        setImageImportError("图片不能超过 10 MB。");
        return;
      }
      setImageImportError(null);
      const nodeId = addNode("image-input");
      if (nodeId) void uploadImage(nodeId, file);
    },
    [addNode, uploadImage],
  );
  const handleCanvasPaste = useCallback(
    (event: React.ClipboardEvent<HTMLElement>) => {
      const target = event.target;
      if (
        !(target instanceof Element) ||
        target.closest(
          'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="dialog"], [role="menu"], [role="menuitem"], [role="listbox"], [data-generator-composer]',
        )
      )
        return;

      const itemFiles = Array.from(event.clipboardData.items)
        .filter(
          (item) => item.kind === "file" && item.type.startsWith("image/"),
        )
        .map((item) => item.getAsFile())
        .filter((file): file is File => file !== null);
      const files =
        itemFiles.length > 0
          ? itemFiles
          : Array.from(event.clipboardData.files).filter((file) =>
              file.type.startsWith("image/"),
            );
      if (files.length === 0) return;

      event.preventDefault();
      for (const file of files) importImage(file);
    },
    [importImage],
  );
  const focusCanvasPasteTarget = useCallback(() => {
    setEdgeCut(null);
    canvasPasteTargetRef.current?.focus({ preventScroll: true });
  }, []);
  const fitViewOptions = {
    duration: reducedMotion ? 0 : 220,
    padding: {
      top: "64px" as const,
      bottom: "96px" as const,
      left: "32px" as const,
      right: `${rightInset + 32}px` as `${number}px`,
    },
  };
  const createToolbarNode = (type: Parameters<typeof addNode>[0]) => {
    addNode(type);
    setActiveTool("selection");
  };

  const contextValue = useMemo<WorkflowCanvasContextValue>(
    () => ({
      accessToken,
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
            deleteKeyCode={["Backspace", "Delete"]}
            onBeforeDelete={async ({ nodes, edges }) => {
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
          rightInset={rightInset}
          controlsRef={bottomBarControlsRef}
          backgroundColor={backgroundColor}
          onBackgroundColorChange={setBackgroundColor}
        />
        <WorkflowWorkspaceChrome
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
          chatOpen={chatOpen}
          setChatOpen={setChatOpen}
          onWidthChange={setSidebarWidth}
          getCanvasVisibleBounds={getCanvasVisibleBounds}
          images={images}
          selectedImageIds={selectedImageIds}
          flush={flush}
          beforeSend={async () => {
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
          overlayBlocked={chatOpen && breakpoint !== "desktop"}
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
        <CanvasEmptyHint
          empty={nodes.length === 0}
          onOpenChat={() => setChatOpen(true)}
        />
        {(saveError ||
          graph.editError ||
          imageImportError ||
          drafts.length > 0 ||
          restoredDraft) && (
          <div className="absolute left-3 top-14 z-20 max-w-sm rounded-xl border border-destructive bg-card p-3 text-xs">
            {(saveError || graph.editError || imageImportError) && (
              <p role="alert" className="text-destructive">
                {saveError || graph.editError || imageImportError}
              </p>
            )}
            {restoredDraft && (
              <output className="block">已恢复到编辑区，等待保存画布。</output>
            )}
            {drafts.length > 0 && (
              <section aria-label="画布冲突草稿" className="mt-2 space-y-2">
                <p>草稿只引用仍可访问的素材。</p>
                {drafts.map((draft) => (
                  <div key={draft.id} className="space-y-1">
                    <p>
                      {new Date(draft.createdAt).toLocaleString()} · 版本{" "}
                      {draft.baseVersion}
                    </p>
                    {draft.id === undurableDraftId && (
                      <p>浏览器无法保存此草稿，请下载后再离开。</p>
                    )}
                    <div className="flex gap-3 underline">
                      <button
                        type="button"
                        onClick={() =>
                          void restoreDraft(draft).catch(() => undefined)
                        }
                      >
                        恢复草稿
                      </button>
                      <button
                        type="button"
                        onClick={() => downloadConflictDraft(draft)}
                      >
                        下载草稿
                      </button>
                      <button
                        type="button"
                        onClick={() => discardDraft(draft.id)}
                      >
                        丢弃草稿
                      </button>
                    </div>
                  </div>
                ))}
              </section>
            )}
          </div>
        )}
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
