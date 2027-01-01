import { GenerationOverlay } from "@/components/ui/motif/generation-overlay";
import { getImageDisplayDimensions } from "@/lib/media-display-dimensions";
import type { NodeProps } from "@xyflow/react";
import { ArrowUpFromLine, Image as ImageIcon } from "lucide-react";
import { useRef, useState } from "react";
import { useNodeAuthoritativeSize } from "../hooks/use-sync-node-handle-internals";
import type { WorkflowNode } from "../types";
import { workflowInputMimeType } from "../utils/canvas-images";
import { useWorkflowCanvas } from "../workflow-context";
import { ImageMarkerBadges } from "./image-marker-editor";
import {
  WorkflowNodeFrame,
  WorkflowNodeResizer,
  WorkflowPort,
} from "./workflow-node-frame";
import { WorkflowNodeLabel } from "./workflow-node-label";
import { WorkflowOriginalImageButton } from "./workflow-original-image-button";
import { WorkflowPreviewImage } from "./workflow-preview-image";

const previewLoadError = "图片加载失败，请重新上传。";

export function ImageInputNode({
  id,
  data,
  selected,
  width,
  height,
}: NodeProps<WorkflowNode>) {
  const [failedAssetId, setFailedAssetId] = useState<string>();
  const inputRef = useRef<HTMLInputElement>(null);
  const { uploadImage, updateNodeData, runImageAction, agentSyncNodeIds } =
    useWorkflowCanvas();
  const defaultSize = getImageDisplayDimensions(data.aspectRatio ?? "1:1");
  const size = useNodeAuthoritativeSize(
    id,
    width ?? defaultSize.width,
    height ?? defaultSize.height,
  );
  const action = data.imageAction;
  const pending =
    data.uploading === true ||
    (action && (data.status === "queued" || data.status === "running"));
  const failed = data.status === "failed" || Boolean(data.error);
  const actionLabel =
    action?.kind === "expand"
      ? "扩图"
      : action?.kind === "upscale"
        ? "高清"
        : "处理图片";
  const status = data.uploading
    ? "正在上传"
    : data.status === "running"
      ? action?.kind === "upscale"
        ? "正在高清处理…"
        : `正在${actionLabel}…`
      : `${actionLabel}排队中…`;
  const overlay = (
    <>
      {action && (data.status === "failed" || data.status === "idle") && (
        <div className="absolute inset-0 flex items-center justify-center">
          <button
            type="button"
            className="nodrag nopan rounded-md border border-border bg-card px-3 py-1.5 text-sm hover:bg-muted"
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              void runImageAction?.(action, id);
            }}
          >
            {data.uncertainJobId ? "核对后重新生成" : "重试"}
          </button>
        </div>
      )}
      {data.error && (
        <p
          role="alert"
          className="absolute inset-x-3 bottom-3 rounded-md bg-card/95 p-2 text-xs text-destructive"
        >
          {data.error}
        </p>
      )}
    </>
  );
  return (
    <WorkflowNodeFrame
      data-node-kind="image-input"
      data-agent-syncing={agentSyncNodeIds?.has(id) || undefined}
      style={size}
      header={
        <WorkflowNodeLabel
          icon={<ImageIcon size={14} aria-hidden="true" />}
          label="图片"
        />
      }
    >
      <WorkflowNodeResizer selected={selected} />
      <div
        className="workflow-generator-preview"
        data-empty={!data.assetId && !data.imageUrl}
      >
        <GenerationOverlay
          pending={Boolean(pending)}
          failed={failed}
          seed={id}
          mediaSrc={data.assetId ?? data.imageUrl}
          loadingLabel={pending ? status : undefined}
          overlay={overlay}
          className="size-full rounded-[inherit]"
        >
          {data.assetId &&
          (failedAssetId !== data.assetId || data.uploading === true) ? (
            <WorkflowPreviewImage
              key={data.assetId}
              assetId={data.assetId}
              mimeType={workflowInputMimeType(data)}
              adaptive
              alt={data.fileName ?? "已上传图片"}
              className="h-full w-full object-contain"
              onLoad={({ currentTarget: { naturalWidth, naturalHeight } }) => {
                if (naturalWidth <= 0 || naturalHeight <= 0) return;
                const clearPreviewError = data.error === previewLoadError;
                if (clearPreviewError || !data.aspectRatio) {
                  updateNodeData(id, {
                    ...(clearPreviewError ? { error: undefined } : {}),
                    ...(!data.aspectRatio
                      ? { aspectRatio: `${naturalWidth}:${naturalHeight}` }
                      : {}),
                  });
                }
              }}
              onError={() => {
                setFailedAssetId(data.assetId);
                updateNodeData(id, {
                  imageUrl: undefined,
                  error: previewLoadError,
                });
              }}
            />
          ) : !data.assetId && data.imageUrl ? (
            <img
              src={data.imageUrl}
              alt={data.fileName ?? "已上传图片"}
              className="h-full w-full object-contain"
            />
          ) : !action && !pending ? (
            <button
              type="button"
              onClick={() => inputRef.current?.click()}
              className="nodrag nopan flex h-full w-full flex-col items-center justify-center gap-2 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <ArrowUpFromLine size={18} aria-hidden="true" />
              上传图片
            </button>
          ) : null}
          {(data.assetId ? failedAssetId !== data.assetId : data.imageUrl) && (
            <ImageMarkerBadges data={data} aspectRatio={data.aspectRatio} />
          )}
        </GenerationOverlay>
        <input
          ref={inputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            if (file) uploadImage(id, file);
            event.currentTarget.value = "";
          }}
        />
      </div>
      {selected && data.assetId && failedAssetId !== data.assetId && (
        <div className="nodrag nowheel absolute bottom-3 right-3">
          <WorkflowOriginalImageButton
            assetId={data.assetId}
            alt={data.fileName ?? "已上传图片"}
          />
        </div>
      )}
      {agentSyncNodeIds?.has(id) && (
        <span className="workflow-agent-sync-label">助手同步中</span>
      )}
      <WorkflowPort type="target" id="lineage" connectable={false} hidden />
      <WorkflowPort type="source" id="image" title="输出图片" />
    </WorkflowNodeFrame>
  );
}
