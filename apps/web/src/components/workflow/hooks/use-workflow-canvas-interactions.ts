"use client";
import type { CanvasTool } from "@/components/canvas/canvas-toolbar";
import { getNodeDescriptor } from "@/providers/addon-nodes";
import { computeLayerCompositionSignature } from "@zora/shared";
import { useCallback, useEffect, useMemo } from "react";
import type { WorkflowNode, WorkflowNodeType } from "../types";
import {
  getWorkflowImageItems,
  selectedWorkflowImageIds,
} from "../utils/canvas-images";
import { hasOpenDialog } from "../utils/dialog-shortcuts";
import { connectWorkflowImageReference } from "./use-workflow-graph";
import { MAX_WORKFLOW_IMAGE_FILE_SIZE } from "./use-workflow-upload";
export function useWorkflowCanvasInteractions({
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
  exitEdit,
  frameDnd,
  openPencilOpen,
}: {
  nodes: WorkflowNode[];
  edges: import("@xyflow/react").Edge[];
  nodesRef: React.MutableRefObject<WorkflowNode[]>;
  edgesRef: React.MutableRefObject<import("@xyflow/react").Edge[]>;
  setEdges: (edges: import("@xyflow/react").Edge[]) => void;
  onConnect: (connection: import("@xyflow/react").Connection) => void;
  addNode: (
    type: WorkflowNodeType,
    position?: { x: number; y: number },
  ) => string | null;
  uploadImage: (nodeId: string, file: File) => void;
  imageInputRef: React.RefObject<HTMLInputElement | null>;
  canvasPasteTargetRef: React.RefObject<HTMLElement | null>;
  screenToFlowPosition: (
    position: { x: number; y: number },
    options?: { snapToGrid?: boolean },
  ) => { x: number; y: number };
  referenceSelection: { nodeId: string; portId?: string | undefined } | null;
  setReferenceSelection: (
    value: { nodeId: string; portId?: string | undefined } | null,
  ) => void;
  edgeCut: { id: string; position: { x: number; y: number } } | null;
  setEdgeCut: (
    value: { id: string; position: { x: number; y: number } } | null,
  ) => void;
  activeTool: Exclude<CanvasTool, "image">;
  setActiveTool: (value: Exclude<CanvasTool, "image">) => void;
  nodeMenu: {
    position: { x: number; y: number };
    flowPosition: { x: number; y: number };
  } | null;
  setNodeMenu: (
    value: {
      position: { x: number; y: number };
      flowPosition: { x: number; y: number };
    } | null,
  ) => void;
  closeNodeMenu: () => void;
  setImageImportError: (message: string | null) => void;
  exitEdit: () => void;
  frameDnd: { editingFrameId?: string | null };
  openPencilOpen: boolean;
}) {
  const images = useMemo(() => getWorkflowImageItems(nodes), [nodes]);
  const selectedImageIds = useMemo(
    () => selectedWorkflowImageIds(nodes, edges),
    [nodes, edges],
  );
  const startImageSelection = useCallback(
    (nodeId: string, portId?: string) => {
      setReferenceSelection({ nodeId, portId });
    },
    [setReferenceSelection],
  );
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
    [
      referenceSelection,
      nodes,
      edges,
      nodesRef,
      edgesRef,
      setEdges,
      onConnect,
      setEdgeCut,
      setReferenceSelection,
    ],
  );
  useEffect(() => {
    if (
      edgeCut &&
      !edges.some((edge) => edge.id === edgeCut.id && edge.selected)
    )
      setEdgeCut(null);
  }, [edgeCut, edges, setEdgeCut]);
  useEffect(() => {
    if (
      referenceSelection &&
      !nodes.some((node) => node.id === referenceSelection.nodeId)
    )
      setReferenceSelection(null);
  }, [referenceSelection, nodes, setReferenceSelection]);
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
    [closeNodeMenu, imageInputRef, setActiveTool],
  );
  const canOpenNodeMenu =
    !openPencilOpen &&
    !referenceSelection &&
    !frameDnd.editingFrameId &&
    activeTool !== "hand";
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
  const openToolbarNodeMenu = (event: React.MouseEvent<HTMLButtonElement>) => {
    if (openPencilOpen || referenceSelection || frameDnd.editingFrameId) return;
    if (nodeMenu) {
      closeNodeMenu();
      return;
    }
    const bounds = canvasPasteTargetRef.current?.getBoundingClientRect();
    if (!bounds) return;
    const trigger = event.currentTarget.getBoundingClientRect();
    setActiveTool("selection");
    setNodeMenu({
      position: {
        x: trigger.left - bounds.left,
        y: trigger.top - bounds.top - 190,
      },
      flowPosition: screenToFlowPosition({
        x: trigger.left,
        y: bounds.top + bounds.height / 2,
      }),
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
  }, [
    exitEdit,
    referenceSelection,
    edgeCut,
    setReferenceSelection,
    setEdgeCut,
  ]);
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
    [addNode, uploadImage, setImageImportError],
  );
  const handleCanvasPaste = useCallback(
    (event: React.ClipboardEvent<HTMLElement>) => {
      if (openPencilOpen) return;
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
    [importImage, openPencilOpen],
  );
  const focusCanvasPasteTarget = useCallback(() => {
    setEdgeCut(null);
    canvasPasteTargetRef.current?.focus({ preventScroll: true });
  }, [setEdgeCut, canvasPasteTargetRef]);
  const createToolbarNode = (type: Parameters<typeof addNode>[0]) => {
    addNode(type);
    setActiveTool("selection");
  };

  return {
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
  };
}
