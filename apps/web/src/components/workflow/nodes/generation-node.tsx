import { GenerationOverlay } from "@/components/ui/motif/generation-overlay";
import { VideoPreview } from "@/components/ui/motif/video-preview";
import { assetDownloadUrl } from "@/lib/local-media-url";
import { getImageDisplayDimensions } from "@/lib/media-display-dimensions";
import { getVideoDisplayDimensions } from "@/lib/media-display-dimensions";
import type { NodeProps } from "@xyflow/react";
import { isMidjourneyModelId, workflowMidjourneyOutput } from "@zora/shared";
import { Download, Image as ImageIcon, Sparkles, Video } from "lucide-react";
import type { ReactNode } from "react";
import { useNodeAuthoritativeSize } from "../hooks/use-sync-node-handle-internals";
import { workflowVideoSrc } from "../hooks/use-workflow-media";
import type { WorkflowNode } from "../types";
import { useWorkflowCanvas } from "../workflow-context";
import { ImageMarkerBadges } from "./image-marker-editor";
import {
  WorkflowNodeFrame,
  WorkflowNodeResizer,
  WorkflowPort,
} from "./workflow-node-frame";
import {
  WORKFLOW_NODE_LABEL_GAP,
  WORKFLOW_NODE_LABEL_HEIGHT,
  WORKFLOW_TOOLBAR_GAP,
  WorkflowNodeLabel,
} from "./workflow-node-label";
import { WorkflowOriginalImageButton } from "./workflow-original-image-button";
import { WorkflowPreviewImage } from "./workflow-preview-image";

export function GenerationNode(props: NodeProps<WorkflowNode>) {
  const isVideo = props.type === "video-generator";
  const mjResult = workflowMidjourneyOutput(props.data)?.result;
  const midjourney =
    !isVideo && (isMidjourneyModelId(props.data.model) || mjResult);
  return (
    <GenerationFrame
      node={props}
      isVideo={isVideo}
      header={
        midjourney ? (
          <div translate="no" className="notranslate">
            <WorkflowNodeLabel
              icon={<Sparkles size={14} aria-hidden="true" />}
              label={[
                "Midjourney",
                mjResult?.resultKind === "grid" ? "四宫格" : undefined,
                props.data.mjProgress,
              ]
                .filter(Boolean)
                .join(" · ")}
            />
          </div>
        ) : undefined
      }
      ports={
        <>
          <WorkflowPort
            type="target"
            id="image"
            title="输入图片"
            connectable={props.isConnectable}
          />
          {!isVideo && (
            <WorkflowPort
              type="source"
              id="image"
              title="输出图片"
              connectable={props.isConnectable}
            />
          )}
        </>
      }
    />
  );
}

export function generationFrameSize(
  { data, width, height }: Pick<WorkflowNode, "data" | "width" | "height">,
  isVideo: boolean,
) {
  const defaultSize = isVideo
    ? getVideoDisplayDimensions(data.aspectRatio ?? "16:9")
    : getImageDisplayDimensions(data.aspectRatio ?? "1:1");
  return {
    width: width && width > 0 ? width : defaultSize.width,
    height: height && height > 0 ? height : defaultSize.height,
  };
}

