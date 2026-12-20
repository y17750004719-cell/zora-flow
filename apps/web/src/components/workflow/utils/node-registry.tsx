import { ComposerBoundaryContext } from "@/components/canvas/composer-boundary";
import {
  ImageCompareLightbox,
  type ImageComparePair,
} from "@/components/chat/image-compare-lightbox";
import { useToast } from "@/components/toast";
import { sanitizeErrorMessage } from "@/lib/error-message";
import { assetDownloadUrl } from "@/lib/local-media-url";
import { imageActionAdapters } from "@/providers/addons";
import {
  type InternalNode,
  type NodeTypes,
  useReactFlow,
  useStore,
  useViewport,
} from "@xyflow/react";
import type { NodeProps } from "@xyflow/react";
import type { CanvasNodeUi, NodeDescriptor } from "@zora/addon-sdk";
import type { ImageActionSource } from "@zora/addon-sdk";
import {
  imageEraseBindingSchema,
  imageToolModelBindingFor,
  isMidjourneyModelId,
  upscaleResolutionSupport,
  workflowMidjourneyOutput,
} from "@zora/shared";
import { Puzzle } from "lucide-react";
import {
  type ComponentType,
  type ReactElement,
  type ReactNode,
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { LayerDecompositionPanel } from "../layer-frame/layer-decomposition-panel";
import { LayerFrameNode } from "../layer-frame/layer-frame-node";
import { LayerFrameToolbar } from "../layer-frame/layer-frame-toolbar";
import { ensurePersistedLayerFrame } from "../layer-frame/use-layer-frame-composite";
import { MidjourneyActionBar } from "../midjourney/midjourney-action-bar";
import { MidjourneyNode } from "../midjourney/midjourney-node";
import {
  AddonGenerationComposer,
  AddonGenerationFrame,
} from "../nodes/addon-generation-frame";
import { GenerationComposer } from "../nodes/generation-composer";
import { GenerationNode, generationFrameSize } from "../nodes/generation-node";
import { ImageEraseEditor } from "../nodes/image-erase-editor";
import { ImageExpandEditor } from "../nodes/image-expand-editor";
import { ImageInputNode } from "../nodes/image-input-node";
import { ImagePreviewNode } from "../nodes/image-preview-node";
import { ImageRegionEditor, pngFile } from "../nodes/image-region-editor";
import { ImageUpscaleParamsPanel } from "../nodes/image-upscale-params-panel";
import { SelectionToolbar } from "../nodes/selection-toolbar";
import { SelectionToolbarSettings } from "../nodes/selection-toolbar-settings";
import { TextGeneratorComposer } from "../nodes/text-generator-composer";
import { TextNode, textNodeSize } from "../nodes/text-node";
import { TextSelectionToolbar } from "../nodes/text-selection-toolbar";
import { WorkflowNodeFrame, WorkflowPort } from "../nodes/workflow-node-frame";
import {
  WorkflowNodeLabel,
  workflowToolbarAnchorTop,
} from "../nodes/workflow-node-label";
import { workflowInputMimeType } from "./canvas-images";
import type { ImageAction } from "./image-action";
import { resolveNodeCompareSource } from "./image-compare";
import { getWorkflowNodeBlockingState } from "./node-blocking";
import { usePreparedImageActionSource } from "./prepared-image-action-source";
import { useSelectionTools } from "./selection-tools";
import { stableKey } from "./sync";

import { addonNodes } from "@/providers/addon-nodes";
import type { WorkflowNode } from "../types";
import type { PreparedImageAction } from "../types";
import { useWorkflowCanvas } from "../workflow-context";
import { useLastUpscaleResolution } from "./upscale-resolution";

const PortContext = createContext<{
  inputs: ReadonlySet<string>;
  connectable: boolean;
}>({ inputs: new Set(), connectable: false });

const GenerationContext = createContext<{
  node: NodeProps;
  descriptor?: NodeDescriptor | undefined;
  label: string;
  iconSrc?: string | undefined;
} | null>(null);

const ComposerPositionContext = createContext<{ x: number; y: number } | null>(
  null,
);

const canvasUi: CanvasNodeUi<ReactNode, ReactElement> = {
  Generation(content) {
    const context = useContext(GenerationContext);
    const position = useContext(ComposerPositionContext);
    if (!context) return <></>;
    if (position) {
      return (
        <AddonGenerationComposer
          node={context.node as NodeProps<WorkflowNode>}
          content={content}
          position={position}
        />
      );
    }
    return (
      <AddonGenerationFrame
        node={context.node as NodeProps<WorkflowNode>}
        descriptor={context.descriptor}
        content={content}
        label={context.label}
        {...(context.iconSrc ? { iconSrc: context.iconSrc } : {})}
      />
    );
  },
  InputRow({ portId, label, children }) {
    const { inputs, connectable } = useContext(PortContext);
    return (
      <div className="workflow-input-row">
        {inputs.has(portId) && (
          <WorkflowPort
            type="target"
            id={portId}
            title={label}
            connectable={connectable}
          />
        )}
        {children}
      </div>
    );
  },
  ImageOutputPort({ connectable, label }) {
    const ports = useContext(PortContext);
    return (
      <WorkflowPort
        type="source"
        id="image"
        title={label}
        connectable={connectable && ports.connectable}
      />
    );
  },
};

function AddonNodeFrame({
  node,
  descriptor,
  menuLabel,
  menuIconSrc,
  children,
}: {
  node: NodeProps;
  descriptor: NodeDescriptor | undefined;
  menuLabel: string;
  menuIconSrc?: string;
  children: ReactNode;
}) {
  const ports =
    descriptor?.getPorts?.({ type: descriptor.type, data: node.data }) ??
    descriptor?.ports;
  return (
    <WorkflowNodeFrame
      observeHandleMutations
      className="bg-card text-card-foreground shadow-card"
      header={
        <WorkflowNodeLabel
          icon={
            menuIconSrc ? (
              <img
                src={menuIconSrc}
                alt=""
                width={14}
                height={14}
                aria-hidden="true"
              />
            ) : (
              <Puzzle size={14} aria-hidden="true" />
            )
          }
          label={menuLabel}
        />
      }
    >
      <PortContext.Provider
        value={{
          inputs: new Set(ports?.map((port) => port.input)),
          connectable: node.isConnectable,
        }}
      >
        {children}
      </PortContext.Provider>
    </WorkflowNodeFrame>
  );
}

const addonNodeTypes = Object.fromEntries(
  addonNodes.map((node) => [
    node.type,
    function AddonNode(props: NodeProps) {
      const { addonHost, addonCanvasContexts } = useWorkflowCanvas();
      const Component = node.component as ComponentType<
        Record<string, unknown>
      >;
      const content = (
        <Component
          {...props}
          host={addonHost}
          canvasState={addonCanvasContexts[node.manifest.id]}
          {...(node.canvasFrame ? { canvasUi } : {})}
        />
      );
      if (node.canvasFrame === "generation") {
        return (
          <GenerationContext.Provider
            value={{
              node: props,
              descriptor: node.descriptor,
              label: node.menuLabel || node.manifest.displayName,
              ...(node.menuIconSrc ? { iconSrc: node.menuIconSrc } : {}),
            }}
          >
            {content}
          </GenerationContext.Provider>
        );
      }
      return node.canvasFrame ? (
        <AddonNodeFrame
          node={props}
          descriptor={node.descriptor}
          menuLabel={node.menuLabel || node.manifest.displayName}
          {...(node.menuIconSrc ? { menuIconSrc: node.menuIconSrc } : {})}
        >
          {content}
        </AddonNodeFrame>
      ) : (
        content
      );
    },
  ]),
);

function UnknownWorkflowNode({ id, type }: NodeProps<WorkflowNode>) {
  const { deleteElements } = useReactFlow<WorkflowNode>();
  return (
    <article className="w-64 space-y-2 rounded border border-dashed border-border bg-card p-3 text-sm">
      <strong>此节点来自未安装的插件</strong>
      <p className="break-all text-xs text-muted-foreground">{type}</p>
      <button
        type="button"
        className="nodrag rounded border border-border px-2 py-1 text-xs"
        onClick={() => void deleteElements({ nodes: [{ id }] })}
      >
        删除节点
      </button>
    </article>
  );
}

const knownNodeTypes: NodeTypes = {
  ...addonNodeTypes,
  "midjourney-generator": MidjourneyNode,
  "midjourney-result": MidjourneyNode,
  "image-input": ImageInputNode,
  "layer-frame": LayerFrameNode,
  "image-generator": GenerationNode,
  "video-generator": GenerationNode,
  "image-preview": ImagePreviewNode,
  text: TextNode,
};

export const nodeTypes: NodeTypes = new Proxy(knownNodeTypes, {
  get(target, property, receiver) {
    if (typeof property !== "string")
      return Reflect.get(target, property, receiver);
    return Reflect.get(target, property, receiver) ?? UnknownWorkflowNode;
  },
});

const generationAddonTypes = new Set(
  addonNodes
    .filter((addon) => addon.canvasFrame === "generation")
    .map((addon) => addon.type),
);

export function SelectedGenerationComposer({
  hideToolbar = false,
  nodeDragging = false,
}: { hideToolbar?: boolean; nodeDragging?: boolean }) {
  const { overlayBlocked, layerFrames } = useWorkflowCanvas();
  const node = useStore((state) => {
    if (layerFrames?.editingFrameId)
      return state.nodeLookup.get(layerFrames.editingFrameId) as
        | InternalNode<WorkflowNode>
        | undefined;
    if (state.userSelectionActive) return;
    let selected: WorkflowNode | undefined;
    for (const candidate of state.nodes as WorkflowNode[]) {
      if (!candidate.selected) continue;
      if (selected) return;
      selected = candidate;
    }
    if (selected)
      return state.nodeLookup.get(selected.id) as InternalNode<WorkflowNode>;
  });
  if (!node || overlayBlocked) return null;
  if (node.type === "text") {
    return (
      <TextNodeOverlay
        key={node.id}
        node={node}
        hidden={
          hideToolbar || nodeDragging || !!node.dragging || !!node.resizing
        }
      />
    );
  }
  return (
    <GenerationComposerOverlay
      key={node.id}
      node={node}
      hideToolbar={hideToolbar}
      dragging={nodeDragging || node.dragging === true}
    />
  );
}

function TextNodeOverlay({
  node,
  hidden,
}: { node: InternalNode<WorkflowNode>; hidden: boolean }) {
  const {
    composerBoundaryRef,
    editingTextNodeId,
    setEditingTextNodeId,
    updateTextNodeContent,
    textGeneration,
  } = useWorkflowCanvas();
  const [boundary, setBoundary] = useState<HTMLDivElement | null>(null);
  useLayoutEffect(
    () => setBoundary(composerBoundaryRef?.current ?? null),
    [composerBoundaryRef],
  );
  const viewport = useViewport();
  if (!boundary || hidden || editingTextNodeId === node.id) return null;
  const { x, y } = node.internals.positionAbsolute;
  const width = node.width ?? node.measured.width ?? textNodeSize.width;
  const height = node.height ?? node.measured.height ?? textNodeSize.height;
  const center = viewport.x + (x + width / 2) * viewport.zoom;
  const top = viewport.y + y * viewport.zoom;
  return createPortal(
    <ComposerBoundaryContext.Provider
      value={composerBoundaryRef ? { boundaryRef: composerBoundaryRef } : null}
    >
      <TextSelectionToolbar
        x={center}
        top={workflowToolbarAnchorTop(top, viewport.zoom)}
        text={node.data.text ?? ""}
        onEdit={() => setEditingTextNodeId?.(node.id)}
        onClear={() => {
          textGeneration?.cancel(node.id);
          updateTextNodeContent?.(node.id, "");
        }}
      />
      <TextGeneratorComposer
        id={node.id}
        data={node.data}
        position={{ x: center, y: top + height * viewport.zoom + 8 }}
      />
    </ComposerBoundaryContext.Provider>,
    boundary,
  );
}

function GenerationComposerOverlay({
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
    actions,
    refreshImageActions,
    imageModels,
    openImageTools,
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
    appendImage,
  } = useWorkflowCanvas();
  const [settings, setSettings] = useState<{
    entry: "layout" | ImageAction;
    trigger: HTMLElement;
    open: boolean;
  }>();
  const { preference, setPreference } = useSelectionTools();
  const goToImageTools = (action?: ImageAction) => {
    void openImageTools?.(action).catch((error) =>
      setActionError(
        sanitizeErrorMessage(error, "画布保存失败，无法打开设置。"),
      ),
    );
  };
  const [decompositionAssetId, setDecompositionAssetId] = useState<string>();
  const [upscalePanelState, setUpscalePanel] = useState<{
    assetId: string;
    source: ImageActionSource;
    prepared: PreparedImageAction;
    nodeId: string;
    error?: string;
  }>();
  const upscalePanel =
    upscalePanelState?.nodeId === node.id ? upscalePanelState : undefined;
  const { lastResolution, saveLastResolution } = useLastUpscaleResolution();
  const [editor, setEditor] = useState<{ assetId: string }>();
  const [mjMenuOpen, setMjMenuOpen] = useState(false);
  const [mjEditing, setMjEditing] = useState(false);
  // Reset the local editor when selection or its submitted job changes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: These identity changes invalidate the editor session.
  useEffect(() => setMjEditing(false), [node.id, node.data.jobId]);
  const [comparison, setComparison] = useState<ImageComparePair>();
  const [regionEdit, setRegionEdit] = useState<{
    operation: Exclude<ImageAction, "decompose" | "upscale">;
    assetId: string;
  }>();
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
  const viewport = useViewport();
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

  const toast = useToast(true)?.toast;
  if (composerBoundaryRef && !portalTarget) return null;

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
    const edge = edgesRef.current.find((edge) => edge.target === node.id);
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
    !regionEdit &&
    !decompositionAssetId &&
    !upscalePanel &&
    !hideToolbar &&
    !dragging &&
    !node.resizing &&
    !isEditingFrame &&
    (toolbarAssetId || compositeFrame);
  const compareSource =
    showSelectionToolbar && !video
      ? resolveNodeCompareSource(node, nodesRef.current, edgesRef.current)
      : null;
  const position = {
    x: viewport.x + (x + size.width / 2) * viewport.zoom,
    y: bottom + 8,
  };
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
  const AddonNode = addonNodeTypes[node.type];
  return createPortal(
    <ComposerBoundaryContext.Provider
      value={composerBoundaryRef ? { boundaryRef: composerBoundaryRef } : null}
    >
      {portalTarget && isEditingFrame && inViewport && (
        <LayerFrameToolbar
          node={node}
          selected={activeLayer}
          x={position.x}
          top={top}
          toolbarTop={toolbarTop}
          right={viewport.x + (x + size.width) * viewport.zoom}
        />
      )}
      {isEditingFrame && !inViewport && (
        <div className="pointer-events-auto absolute left-1/2 top-3 flex -translate-x-1/2 items-center gap-2 rounded-lg border bg-card px-3 py-2 text-sm shadow-card">
          正在编辑图层
          <button
            type="button"
            className="underline"
            onClick={layerFrames.exitEdit}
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
      {portalTarget && showSelectionToolbar && (
        <SelectionToolbar
          x={position.x}
          top={toolbarTop}
          assetId={toolbarAssetId ?? ""}
          mimeType={image?.mimeType}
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
          onAction={(action, trigger) => {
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
            const source = actions?.[action];
            const adapter = imageActionAdapters.find(
              (item) => item.sourceType === source?.type,
            );
            if (action === "upscale") {
              const binding = imageEraseBindingSchema.safeParse(source).data;
              const model =
                binding &&
                imageModels?.find(
                  (item) =>
                    item.id === `${binding.connectionId}:${binding.modelId}`,
                );
              if (
                !source ||
                (source.type === "model"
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
                (source?.type === "model" || (!source && action !== "cutout"))
              ) {
                setRegionEdit({ assetId, operation: action });
                return;
              }
              if (!source || (!adapter && action !== "upscale")) {
                openSettings(action);
                return;
              }
              if (
                !runImageAction ||
                !assetId ||
                nodesRef.current.some(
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
                  const prepared = await adapter?.prepare(
                    accessToken,
                    action,
                    source,
                  );
                  preparingSource = false;
                  if (action === "upscale") {
                    if (prepared?.paramsPanel) {
                      setEditor(undefined);
                      setRegionEdit(undefined);
                      setDecompositionAssetId(undefined);
                      setUpscalePanel({
                        assetId,
                        source,
                        prepared,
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
                        source,
                      },
                      undefined,
                      { targetAspectRatio, ...(prepared ? { prepared } : {}) },
                    );
                  } else if (prepared?.createMask) {
                    const nextRegion = { assetId, operation: action };
                    setPreparation({
                      key: stableKey([nextRegion, source, accessToken]),
                      result: prepared,
                    });
                    setRegionEdit(nextRegion);
                  } else
                    await runImageAction({
                      kind: action,
                      sourceNodeId: node.id,
                      imageAssetId: assetId,
                      source,
                    });
                } catch (error) {
                  if (action === "upscale" && preparingSource)
                    openSettings(action, trigger);
                  setFailedAction(action);
                  setActionError(
                    sanitizeErrorMessage(error, "图片工具无法提交。"),
                  );
                } finally {
                  busy.current = false;
                  setPreparingAction(null);
                }
              })();
            });
          }}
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
          top={bottom + 8}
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
          imageModels={imageModels}
          globalActions={actions}
          refreshImageActions={refreshImageActions}
          openImageTools={goToImageTools}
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
      {isMidjourney &&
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
