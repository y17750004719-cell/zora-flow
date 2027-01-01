"use client";
import { ComposerBoundaryContext } from "@/components/canvas/composer-boundary";
import { useToast } from "@/components/toast";
import { useDesignApps } from "@/lib/design-apps/design-apps-context";
import { assetDownloadUrl } from "@/lib/local-media-url";
import type { InternalNode } from "@xyflow/react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { MidjourneyActionBar } from "../midjourney/midjourney-action-bar";
import { resolveNodeCompareSource } from "../utils/image-compare";
import {
  extractVideoFrameAt,
  loadSameOriginVideoSource,
} from "../utils/video-frame-extract";
import { GenerationComposer } from "./generation-composer";
import { SelectionToolbar } from "./selection-toolbar";
import { VideoFramePickerDialog } from "./video-frame-picker-dialog";

import { useNodeImageActions } from "../hooks/use-node-image-actions";
import type { WorkflowNode } from "../types";
import {
  ComposerPositionContext,
  addonNodeTypes,
} from "../utils/addon-node-adapters";
import { useWorkflowCanvas } from "../workflow-context";
import { ImageToolEditorOverlays } from "./image-tool-editor-overlays";

export function GenerationComposerOverlay({
  node,
  hideToolbar,
  dragging,
}: {
  node: InternalNode<WorkflowNode>;
  hideToolbar: boolean;
  dragging: boolean;
}) {
  const {
    accessToken,
    editInPhotoCraft,
    actions,
    refreshImageActions,
    imageModels,
    runImageAction,
    runLayerDecomposition,
    layerFrames,
    nodesRef,
    edgesRef,
    persistNow,
    composerBoundaryRef,
    imageConnection,
    resolveIncomingImages,
    selectOutput,
    uploadAsset,
    extractVideoFrame,
    appendImage,
  } = useWorkflowCanvas();
  const {
    settings,
    setSettings,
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
  } = useNodeImageActions(node, hideToolbar, dragging);
  const designApps = useDesignApps();
  const photoCraftEnabled = designApps?.isEnabled("photocraft") !== false;
  const [mjEditing, setMjEditing] = useState(false);
  // Reset the local editor when selection or its submitted job changes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: These identity changes invalidate the editor session.
  useEffect(() => setMjEditing(false), [node.id, node.data.jobId]);
  const toast = useToast(true)?.toast;
  const [pickerOpen, setPickerOpen] = useState(false);
  const [extractingFrame, setExtractingFrame] = useState(false);
  const [frameError, setFrameError] = useState<string>();
  const frameOperation = useRef<AbortController | null>(null);
  const videoAssetId =
    video && output?.mimeType.startsWith("video/") ? output.assetId : undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: A different selected asset invalidates this extraction.
  useEffect(() => {
    setPickerOpen(false);
    setExtractingFrame(false);
    setFrameError(undefined);
    return () => {
      frameOperation.current?.abort();
      frameOperation.current = null;
    };
  }, [node.id, videoAssetId]);
  const checkFrameCapacity = () => {
    if (nodesRef.current.length >= 500) {
      const message = "画布已达到 500 个节点，请先删除部分节点。";
      if (toast) toast(message, "error");
      else setFrameError(message);
      return false;
    }
    return true;
  };
  const extractEdgeFrame = async (mode: "first" | "last") => {
    if (
      !output ||
      !videoAssetId ||
      !extractVideoFrame ||
      frameOperation.current ||
      !checkFrameCapacity()
    )
      return;
    const controller = new AbortController();
    const { signal } = controller;
    frameOperation.current = controller;
    setExtractingFrame(true);
    setFrameError(undefined);
    let release: (() => void) | undefined;
    try {
      const source = await loadSameOriginVideoSource(
        videoAssetId,
        accessToken,
        signal,
      );
      release = source.release;
      const frame = await extractVideoFrameAt(source.url, mode, signal);
      await extractVideoFrame(node.id, output, frame, signal);
    } catch (error) {
      if (!signal.aborted) {
        const message =
          error instanceof Error ? error.message : "视频抽帧失败，请重试。";
        if (toast) toast(message, "error");
        else setFrameError(message);
      }
    } finally {
      release?.();
      if (frameOperation.current === controller) {
        frameOperation.current = null;
        setExtractingFrame(false);
      }
    }
  };
  if (composerBoundaryRef && !portalTarget) return null;
  const AddonNode = addonNodeTypes[node.type];
  return createPortal(
    <ComposerBoundaryContext.Provider
      value={composerBoundaryRef ? { boundaryRef: composerBoundaryRef } : null}
    >
      {portalTarget && showSelectionToolbar && (
        <SelectionToolbar
          x={position.x}
          top={toolbarTop}
          assetId={toolbarAssetId ?? ""}
          mimeType={image?.mimeType}
          onMarkers={() =>
            void withFreshAsset((assetId) =>
              setVisualToolMode({ kind: "markers", assetId }),
            )
          }
          onRelight={() =>
            void withFreshAsset((assetId) =>
              setVisualToolMode({ kind: "relight", assetId }),
            )
          }
          onMultiAngle={() =>
            void withFreshAsset((assetId) =>
              setVisualToolMode({ kind: "multiangle", assetId }),
            )
          }
          onPhotoCraft={
            photoCraftEnabled &&
            editInPhotoCraft &&
            !video &&
            toolbarAssetId &&
            (!image?.mimeType ||
              ["image/png", "image/jpeg", "image/webp"].includes(
                image.mimeType,
              ))
              ? () =>
                  void withFreshAsset((assetId) =>
                    editInPhotoCraft(
                      assetId,
                      image?.mimeType ?? "image/png",
                      node.data.label,
                    ),
                  )
              : undefined
          }
          onCompareOriginal={
            compareSource
              ? () =>
                  void withFreshAsset(() => {
                    const current = nodesRef.current.find(
                      ({ id }) => id === node.id,
                    );
                    const pair =
                      current &&
                      resolveNodeCompareSource(
                        current,
                        nodesRef.current,
                        edgesRef.current,
                      );
                    if (pair) setComparison(pair);
                  })
              : undefined
          }
          onDownload={
            compositeFrame
              ? () =>
                  void withFreshAsset((assetId) => {
                    const link = document.createElement("a");
                    link.href = assetDownloadUrl(assetId);
                    link.download = "image.png";
                    link.click();
                  })
              : undefined
          }
          onEditLayers={
            frameReady && layerFrames
              ? () => layerFrames.enterEdit(node.id)
              : undefined
          }
          video={video}
          extractingFrame={extractingFrame || pickerOpen}
          onExtractFirstFrame={() => void extractEdgeFrame("first")}
          onExtractLastFrame={() => void extractEdgeFrame("last")}
          onOpenFramePicker={
            videoAssetId && extractVideoFrame
              ? () => {
                  if (!frameOperation.current && checkFrameCapacity())
                    setPickerOpen(true);
                }
              : undefined
          }
          minimal={activeMjOutput?.result.resultKind === "grid"}
          onMenuOpenChange={setMjMenuOpen}
          preference={preference}
          blocked={nodeBlock.blocked}
          busy={preparingAction !== null}
          disabledActions={activeImageActions}
          {...(upscaleApiMenu
            ? {
                upscaleApiMenu: {
                  support: upscaleApiMenu.support,
                  ...(lastResolution ? { lastResolution } : {}),
                  onOpenSettings: (trigger) => openSettings("upscale", trigger),
                  onSelect: (resolution) => {
                    saveLastResolution(resolution);
                    void withFreshAsset((assetId) => {
                      const targetAspectRatio =
                        node.data.aspectRatio ??
                        [size.width, size.height]
                          .map((dimension) =>
                            Math.max(1, Math.round(dimension)),
                          )
                          .join(":");
                      void runImageAction?.(
                        {
                          kind: "upscale",
                          sourceNodeId: node.id,
                          imageAssetId: assetId,
                          resolution,
                          source: actions?.upscale,
                        },
                        undefined,
                        { targetAspectRatio },
                      );
                    });
                  },
                },
              }
            : {})}
          outputs={node.data.outputs}
          currentOutputId={node.data.currentOutputId}
          onSelectOutput={(id) => {
            if (!nodeBlock.blocked) selectOutput(node.id, id);
          }}
          onCrop={() => {
            if (!nodeBlock.blocked && preparingAction === null)
              void withFreshAsset((assetId) => setEditor({ assetId }));
          }}
          onSettings={(trigger) => {
            if (!nodeBlock.blocked && preparingAction === null)
              openSettings("layout", trigger);
          }}
          onAction={(action, trigger) =>
            handleSelectionAction(action, trigger, withFreshAsset, size)
          }
        />
      )}
      {pickerOpen && output && videoAssetId && extractVideoFrame && (
        <VideoFramePickerDialog
          key={videoAssetId}
          assetId={videoAssetId}
          accessToken={accessToken}
          videoLabel={node.data.label}
          onClose={() => setPickerOpen(false)}
          onExtract={async (frame, signal) => {
            try {
              await extractVideoFrame(node.id, output, frame, signal);
            } catch (error) {
              if (!signal.aborted)
                toast?.(
                  error instanceof Error
                    ? error.message
                    : "视频抽帧失败，请重试。",
                  "error",
                );
              throw error;
            }
          }}
        />
      )}
      {frameError && (
        <p
          role="alert"
          className="pointer-events-none absolute bottom-16 left-4 rounded-md bg-card p-2 text-sm text-foreground"
        >
          {frameError}
        </p>
      )}
      <ImageToolEditorOverlays
        node={node}
        visualToolMode={visualToolMode}
        closeVisualTool={() => setVisualToolMode(undefined)}
        comparison={comparison}
        setComparison={setComparison}
        editor={editor}
        setEditor={setEditor}
        uploadAsset={uploadAsset}
        appendImage={appendImage}
        regionEdit={regionEdit}
        setRegionEdit={setRegionEdit}
        setPreparation={setPreparation}
        source={source}
        sourceLoading={sourceLoading}
        sourceError={sourceError}
        sourceKey={sourceKey}
        openSettings={openSettings}
        settings={settings}
        setSettings={setSettings}
        accessToken={accessToken}
        imageModels={imageModels}
        actions={actions}
        refreshImageActions={refreshImageActions}
        openImageTools={goToImageTools}
        portalTarget={portalTarget}
        setActionError={setActionError}
        actionError={actionError}
        failedAction={failedAction}
        preference={preference}
        setPreference={setPreference}
        decompositionAssetId={decompositionAssetId}
        setDecompositionAssetId={setDecompositionAssetId}
        decomposeModelInfo={decomposeModelInfo}
        runLayerDecomposition={runLayerDecomposition}
        upscalePanel={upscalePanel}
        setUpscalePanel={() => setUpscalePanel(undefined)}
        preparingAction={preparingAction}
        runImageAction={runImageAction}
        size={size}
        viewport={viewport}
        x={x}
        top={top}
        toolbarTop={toolbarTop}
        position={position}
        frameEditing={isEditingFrame}
        layerFrames={layerFrames}
        activeLayer={activeLayer}
        inViewport={inViewport}
      />
      {isMidjourney &&
        !visualToolMode &&
        !regionEdit &&
        !decompositionAssetId &&
        !editor &&
        !upscalePanel &&
        !settings?.open &&
        !mjMenuOpen &&
        !dragging &&
        !hideToolbar &&
        !node.resizing &&
        (activeMjOutput &&
        !mjEditing &&
        !["queued", "running"].includes(node.data.status ?? "") ? (
          <MidjourneyActionBar
            key={`${node.id}:${activeMjOutput.jobId}`}
            node={node}
            position={position}
            card={{
              width: size.width * viewport.zoom,
              height: size.height * viewport.zoom,
              ...(output?.width && output.height
                ? { aspectRatio: output.width / output.height }
                : {}),
            }}
            boundary={portalTarget ?? document.body}
            {...(mjGenerator ? { onEdit: () => setMjEditing(true) } : {})}
          />
        ) : mjGenerator || node.type === "image-generator" ? (
          <GenerationComposer
            id={node.id}
            data={node.data}
            isVideo={false}
            position={position}
            forceMidjourney={node.type === "midjourney-generator"}
            {...(activeMjOutput
              ? { onCloseMjEditor: () => setMjEditing(false) }
              : {})}
          />
        ) : null)}
      {generation &&
        !isMidjourney &&
        !visualToolMode &&
        !upscalePanel &&
        !regionEdit &&
        !decompositionAssetId && (
          <div hidden={dragging}>
            {AddonNode ? (
              <ComposerPositionContext.Provider value={position}>
                <AddonNode
                  {...node}
                  {...size}
                  selected
                  dragging={node.dragging ?? false}
                  draggable={node.draggable ?? true}
                  selectable={node.selectable ?? true}
                  deletable={node.deletable ?? true}
                  isConnectable={node.connectable ?? true}
                  zIndex={node.internals.z}
                  positionAbsoluteX={x}
                  positionAbsoluteY={y}
                />
              </ComposerPositionContext.Provider>
            ) : (
              <GenerationComposer
                id={node.id}
                data={node.data}
                isVideo={isVideo}
                position={position}
              />
            )}
          </div>
        )}
    </ComposerBoundaryContext.Provider>,
    portalTarget ?? document.body,
  );
}