export function GenerationFrame({
  node,
  isVideo = false,
  ports,
  observeHandleMutations,
  header,
}: {
  node: NodeProps<WorkflowNode>;
  isVideo?: boolean;
  ports: ReactNode;
  observeHandleMutations?: boolean;
  header?: ReactNode;
}) {
  const { selectOutput, runNode, retrySavedDownload, agentSyncNodeIds } =
    useWorkflowCanvas();
  const { id, data, selected } = node;
  const fallback = generationFrameSize(node, isVideo);
  const size = useNodeAuthoritativeSize(id, fallback.width, fallback.height);
  const activeOutput = data.outputs?.find(
    (output) => output.id === data.currentOutputId,
  );
  const hasPreview = Boolean(activeOutput);
  const isVideoOutput = activeOutput?.mimeType.startsWith("video/");
  const loading = data.status === "queued" || data.status === "running";
  const failed = data.status === "failed";
  const downloading = data.status === "running" && data.mjProgress === "下载中";
  const retry =
    failed && data.recoverableDownloadJobId ? (
      <div className="nodrag nopan absolute inset-x-3 top-3 space-y-2 rounded-md bg-card/95 p-2 text-xs">
        <p role="alert" className="text-destructive">
          {data.error ?? "成图已生成但本地下载失败，请检查出站代理设置。"}
        </p>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="rounded bg-primary px-2 py-1 text-primary-foreground"
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              void retrySavedDownload?.(id);
            }}
          >
            重新下载图片（不扣费）
          </button>
          <button
            type="button"
            className="rounded px-2 py-1 hover:bg-muted"
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              runNode(id);
            }}
          >
            放弃旧图并重新生成
          </button>
        </div>
      </div>
    ) : failed ? (
      <div className="nodrag nopan absolute inset-x-3 top-3 flex items-center justify-between gap-2 rounded-md bg-card/95 p-2 text-xs">
        <p role="alert" className="min-w-0 text-destructive">
          {data.error ?? "生成失败"}
        </p>
        <button
          className="shrink-0 rounded px-2 py-1 hover:bg-muted"
          type="button"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            runNode(id);
          }}
        >
          {data.uncertainJobId ? "核对后重新生成" : "重试"}
        </button>
      </div>
    ) : null;
  return (
    <WorkflowNodeFrame
      data-generator-kind={isVideo ? "video" : "image"}
      data-agent-syncing={agentSyncNodeIds?.has(id) || undefined}
      style={size}
      observeHandleMutations={observeHandleMutations}
      header={
        header ?? (
          <WorkflowNodeLabel
            icon={
              isVideo ? (
                <Video size={14} aria-hidden="true" />
              ) : (
                <ImageIcon size={14} aria-hidden="true" />
              )
            }
            label={isVideo ? "视频" : "图片"}
          />
        )
      }
    >
      <WorkflowNodeResizer selected={selected} />
      {ports}
      {isVideo && (
        <WorkflowPort type="source" id="frame" connectable={false} hidden />
      )}
      {agentSyncNodeIds?.has(id) && (
        <span className="workflow-agent-sync-label">助手同步中</span>
      )}
      <div className="workflow-generator-preview" data-empty={!hasPreview}>
        <GenerationOverlay
          pending={loading}
          failed={failed}
          seed={id}
          mediaSrc={activeOutput?.assetId}
          loadingLabel={loading ? "生成状态" : undefined}
          loadingText={
            data.status === "queued"
              ? "排队中"
              : downloading
                ? "正在下载成图"
                : "生成中"
          }
          failureLabel={hasPreview && !failed ? "媒体加载失败" : undefined}
          overlay={retry}
          className="size-full rounded-[inherit]"
        >
          {activeOutput && isVideoOutput ? (
            <VideoPreview
              key={activeOutput.id}
              src={workflowVideoSrc(
                activeOutput.assetId,
                activeOutput.videoUrl,
              )}
              selected={selected}
            />
          ) : activeOutput?.mimeType.startsWith("image/") ? (
            <WorkflowPreviewImage
              key={activeOutput.assetId}
              assetId={activeOutput.assetId}
              mimeType={activeOutput.mimeType}
              adaptive
              imageWidth={activeOutput.width}
              imageHeight={activeOutput.height}
              alt="生成结果"
              className="h-full w-full object-contain"
            />
          ) : null}
          {!isVideoOutput && activeOutput?.mimeType.startsWith("image/") && (
            <ImageMarkerBadges
              data={data}
              aspectRatio={`${activeOutput.width}:${activeOutput.height}`}
            />
          )}
        </GenerationOverlay>
      </div>
      {selected && (!isVideoOutput || !isVideo) && (
        <div
          className={`nodrag nowheel absolute left-3 right-3 flex items-end justify-between gap-2 ${isVideoOutput ? "" : "bottom-3"}`}
          style={
            isVideoOutput
              ? {
                  bottom: `calc(100% + ${WORKFLOW_NODE_LABEL_HEIGHT}px + max(${WORKFLOW_NODE_LABEL_GAP}px, ${WORKFLOW_NODE_LABEL_GAP}px / var(--workflow-zoom, 1)) + ${WORKFLOW_TOOLBAR_GAP}px / var(--workflow-zoom, 1))`,
                }
              : undefined
          }
        >
          {data.outputs && data.outputs.length > 1 && (
            <div className="flex gap-1 overflow-x-auto rounded-xl bg-card/95 p-1 shadow-card">
              {data.outputs.map((output, index) => (
                <button
                  key={output.id}
                  type="button"
                  onClick={() => selectOutput(id, output.id)}
                  aria-label={`选择第 ${index + 1} 个生成结果`}
                  aria-pressed={output.id === data.currentOutputId}
                  className={`size-10 shrink-0 overflow-hidden rounded-lg border text-xs ${output.id === data.currentOutputId ? "border-foreground" : "border-border"}`}
                >
                  {output.mimeType.startsWith("image/") ? (
                    <WorkflowPreviewImage
                      assetId={output.assetId}
                      mimeType={output.mimeType}
                      size={256}
                      alt=""
                      className="size-full object-cover"
                    />
                  ) : (
                    index + 1
                  )}
                </button>
              ))}
            </div>
          )}
          {!isVideo && activeOutput?.mimeType.startsWith("image/") && (
            <div className="ml-auto">
              <WorkflowOriginalImageButton
                assetId={activeOutput.assetId}
                alt="生成结果"
              />
            </div>
          )}
          {isVideoOutput && activeOutput && (
            <a
              className="ml-auto inline-flex items-center gap-1 rounded-lg bg-card/95 px-2 py-1.5 text-xs text-muted-foreground shadow-card hover:text-foreground"
              href={assetDownloadUrl(activeOutput.assetId)}
              download="video.mp4"
            >
              <Download size={12} />
              下载视频
            </a>
          )}
        </div>
      )}
    </WorkflowNodeFrame>
  );
}
