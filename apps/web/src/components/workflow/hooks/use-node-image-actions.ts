"use client";

import { useToast } from "@/components/toast";
import { sanitizeErrorMessage } from "@/lib/error-message";
import { addonNodes } from "@/providers/addon-nodes";
import { imageActionAdapters } from "@/providers/addons";
import { type InternalNode, useStore, useViewport } from "@xyflow/react";
import type { ImageActionSource } from "@zora/addon-sdk";
import {
  imageEraseBindingSchema,
  imageToolModelBindingFor,
  isMidjourneyModelId,
  upscaleResolutionSupport,
  workflowMidjourneyOutput,
} from "@zora/shared";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ensurePersistedLayerFrame } from "../layer-frame/use-layer-frame-composite";
import { generationFrameSize } from "../nodes/generation-node";
import { pngFile } from "../nodes/image-region-editor";
import { workflowToolbarAnchorTop } from "../nodes/workflow-node-label";
import type { PreparedImageAction, WorkflowNode } from "../types";
import { workflowInputMimeType } from "../utils/canvas-images";
import type { ImageAction } from "../utils/image-action";
import { resolveNodeCompareSource } from "../utils/image-compare";
import { getWorkflowNodeBlockingState } from "../utils/node-blocking";
import { usePreparedImageActionSource } from "../utils/prepared-image-action-source";
import { useSelectionTools } from "../utils/selection-tools";
import { stableKey } from "../utils/sync";
import { useLastUpscaleResolution } from "../utils/upscale-resolution";
import { useWorkflowCanvas } from "../workflow-context";

const generationAddonTypes = new Set(
  addonNodes
    .filter((addon) => addon.canvasFrame === "generation")
    .map((addon) => addon.type),
);

export type UpscalePanelState = {
  assetId: string;
  source: ImageActionSource;
  prepared: PreparedImageAction;
  nodeId: string;
  error?: string;
};
export type VisualToolMode = {
  kind: "markers" | "relight" | "multiangle";
  assetId: string;
};
export type RegionEditState = {
  operation: Exclude<ImageAction, "decompose" | "upscale">;
  assetId: string;
};
export type OverlaySettingsState = {
  entry: "layout" | ImageAction;
  trigger: HTMLElement;
  open: boolean;
};

