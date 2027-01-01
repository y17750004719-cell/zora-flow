"use client";

import {
  ImageCompareLightbox,
  type ImageComparePair,
} from "@/components/chat/image-compare-lightbox";
import { sanitizeErrorMessage } from "@/lib/error-message";
import type { InternalNode, Viewport } from "@xyflow/react";
import type { ImageActionSource } from "@zora/addon-sdk";
import type { ImageModelInfo, WorkflowActions } from "@zora/shared";
import type { VisualToolMode } from "../hooks/use-node-image-actions";
import { LayerDecompositionPanel } from "../layer-frame/layer-decomposition-panel";
import { LayerFrameToolbar } from "../layer-frame/layer-frame-toolbar";
import type {
  PreparedImageAction,
  WorkflowCanvasContextValue,
  WorkflowNode,
} from "../types";
import type { ImageAction } from "../utils/image-action";
import type { SelectionToolPreference } from "../utils/selection-tools";
import { stableKey } from "../utils/sync";
import { ImageEraseEditor } from "./image-erase-editor";
import { ImageExpandEditor } from "./image-expand-editor";
import { ImageMarkerEditor } from "./image-marker-editor";
import { ImageMultiAngleDialog } from "./image-multi-angle-dialog";
import { ImageRegionEditor } from "./image-region-editor";
import { ImageRelightDialog } from "./image-relight-dialog";
import { ImageUpscaleParamsPanel } from "./image-upscale-params-panel";
import { SelectionToolbarSettings } from "./selection-toolbar-settings";

