import { useToast } from "@/components/toast";
import { GenerationOverlay } from "@/components/ui/motif/generation-overlay";
import { sanitizeErrorMessage } from "@/lib/error-message";
import { getImageDisplayDimensions } from "@/lib/media-display-dimensions";
import { type NodeProps, useStore } from "@xyflow/react";
import type { LayerFrameItem } from "@zora/shared";
import { Layers } from "lucide-react";
import {
  type CSSProperties,
  type PointerEvent,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  useNodeAuthoritativeSize,
  useSyncNodeHandleInternals,
} from "../hooks/use-sync-node-handle-internals";
import {
  WorkflowNodeResizer,
  WorkflowPort,
} from "../nodes/workflow-node-frame";
import { WorkflowNodeLabel } from "../nodes/workflow-node-label";
import { WorkflowOriginalImageButton } from "../nodes/workflow-original-image-button";
import type { WorkflowNode } from "../types";
import { useWorkflowCanvas } from "../workflow-context";
import { containsCenter } from "./layer-frame-geometry";
import { LayerFrameItemImage, layerStyle } from "./layer-frame-item";

import { ensurePersistedLayerFrame } from "./use-layer-frame-composite";

const corners = [
  { left: true, top: true },
  { left: false, top: true },
  { left: true, top: false },
  { left: false, top: false },
];

