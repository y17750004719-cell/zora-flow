import { useToast } from "@/components/toast";
import { sanitizeErrorMessage } from "@/lib/error-message";
import { getImageDisplayDimensions } from "@/lib/media-display-dimensions";
import type { NodeProps } from "@xyflow/react";
import {
  computeLayerCompositionSignature,
  isLayerFrameCompositeFresh,
} from "@zora/shared";
import { Eye } from "lucide-react";
import { useState } from "react";
import { useNodeAuthoritativeSize } from "../hooks/use-sync-node-handle-internals";
import { ensurePersistedLayerFrame } from "../layer-frame/use-layer-frame-composite";
import type { WorkflowNode } from "../types";
import { useWorkflowCanvas } from "../workflow-context";
import {
  WorkflowNodeFrame,
  WorkflowNodeResizer,
  WorkflowPort,
} from "./workflow-node-frame";
import { WorkflowNodeLabel } from "./workflow-node-label";
import { WorkflowOriginalImageButton } from "./workflow-original-image-button";
import { WorkflowPreviewImage } from "./workflow-preview-image";

export function ImagePreviewNode({
  id,
  data,
  selected,
  width,
  height,
}: NodeProps<WorkflowNode>) {
  const { resolveIncomingImages, edgesRef, nodesRef, layerFrames, persistNow } =
    useWorkflowCanvas();
  const toast = useToast(true)?.toast;
  const [originalError, setOriginalError] = useState("");
  const findFrame = () => {
    const edge = edgesRef.current.find((edge) => edge.target === id);
    return nodesRef.current.find(
      (node) => node.id === edge?.source && node.type === "layer-frame",
    );
  };
  const upstream = findFrame();
  const frameStatus =
    upstream &&
    (computeLayerCompositionSignature(upstream.data) === "empty"
      ? "上游图层画板没有可见图层"
      : !isLayerFrameCompositeFresh(upstream.data)
        ? layerFrames?.compositeFailures?.[upstream.id] ===
          computeLayerCompositionSignature(upstream.data)
          ? "上游图层合成更新失败"
          : "正在更新合成图…"
        : undefined);
  const image = resolveIncomingImages(id)[0];
  const defaultSize = getImageDisplayDimensions("1:1");
  const size = useNodeAuthoritativeSize(
    id,
    width && width > 0 ? width : defaultSize.width,
    height && height > 0 ? height : defaultSize.height,
  );
  return (
    <WorkflowNodeFrame
      aria-label={data.label}
      data-node-kind="image-preview"
      style={size}
      header={
        <WorkflowNodeLabel
          icon={<Eye size={14} aria-hidden="true" />}
          label="预览"
        />
      }
    >
      <WorkflowNodeResizer selected={selected} />
      <WorkflowPort type="target" id="image" title="接收图片" />
      <div className="workflow-generator-preview" data-empty={!image}>
        {image ? (
          <WorkflowPreviewImage
            key={image.assetId}
            assetId={image.assetId}
            mimeType={image.mimeType}
            adaptive
            alt={image.label}
            className="h-full w-full object-contain"
          />
        ) : (
          <span className="sr-only">连接图片节点以预览</span>
        )}
      </div>
      {(originalError || frameStatus) && (
        <output className="pointer-events-none absolute top-2 left-2 rounded bg-card/95 px-2 py-1 text-xs">
          {originalError || frameStatus}
        </output>
      )}
      {selected && image && (
        <div className="nodrag nowheel absolute bottom-3 right-3">
          <WorkflowOriginalImageButton
            assetId={image.assetId}
            alt={image.label}
            resolveAssetId={
              upstream && layerFrames && persistNow
                ? async () => {
                    setOriginalError("");
                    try {
                      return await ensurePersistedLayerFrame(
                        upstream.id,
                        findFrame,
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
                  }
                : undefined
            }
          />
        </div>
      )}
    </WorkflowNodeFrame>
  );
}