export function ImageToolEditorOverlays({
  node,
  visualToolMode,
  closeVisualTool,
  comparison,
  setComparison,
  editor,
  setEditor,
  uploadAsset,
  appendImage,
  regionEdit,
  setRegionEdit,
  setPreparation,
  source,
  sourceLoading,
  sourceError,
  sourceKey,
  openSettings,
  settings,
  setSettings,
  accessToken,
  imageModels,
  actions,
  refreshImageActions,
  openImageTools,
  portalTarget,
  setActionError,
  actionError,
  failedAction,
  preference,
  setPreference,
  decompositionAssetId,
  setDecompositionAssetId,
  decomposeModelInfo,
  runLayerDecomposition,
  upscalePanel,
  setUpscalePanel,
  preparingAction,
  runImageAction,
  size,
  viewport,
  x,
  top,
  toolbarTop,
  position,
  frameEditing,
  layerFrames,
  activeLayer,
  inViewport,
}: {
  node: InternalNode<WorkflowNode>;
  visualToolMode: VisualToolMode | undefined;
  closeVisualTool: () => void;
  comparison: ImageComparePair | undefined;
  setComparison: (value: ImageComparePair | undefined) => void;
  editor: { assetId: string } | undefined;
  setEditor: (value: { assetId: string } | undefined) => void;
  uploadAsset: ((file: File) => Promise<string>) | undefined;
  appendImage:
    | ((
        sourceId: string,
        data: WorkflowNode["data"],
        type?: string,
      ) => string | undefined)
    | undefined;
  regionEdit:
    | {
        operation: Exclude<ImageAction, "decompose" | "upscale">;
        assetId: string;
      }
    | undefined;
  setRegionEdit: (
    value:
      | {
          operation: Exclude<ImageAction, "decompose" | "upscale">;
          assetId: string;
        }
      | undefined,
  ) => void;
  setPreparation: (value: undefined) => void;
  source:
    | {
        label: string;
        submit: (
          selection: HTMLCanvasElement | null,
          note: string,
        ) => Promise<void>;
      }
    | undefined;
  sourceLoading: boolean;
  sourceError: string | undefined;
  sourceKey: string;
  openSettings: (entry: "layout" | ImageAction, trigger?: HTMLElement) => void;
  settings:
    | {
        entry: "layout" | ImageAction;
        trigger: HTMLElement;
        open: boolean;
      }
    | undefined;
  setSettings: (
    value:
      | { entry: "layout" | ImageAction; trigger: HTMLElement; open: boolean }
      | undefined,
  ) => void;
  accessToken: string;
  imageModels: ImageModelInfo[] | undefined;
  actions: WorkflowActions | undefined;
  refreshImageActions: (() => Promise<void>) | undefined;
  openImageTools: ((action: ImageAction) => Promise<void>) | undefined;
  portalTarget: HTMLDivElement | null;
  setActionError: (message: string) => void;
  actionError: string;
  failedAction: ImageAction | undefined;
  preference: SelectionToolPreference;
  setPreference: (value: SelectionToolPreference) => void;
  decompositionAssetId: string | undefined;
  setDecompositionAssetId: (value: string | undefined) => void;
  decomposeModelInfo: ImageModelInfo | undefined;
  runLayerDecomposition:
    | ((
        nodeId: string,
        assetId: string,
        ratio: string,
        note?: string,
        options?: {
          resolution?: string | undefined;
          aspectRatio?: string | undefined;
          numLayers?: number | undefined;
          layers?: string[] | undefined;
          seed?: number | undefined;
        },
      ) => Promise<void>)
    | undefined;
  upscalePanel:
    | {
        assetId: string;
        source: ImageActionSource;
        prepared: PreparedImageAction;
        nodeId: string;
        error?: string;
      }
    | undefined;
  setUpscalePanel: (value: undefined) => void;
  preparingAction: ImageAction | null;
  runImageAction:
    | NonNullable<WorkflowCanvasContextValue["runImageAction"]>
    | undefined;
  size: { width: number; height: number };
  viewport: Viewport;
  x: number;
  top: number;
  toolbarTop: number;
  position: { x: number; y: number };
  frameEditing: boolean;
  layerFrames: WorkflowCanvasContextValue["layerFrames"];
  activeLayer:
    | (WorkflowNode["data"]["layers"] extends (infer Layer)[] | undefined
        ? Layer
        : never)
    | undefined;
  inViewport: boolean;
}) {
  const visualProps = visualToolMode && {
    node,
    assetId: visualToolMode.assetId,
    onClose: closeVisualTool,
  };
  const visualKey = visualToolMode && `${node.id}:${visualToolMode.assetId}`;
  return (
    <>
      {visualProps && visualToolMode.kind === "markers" && (
        <ImageMarkerEditor
          key={visualKey}
          {...visualProps}
          frame={{
            left: viewport.x + x * viewport.zoom,
            top,
            width: size.width * viewport.zoom,
            height: size.height * viewport.zoom,
          }}
        />
      )}
      {visualProps && visualToolMode.kind === "relight" && (
        <ImageRelightDialog key={visualKey} {...visualProps} />
      )}
      {visualProps && visualToolMode.kind === "multiangle" && (
        <ImageMultiAngleDialog key={visualKey} {...visualProps} />
      )}
      {portalTarget && frameEditing && inViewport && (
        <LayerFrameToolbar
          node={node}
          selected={activeLayer}
          x={position.x}
          top={top}
          toolbarTop={toolbarTop}
          right={viewport.x + (x + size.width) * viewport.zoom}
        />
      )}
      {frameEditing && !inViewport && (
        <div className="pointer-events-auto absolute left-1/2 top-3 flex -translate-x-1/2 items-center gap-2 rounded-lg border bg-card px-3 py-2 text-sm shadow-card">
          正在编辑图层
          <button
            type="button"
            className="underline"
            onClick={() => layerFrames?.exitEdit()}
          >
            完成编辑
          </button>
        </div>
      )}
      {(regionEdit || (editor && uploadAsset && appendImage)) && (
        <span hidden data-workflow-local-editor />
      )}
      {comparison && (
        <ImageCompareLightbox
          {...comparison}
          onClose={() => setComparison(undefined)}
        />
      )}
      {portalTarget && decompositionAssetId && (
        <LayerDecompositionPanel
          key={decompositionAssetId}
          assetId={decompositionAssetId}
          left={viewport.x + x * viewport.zoom}
          top={top}
          width={size.width * viewport.zoom}
          height={size.height * viewport.zoom}
          model={decomposeModelInfo}
          settingsOpen={settings?.open === true}
          onSettings={(trigger) => openSettings("decompose", trigger)}
          onClose={() => setDecompositionAssetId(undefined)}
          onSubmit={(note, options) => {
            setDecompositionAssetId(undefined);
            void runLayerDecomposition?.(
              node.id,
              decompositionAssetId,
              `${size.width}:${size.height}`,
              note || undefined,
              options,
            ).catch((error) =>
              setActionError(sanitizeErrorMessage(error, "拆图层失败。")),
            );
          }}
        />
      )}
      {portalTarget && upscalePanel?.prepared.paramsPanel && (
        <ImageUpscaleParamsPanel
          left={position.x}
          top={position.y}
          label={upscalePanel.prepared.label}
          key={stableKey([upscalePanel.source])}
          paramsPanel={upscalePanel.prepared.paramsPanel}
          loading={false}
          settingsOpen={settings?.open === true}
          {...(upscalePanel.error ? { sourceError: upscalePanel.error } : {})}
          submitting={preparingAction === "upscale"}
          onSettings={(trigger) => openSettings("upscale", trigger)}
          onClose={() => setUpscalePanel(undefined)}
          onSubmit={(params) => {
            if (!runImageAction) return;
            const panel = upscalePanel;
            setUpscalePanel(undefined);
            void runImageAction(
              {
                kind: "upscale",
                sourceNodeId: node.id,
                imageAssetId: panel.assetId,
                source: panel.source,
                params,
              },
              undefined,
              {
                prepared: panel.prepared,
                targetAspectRatio:
                  node.data.aspectRatio ??
                  [size.width, size.height]
                    .map((dimension) => Math.max(1, Math.round(dimension)))
                    .join(":"),
              },
            );
          }}
        />
      )}
      {settings && (
        <SelectionToolbarSettings
          {...settings}
          token={accessToken}
          imageModels={imageModels ?? []}
          globalActions={actions}
          refreshImageActions={refreshImageActions}
          openImageTools={(action) => openImageTools?.(action)}
          preference={preference}
          setPreference={setPreference}
          onClose={() => setSettings({ ...settings, open: false })}
        />
      )}
      {actionError && (
        <p
          role="alert"
          className="absolute top-3 left-1/2 -translate-x-1/2 rounded-lg bg-card px-3 py-2 text-sm text-destructive shadow-card"
        >
          {actionError}
          {failedAction && (
            <button
              type="button"
              className="ml-2 underline"
              onClick={() => openSettings(failedAction)}
            >
              前往设置
            </button>
          )}
        </p>
      )}
      {editor && uploadAsset && appendImage && (
        <ImageRegionEditor
          assetId={editor.assetId}
          onClose={() => setEditor(undefined)}
          onSave={async (file, width, height) => {
            const result = await uploadAsset(file);
            appendImage(node.id, {
              assetId: result,
              label: "裁剪结果",
              fileName: file.name,
              aspectRatio: `${width}:${height}`,
            });
          }}
        />
      )}
      {regionEdit?.operation === "expand" ? (
        <ImageExpandEditor
          key={regionEdit.assetId}
          assetId={regionEdit.assetId}
          nodeId={node.id}
          frame={{
            left: viewport.x + x * viewport.zoom,
            top,
            width: size.width * viewport.zoom,
            height: size.height * viewport.zoom,
          }}
          settingsOpen={settings?.open === true}
          onSettings={(trigger) => openSettings("expand", trigger)}
          onClose={() => setRegionEdit(undefined)}
        />
      ) : (
        regionEdit && (
          <ImageEraseEditor
            assetId={regionEdit.assetId}
            operation={regionEdit.operation}
            source={source}
            sourceLoading={sourceLoading}
            sourceError={sourceError}
            sourceKey={sourceKey}
            nodeId={node.id}
            left={viewport.x + x * viewport.zoom}
            top={top}
            toolbarTop={toolbarTop}
            width={size.width * viewport.zoom}
            height={size.height * viewport.zoom}
            onSettings={(trigger) =>
              openSettings(regionEdit.operation, trigger)
            }
            onClose={() => {
              setRegionEdit(undefined);
              setPreparation(undefined);
            }}
          />
        )
      )}
    </>
  );
}