export function LayerFrameNode({
  id,
  data,
  selected,
  width,
  height,
}: NodeProps<WorkflowNode>) {
  const { layerFrames, runImageAction, nodesRef, persistNow } =
    useWorkflowCanvas();
  const toast = useToast(true)?.toast;
  const [originalError, setOriginalError] = useState("");
  const zoom = useStore((state) => state.transform[2]);
  const [draft, setDraft] = useState<LayerFrameItem>();
  const gesture = useRef<{
    x: number;
    y: number;
    layer: LayerFrameItem;
    corner?: (typeof corners)[number] | undefined;
  }>(undefined);
  const canvasWidth = data.canvasWidth ?? 1;
  const canvasHeight = data.canvasHeight ?? 1;
  const size = getImageDisplayDimensions(data.aspectRatio ?? "1:1");
  const { width: stageWidth, height: stageHeight } = useNodeAuthoritativeSize(
    id,
    width ?? size.width,
    height ?? size.height,
  );
  const frameRef = useRef<HTMLDivElement>(null);
  useSyncNodeHandleInternals(frameRef, { nodeId: id });
  const ready = data.status === "succeeded";
  const isEditing = ready && layerFrames?.editingFrameId === id;
  useEffect(() => {
    if (isEditing) return;
    gesture.current = undefined;
    setDraft(undefined);
  }, [isEditing]);
  const selectedLayer =
    isEditing && layerFrames?.selectedLayer?.frameNodeId === id
      ? data.layers?.find(
          (item) => item.id === layerFrames.selectedLayer?.layerId,
        )
      : undefined;

  function begin(
    event: PointerEvent,
    layer: LayerFrameItem,
    corner?: (typeof corners)[number],
  ) {
    if (!isEditing || event.button !== 0) return;
    layerFrames?.commit();
    event.stopPropagation();
    layerFrames?.selectLayer({ frameNodeId: id, layerId: layer.id });
    if (layer.locked) return;
    event.currentTarget
      .closest(".layer-frame")
      ?.setPointerCapture(event.pointerId);
    gesture.current = { x: event.clientX, y: event.clientY, layer, corner };
  }

  function candidate(event: PointerEvent): LayerFrameItem | undefined {
    const start = gesture.current;
    if (!start) return;
    const scale = canvasWidth / (zoom * stageWidth);
    const dx = (event.clientX - start.x) * scale;
    const dy =
      ((event.clientY - start.y) * canvasHeight) / (zoom * stageHeight);
    const { layer, corner } = start;
    if (!corner) return { ...layer, x: layer.x + dx, y: layer.y + dy };
    const factor = Math.max(
      1 / Math.min(layer.width, layer.height),
      1 +
        ((corner.left ? -dx : dx) * layer.width +
          (corner.top ? -dy : dy) * layer.height) /
          (layer.width ** 2 + layer.height ** 2),
    );
    return {
      ...layer,
      width: layer.width * factor,
      height: layer.height * factor,
      x: layer.x + (corner.left ? layer.width * (1 - factor) : 0),
      y: layer.y + (corner.top ? layer.height * (1 - factor) : 0),
    };
  }

  function clear() {
    gesture.current = undefined;
    setDraft(undefined);
  }

  const outside = (layer: LayerFrameItem) =>
    !containsCenter(
      { x: 0, y: 0, width: canvasWidth, height: canvasHeight },
      layer,
    );
  const detaching =
    isEditing && draft && !gesture.current?.corner && outside(draft);
  const outlinedLayer = isEditing ? (draft ?? selectedLayer) : undefined;
  const drops = layerFrames?.dropTargetFrameId === id;
  return (
    <div
      ref={frameRef}
      className="layer-frame relative"
      style={
        {
          width: stageWidth,
          height: stageHeight,
          "--workflow-zoom": zoom,
        } as CSSProperties
      }
      onDoubleClick={(event) => {
        if (!ready || isEditing) return;
        event.stopPropagation();
        layerFrames?.enterEdit(id);
      }}
      onPointerMove={(event) => {
        if (isEditing && gesture.current) setDraft(candidate(event));
      }}
      onPointerUp={(event) => {
        const next = candidate(event);
        if (
          isEditing &&
          next &&
          gesture.current &&
          (draft ||
            next.x !== gesture.current.layer.x ||
            next.y !== gesture.current.layer.y)
        )
          layerFrames?.finishLayerDrag(
            id,
            next,
            !gesture.current.corner && outside(next),
          );
        clear();
      }}
      onPointerCancel={clear}
      onLostPointerCapture={clear}
    >
      <WorkflowNodeLabel
        icon={<Layers size={14} aria-hidden="true" />}
        label="图层"
        count={data.layers?.length ?? 0}
        interactive
        className={
          isEditing
            ? "nodrag nopan cursor-pointer hover:text-foreground"
            : undefined
        }
        onClick={isEditing ? () => layerFrames?.selectLayer(null) : undefined}
      />
      <WorkflowNodeResizer selected={selected && !isEditing} />
      <div
        className={`layer-frame-stage isolate z-0 absolute inset-0 overflow-hidden rounded-sm bg-muted ${isEditing ? "nodrag nopan ring-2 ring-primary" : "ring-1 ring-border"}`}
        style={{
          backgroundImage:
            "conic-gradient(var(--color-border) 25%, transparent 0 50%, var(--color-border) 0 75%, transparent 0)",
          backgroundSize: "16px 16px",
        }}
        onPointerDown={(event) => {
          if (isEditing && event.target === event.currentTarget)
            layerFrames?.selectLayer(null);
        }}
      >
        {data.layers
          ?.filter((layer) => layer.visible)
          .map((layer) => {
            const current = isEditing && draft?.id === layer.id ? draft : layer;
            const style = {
              ...layerStyle(current, canvasWidth, canvasHeight),
              zIndex: layer.zIndex,
            };
            return isEditing ? (
              <button
                key={layer.id}
                type="button"
                className="absolute touch-none border-0 p-0"
                aria-label={layer.name}
                style={style}
                onPointerDown={(event) => begin(event, layer)}
                onClick={(event) => {
                  if (event.detail === 0)
                    layerFrames?.selectLayer({
                      frameNodeId: id,
                      layerId: layer.id,
                    });
                }}
              >
                <LayerFrameItemImage layer={layer} />
              </button>
            ) : (
              <div
                key={layer.id}
                className="pointer-events-none absolute"
                style={style}
              >
                <LayerFrameItemImage layer={layer} />
              </div>
            );
          })}
        {!ready ? (
          <GenerationOverlay
            pending={data.status === "queued" || data.status === "running"}
            seed={id}
            loadingLabel={
              data.status === "running" ? "正在拆图层…" : "拆图层排队中…"
            }
            failed={data.status === "failed"}
            className="absolute inset-0"
            overlay={
              data.status === "failed" ? (
                <div className="absolute inset-0 grid place-content-center gap-2 p-3 text-center text-xs">
                  <p role="alert" className="text-destructive">
                    {data.error ?? "拆图层失败"}
                  </p>
                  <button
                    type="button"
                    className="nodrag nopan rounded bg-card p-2"
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={(event) => {
                      event.stopPropagation();
                      if (data.imageAction)
                        void runImageAction?.(data.imageAction, id);
                    }}
                  >
                    {data.uncertainJobId ? "核对后重新生成" : "重试"}
                  </button>
                </div>
              ) : null
            }
          />
        ) : (
          !data.layers?.length && (
            <div className="grid h-full place-content-center gap-2 p-3 text-center text-sm text-muted-foreground">
              暂无图层，可从画布拖入图片
            </div>
          )
        )}
      </div>
      <div className="layer-frame-drag-overlay z-10 pointer-events-none absolute inset-0 overflow-visible">
        {outlinedLayer?.visible && !outlinedLayer.locked && (
          <div
            className={`absolute outline outline-primary ${detaching ? "outline-dashed" : ""}`}
            style={layerStyle(outlinedLayer, canvasWidth, canvasHeight)}
          >
            {corners.map((corner) => (
              <button
                key={`${corner.left}:${corner.top}`}
                type="button"
                aria-label="缩放图层"
                className="nodrag nopan pointer-events-auto absolute size-2.5 touch-none rounded-full border border-primary bg-card"
                style={{
                  [corner.left ? "left" : "right"]: -5,
                  [corner.top ? "top" : "bottom"]: -5,
                }}
                onPointerDown={(event) => begin(event, outlinedLayer, corner)}
              />
            ))}
            {detaching && (
              <span className="absolute left-1/2 top-full mt-2 -translate-x-1/2 whitespace-nowrap rounded bg-card px-2 py-1 text-xs">
                松手移出画板
              </span>
            )}
          </div>
        )}
      </div>
      {drops && (
        <div className="pointer-events-none absolute inset-0 z-20 grid place-content-center rounded border-2 border-primary bg-primary/10 text-sm">
          松手加入画板
        </div>
      )}
      {selected && !isEditing && ready && layerFrames && persistNow && (
        <div
          className="nodrag nowheel absolute bottom-3 right-3 z-20"
          onDoubleClick={(event) => event.stopPropagation()}
        >
          <WorkflowOriginalImageButton
            assetId={data.assetId ?? ""}
            alt={data.label}
            resolveAssetId={async () => {
              setOriginalError("");
              try {
                return await ensurePersistedLayerFrame(
                  id,
                  () => nodesRef.current.find((node) => node.id === id),
                  layerFrames.ensureFresh,
                  persistNow,
                );
              } catch (error) {
                const message = sanitizeErrorMessage(
                  error,
                  "无法更新图层合成图。",
                );
                if (toast) toast(message, "error");
                else setOriginalError(message);
              }
            }}
          />
        </div>
      )}
      {originalError && !isEditing && (
        <output className="pointer-events-none absolute top-2 left-2 z-20 rounded bg-card/95 px-2 py-1 text-xs">
          {originalError}
        </output>
      )}
      <WorkflowPort type="source" id="image" connectable={ready} />
    </div>
  );
}