export function useNodeImageActions(
  node: InternalNode<WorkflowNode>,
  hideToolbar: boolean,
  dragging: boolean,
) {
  const workflow = useWorkflowCanvas();
  const {
    accessToken,
    actions,
    refreshImageActions,
    imageModels,
    openImageTools,
    runImageAction,
    composerBoundaryRef,
    imageConnection,
    uploadAsset,
    nodesRef,
    edgesRef,
    persistNow,
    layerFrames,
    resolveIncomingImages,
    selectOutput,
  } = workflow;
  const [settings, setSettings] = useState<OverlaySettingsState>();
  const [decompositionAssetId, setDecompositionAssetId] = useState<string>();
  const [upscalePanelState, setUpscalePanel] = useState<UpscalePanelState>();
  const upscalePanel =
    upscalePanelState?.nodeId === node.id ? upscalePanelState : undefined;
  const { lastResolution, saveLastResolution } = useLastUpscaleResolution();
  const [editor, setEditor] = useState<{ assetId: string }>();
  const [visualToolState, setVisualToolState] = useState<
    VisualToolMode & { nodeId: string; selectionAssetId: string | undefined }
  >();
  const [mjMenuOpen, setMjMenuOpen] = useState(false);
  const [comparison, setComparison] = useState<
    | import("@/components/chat/image-compare-lightbox").ImageComparePair
    | undefined
  >();
  const [regionEdit, setRegionEdit] = useState<RegionEditState>();
  const [actionError, setActionError] = useState("");
  const [failedAction, setFailedAction] = useState<ImageAction>();
  const [preparingAction, setPreparingAction] = useState<ImageAction | null>(
    null,
  );
  const busy = useRef(false);
  const nodeBlock = getWorkflowNodeBlockingState(
    node.data,
    imageConnection?.nodeId === node.id,
  );
  const activeImageActionKey = useStore((state) =>
    (state.nodes as WorkflowNode[])
      .filter(
        (candidate) =>
          candidate.data.imageAction?.sourceNodeId === node.id &&
          (candidate.data.status === "queued" ||
            candidate.data.status === "running"),
      )
      .map((candidate) => candidate.data.imageAction?.kind)
      .filter((kind): kind is ImageAction => Boolean(kind))
      .sort()
      .join(","),
  );
  const activeImageActions = new Set<ImageAction>(
    activeImageActionKey
      ? (activeImageActionKey.split(",") as ImageAction[])
      : [],
  );
  const [portalTarget, setPortalTarget] = useState<HTMLDivElement | null>(null);
  const openSettings = (
    entry: "layout" | ImageAction,
    trigger?: HTMLElement,
  ) => {
    const anchor = trigger ?? portalTarget;
    if (anchor) setSettings({ entry, trigger: anchor, open: true });
  };
  const { preference, setPreference } = useSelectionTools();
  useLayoutEffect(() => {
    setPortalTarget(composerBoundaryRef?.current ?? null);
  }, [composerBoundaryRef]);
  useEffect(() => {
    const currentSource = actions?.upscale;
    if (
      !upscalePanel ||
      stableKey([upscalePanel.source, accessToken]) ===
        stableKey([currentSource, accessToken])
    )
      return;
    const adapter = imageActionAdapters.find(
      (item) => item.sourceType === currentSource?.type,
    );
    if (!currentSource || !adapter) {
      setUpscalePanel(undefined);
      return;
    }
    let stale = false;
    void adapter
      .prepare(accessToken, "upscale", currentSource)
      .then((prepared) => {
        if (stale) return;
        if (prepared.paramsPanel)
          setUpscalePanel({
            assetId: upscalePanel.assetId,
            source: currentSource,
            prepared,
            nodeId: node.id,
          });
        else setUpscalePanel(undefined);
      })
      .catch((error) => {
        if (stale) return;
        setUpscalePanel({
          ...upscalePanel,
          source: currentSource,
          nodeId: node.id,
          error: sanitizeErrorMessage(error, "高清参数无法加载。"),
        });
      });
    return () => {
      stale = true;
    };
  }, [actions?.upscale, accessToken, node.id, upscalePanel]);
  const activeSource =
    regionEdit && regionEdit.operation !== "expand"
      ? actions?.[regionEdit.operation]
      : undefined;
  const sourceKey = stableKey([regionEdit, activeSource, accessToken]);
  const {
    adapter: activeAdapter,
    current: currentPreparation,
    sourceLoading,
    setPreparation,
  } = usePreparedImageActionSource(
    sourceKey,
    accessToken,
    regionEdit?.operation,
    activeSource,
    "图片工具来源无法加载。",
  );
  const prepared = currentPreparation?.result;
  const sourceError =
    activeSource && activeSource.type !== "model" && !activeAdapter
      ? "图片工具来源不可用，请重新配置。"
      : currentPreparation?.error;
  const source =
    prepared && activeSource && regionEdit && runImageAction
      ? {
          label: prepared.label,
          submit: async (selection: HTMLCanvasElement | null, note: string) => {
            const { operation, assetId } = regionEdit;
            let maskAssetId: string | undefined;
            if (prepared.createMask) {
              if (!selection || !uploadAsset)
                throw new Error("无法上传选区蒙版。");
              maskAssetId = await uploadAsset(
                await pngFile(prepared.createMask(selection), "蒙版.png"),
              );
            }
            await runImageAction({
              kind: operation,
              sourceNodeId: node.id,
              imageAssetId: assetId,
              ...(maskAssetId ? { maskAssetId } : {}),
              ...(operation === "repaint" ? { note } : {}),
              source: activeSource,
            });
          },
        }
      : undefined;
  const decomposeBinding = actions?.decompose;
  const decomposeModelInfo =
    decomposeBinding?.type === "model"
      ? imageModels?.find(
          (item) =>
            item.id ===
              `${decomposeBinding.connectionId}:${decomposeBinding.modelId}` &&
            imageToolModelBindingFor(item, "decompose"),
        )
      : undefined;
  const upscaleModel =
    actions?.upscale?.type === "model"
      ? imageModels?.find((item) => {
          const binding = imageEraseBindingSchema.safeParse(
            actions.upscale,
          ).data;
          return (
            binding &&
            item.id === `${binding.connectionId}:${binding.modelId}` &&
            imageToolModelBindingFor(item, "upscale")
          );
        })
      : undefined;
  const upscaleApiMenu = upscaleModel
    ? {
        support: upscaleResolutionSupport(upscaleModel.imageCapabilities),
        lastResolution,
      }
    : undefined;
  const toast = useToast(true)?.toast;
  const goToImageTools = async (action?: ImageAction) => {
    await openImageTools?.(action).catch((error) =>
      setActionError(
        sanitizeErrorMessage(error, "画布保存失败，无法打开设置。"),
      ),
    );
  };
  function handleSelectionAction(
    action: ImageAction,
    trigger: HTMLElement,
    withFreshAsset: (
      consume: (assetId: string) => void | Promise<void>,
    ) => Promise<void>,
    size: { width: number; height: number },
  ) {
    if (
      nodeBlock.blocked ||
      preparingAction !== null ||
      busy.current ||
      activeImageActions.has(action)
    )
      return;
    if (action === "decompose" && !decomposeModelInfo) {
      openSettings(action, trigger);
      return;
    }
    const actionSource = actions?.[action];
    const adapter = imageActionAdapters.find(
      (item) => item.sourceType === actionSource?.type,
    );
    if (action === "upscale") {
      const binding = imageEraseBindingSchema.safeParse(actionSource).data;
      const model =
        binding &&
        imageModels?.find(
          (item) => item.id === `${binding.connectionId}:${binding.modelId}`,
        );
      if (
        !actionSource ||
        (actionSource.type === "model"
          ? !model || !imageToolModelBindingFor(model, "upscale")
          : !adapter)
      ) {
        openSettings(action, trigger);
        return;
      }
    }
    void withFreshAsset((assetId) => {
      if (action === "decompose") {
        setActionError("");
        setDecompositionAssetId(assetId);
        return;
      }
      if (action === "expand") {
        setActionError("");
        setRegionEdit({ assetId, operation: action });
        return;
      }
      if (
        action !== "upscale" &&
        (actionSource?.type === "model" ||
          (!actionSource && action !== "cutout"))
      ) {
        setRegionEdit({ assetId, operation: action });
        return;
      }
      if (!actionSource || (!adapter && action !== "upscale")) {
        openSettings(action);
        return;
      }
      if (
        !runImageAction ||
        !assetId ||
        workflow.nodesRef.current.some(
          ({ data }) =>
            data.imageAction?.sourceNodeId === node.id &&
            data.imageAction.kind === action &&
            (data.status === "queued" || data.status === "running"),
        )
      )
        return;
      busy.current = true;
      setPreparingAction(action);
      setActionError("");
      setFailedAction(undefined);
      void (async () => {
        let preparingSource = !!adapter;
        try {
          const result = await adapter?.prepare(
            accessToken,
            action,
            actionSource,
          );
          preparingSource = false;
          if (action === "upscale") {
            if (result?.paramsPanel) {
              setEditor(undefined);
              setRegionEdit(undefined);
              setDecompositionAssetId(undefined);
              setUpscalePanel({
                assetId,
                source: actionSource,
                prepared: result,
                nodeId: node.id,
              });
              return;
            }
            const targetAspectRatio =
              node.data.aspectRatio ??
              [size.width, size.height]
                .map((dimension) => Math.max(1, Math.round(dimension)))
                .join(":");
            await runImageAction(
              {
                kind: action,
                sourceNodeId: node.id,
                imageAssetId: assetId,
                source: actionSource,
              },
              undefined,
              { targetAspectRatio, ...(result ? { prepared: result } : {}) },
            );
          } else if (result?.createMask) {
            const nextRegion = { assetId, operation: action };
            setPreparation({
              key: stableKey([nextRegion, actionSource, accessToken]),
              result,
            });
            setRegionEdit(nextRegion);
          } else {
            await runImageAction({
              kind: action,
              sourceNodeId: node.id,
              imageAssetId: assetId,
              source: actionSource,
            });
          }
        } catch (error) {
          if (action === "upscale" && preparingSource)
            openSettings(action, trigger);
          setFailedAction(action);
          setActionError(sanitizeErrorMessage(error, "图片工具无法提交。"));
        } finally {
          busy.current = false;
          setPreparingAction(null);
        }
      })();
    });
  }

  const viewport = useViewport();
  const isVideo = node.type === "video-generator";
  const output = node.data.outputs?.find(
    (item) => item.id === node.data.currentOutputId,
  );
  const activeMjOutput = workflowMidjourneyOutput(node.data);
  const mjGenerator =
    node.type === "midjourney-generator" ||
    (node.type === "image-generator" && isMidjourneyModelId(node.data.model));
  const isMidjourney =
    mjGenerator || node.type === "midjourney-result" || activeMjOutput;
  const generation =
    isMidjourney ||
    isVideo ||
    node.type === "image-generator" ||
    generationAddonTypes.has(node.type);
  const frameReady =
    node.type === "layer-frame" && node.data.status === "succeeded";
  const isEditingFrame = frameReady && layerFrames?.editingFrameId === node.id;
  const activeLayer =
    isEditingFrame && layerFrames?.selectedLayer?.frameNodeId === node.id
      ? node.data.layers?.find(
          (layer) => layer.id === layerFrames.selectedLayer?.layerId,
        )
      : undefined;
  const image =
    node.type === "image-input"
      ? {
          assetId: node.data.assetId,
          label: node.data.fileName ?? node.data.label,
          mimeType: workflowInputMimeType(node.data),
        }
      : node.type === "image-preview"
        ? resolveIncomingImages(node.id)[0]
        : generation && output?.mimeType.startsWith("image/")
          ? {
              assetId: output.assetId,
              label: "生成结果",
              mimeType: output.mimeType,
            }
          : undefined;
  const findPreviewFrame = () => {
    if (node.type !== "image-preview") return;
    const edge = edgesRef.current.find((item) => item.target === node.id);
    const upstream = nodesRef.current.find(({ id }) => id === edge?.source);
    return upstream?.type === "layer-frame" ? upstream : undefined;
  };
  const findCompositeFrame =
    frameReady && !isEditingFrame
      ? () =>
          nodesRef.current.find(
            ({ id, type }) => id === node.id && type === "layer-frame",
          )
      : findPreviewFrame;
  const compositeFrame = findCompositeFrame();
  const video = isVideo && output?.mimeType.startsWith("video/") === true;
  const toolbarAssetId = video
    ? output?.assetId
    : (image?.assetId ?? compositeFrame?.data.assetId);
  const visualToolMode =
    !hideToolbar &&
    !nodeBlock.blocked &&
    visualToolState?.nodeId === node.id &&
    visualToolState.selectionAssetId === toolbarAssetId
      ? visualToolState
      : undefined;
  useEffect(() => {
    if (visualToolState && !visualToolMode) setVisualToolState(undefined);
  }, [visualToolMode, visualToolState]);
  function setVisualToolMode(next?: VisualToolMode) {
    if (next) {
      setEditor(undefined);
      setRegionEdit(undefined);
      setDecompositionAssetId(undefined);
      setUpscalePanel(undefined);
      setSettings(undefined);
      setComparison(undefined);
    }
    setVisualToolState(
      next
        ? { ...next, nodeId: node.id, selectionAssetId: next.assetId }
        : undefined,
    );
  }
  async function withFreshAsset(
    consume: (assetId: string) => void | Promise<void>,
  ) {
    if (busy.current || nodeBlock.blocked) return;
    const upstream = findCompositeFrame();
    if (!upstream) {
      if (toolbarAssetId) await consume(toolbarAssetId);
      return;
    }
    busy.current = true;
    let freshAssetId: string;
    try {
      if (!layerFrames || !persistNow) throw new Error("图层画板尚未就绪。");
      freshAssetId = await ensurePersistedLayerFrame(
        upstream.id,
        findCompositeFrame,
        layerFrames.ensureFresh,
        persistNow,
      );
    } catch (cause) {
      const message = sanitizeErrorMessage(cause, "无法更新图层合成图。");
      if (toast) toast(message, "error");
      else setActionError(message);
      return;
    } finally {
      busy.current = false;
    }
    await consume(freshAssetId);
  }
  const { x, y } = node.internals.positionAbsolute;
  const size = generationFrameSize({ ...node.measured, ...node }, isVideo);
  const top = viewport.y + y * viewport.zoom;
  const toolbarTop = workflowToolbarAnchorTop(top, viewport.zoom);
  const bottom = top + size.height * viewport.zoom;
  const inViewport =
    top < (portalTarget?.clientHeight ?? 0) &&
    bottom > 0 &&
    viewport.x + x * viewport.zoom < (portalTarget?.clientWidth ?? 0) &&
    viewport.x + (x + size.width) * viewport.zoom > 0;
  const showSelectionToolbar =
    inViewport &&
    !editor &&
    !visualToolMode &&
    !regionEdit &&
    !decompositionAssetId &&
    !upscalePanel &&
    !hideToolbar &&
    !dragging &&
    !node.resizing &&
    !isEditingFrame &&
    Boolean(toolbarAssetId || compositeFrame);
  const compareSource =
    showSelectionToolbar && !video
      ? resolveNodeCompareSource(node, nodesRef.current, edgesRef.current)
      : null;
  const position = {
    x: viewport.x + (x + size.width / 2) * viewport.zoom,
    y: bottom + 8,
  };
  return {
    isVideo,
    output,
    activeMjOutput,
    mjGenerator,
    isMidjourney,
    generation,
    frameReady,
    isEditingFrame,
    activeLayer,
    image,
    findCompositeFrame,
    compositeFrame,
    video,
    toolbarAssetId,
    withFreshAsset,
    visualToolMode,
    setVisualToolMode,
    x,
    y,
    size,
    top,
    toolbarTop,
    bottom,
    inViewport,
    showSelectionToolbar,
    compareSource,
    position,
    viewport,
    selectOutput,
    settings,
    setSettings,
    decompositionAssetId,
    setDecompositionAssetId,
    upscalePanel,
    setUpscalePanel,
    lastResolution,
    saveLastResolution,
    editor,
    setEditor,
    mjMenuOpen,
    setMjMenuOpen,
    comparison,
    setComparison,
    regionEdit,
    setRegionEdit,
    actionError,
    setActionError,
    failedAction,
    preparingAction,
    busy,
    nodeBlock,
    activeImageActions,
    portalTarget,
    preference,
    setPreference,
    openSettings,
    source,
    sourceLoading,
    sourceError,
    sourceKey,
    setPreparation,
    decomposeModelInfo,
    upscaleApiMenu,
    goToImageTools,
    handleSelectionAction,
  };
}
