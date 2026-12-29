"use client";

import {
  ChevronRight,
  CircleHelp,
  Eye,
  Globe,
  Image as ImageIcon,
  LoaderCircle,
  Palette,
  Search,
  Video,
  Wrench,
} from "lucide-react";
import React, { useId, useState } from "react";

import {
  type ImageArtifact,
  type ToolBlock,
  type VideoArtifact,
  imageSearchOutputSchema,
  linkPreviewOutputSchema,
  mediaGenerationDetailsSchema,
  publicMediaModel,
  redactMediaDetailText,
} from "@zora/shared";
import { ChatImage } from "./image-lightbox";
import {
  MediaGenerationDetailsView,
  safeImageToolText,
} from "./media-generation-details";
import {
  ImageArtifactCard,
  MediaErrorCard,
  MediaShimmer,
  VideoArtifactCard,
} from "./tool-media-preview";
import { ToolOutputRenderer } from "./tool-output-renderer";
import { sanitizeToolText } from "./tool-sanitize";
import {
  formatParamName,
  getToolConfig,
  getToolSummary,
  isToolFailure,
} from "./utils";
import { WebImageReferenceStrip } from "./web-image-reference-strip";

function ToolIcon({
  type,
  className = "h-3.5 w-3.5",
}: { type: string; className?: string }) {
  const icons: Record<string, React.ComponentType<{ className?: string }>> = {
    eye: Eye,
    globe: Globe,
    image: ImageIcon,
    video: Video,
    palette: Palette,
    search: Search,
    brush: Wrench,
  };
  const Icon = icons[type] ?? Wrench;
  return <Icon aria-hidden="true" className={className} />;
}

export const ToolBlockView = React.memo(function ToolBlockView({
  block,
  accessToken,
  showSummary = true,
  showPreview = true,
}: {
  block: ToolBlock;
  accessToken?: string;
  showSummary?: boolean;
  showPreview?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();
  const config = getToolConfig(block.toolName);
  const completed =
    block.status === "completed" &&
    (block.output?.jobPending !== true ||
      block.output?.jobStatus === "unconfirmed" ||
      block.output?.jobStatus === "canceled" ||
      block.output?.jobStatus === "failed");
  const failed =
    completed && (isToolFailure(block) || block.output?.jobStatus === "failed");
  const unconfirmed = block.output?.jobStatus === "unconfirmed";
  const statusLabel = unconfirmed
    ? "结果待确认"
    : !completed
      ? "运行中"
      : failed
        ? "失败"
        : "已完成";

  const input = block.input;
  const output = block.output;
  const hasInput = Boolean(input && Object.keys(input).length);
  const hasOutput = Boolean(output && Object.keys(output).length);
  const hasDetails = Boolean(
    hasInput || hasOutput || block.outputSummary || block.artifacts?.length,
  );
  const isWebImageTool =
    block.toolName === "image_search" || block.toolName === "link_preview";
  const webOutput =
    showPreview && isWebImageTool && completed
      ? (block.toolName === "image_search"
          ? imageSearchOutputSchema
          : linkPreviewOutputSchema
        ).safeParse(output)
      : undefined;
  const isImageTool = block.toolName === "generate_image";
  const isVideoTool = block.toolName === "generate_video";
  const isMediaTool = isImageTool || isVideoTool;
  const parsedDetails = isMediaTool
    ? mediaGenerationDetailsSchema.safeParse(output?.generationDetails)
    : undefined;
  const details =
    parsedDetails?.success &&
    parsedDetails.data.medium === (isVideoTool ? "video" : "image")
      ? parsedDetails.data
      : undefined;
  const rawSummary = getToolSummary(block.toolName, block.input);
  const summary = sanitizeToolText(rawSummary);
  const modelName = details
    ? (details.modelDisplayName ?? details.model)
    : publicMediaModel(input?.model);
  const recordedRatio = details
    ? details.effective.aspectRatio
    : typeof input?.aspectRatio === "string"
      ? input.aspectRatio
      : typeof input?.aspect_ratio === "string"
        ? input.aspect_ratio
        : undefined;
  const aspectRatio =
    recordedRatio && (!isImageTool || recordedRatio !== "auto")
      ? recordedRatio
      : isVideoTool
        ? "16:9"
        : "1:1";
  const imageArtifact = block.artifacts?.find(
    (artifact): artifact is ImageArtifact => artifact.type === "image",
  );
  const videoArtifact = block.artifacts?.find(
    (artifact): artifact is VideoArtifact => artifact.type === "video",
  );
  const mediaError =
    isMediaTool &&
    completed &&
    !imageArtifact &&
    !videoArtifact &&
    (typeof output?.error === "string" || failed)
      ? isImageTool
        ? safeImageToolText(
            typeof output?.error === "string"
              ? output.error
              : (block.outputSummary ?? "生成失败"),
          )
        : redactMediaDetailText(
            typeof output?.error === "string"
              ? output.error
              : (block.outputSummary ?? "生成失败"),
          )
      : undefined;
  const statusText = isImageTool
    ? safeImageToolText(block.outputSummary)
    : block.outputSummary;
  return (
    <div className="min-w-0 max-w-full space-y-1">
      {showPreview && isWebImageTool && (!completed || webOutput?.success) && (
        <WebImageReferenceStrip
          key={block.toolCallId}
          toolCallId={block.toolCallId}
          running={!completed}
          {...(webOutput?.success ? { output: webOutput.data } : {})}
          {...(accessToken ? { accessToken } : {})}
        />
      )}
      {showPreview && isMediaTool && !completed && (
        <MediaShimmer
          isVideoTool={isVideoTool}
          toolCallId={block.toolCallId}
          aspectRatio={aspectRatio}
          {...(modelName ? { modelName } : {})}
          {...(block.output?.jobPending === true
            ? { statusText: statusText ?? "已提交 · 后台生成中" }
            : block.output?.jobStatus && statusText
              ? { statusText }
              : {})}
        />
      )}
      {showPreview && isMediaTool && output?.jobStatus === "unconfirmed" && (
        <output className="block px-2 text-xs text-muted-foreground">
          {statusText}
        </output>
      )}
      {showPreview && mediaError && (
        <MediaErrorCard isVideoTool={isVideoTool} error={mediaError} />
      )}
      {showPreview && isImageTool && completed && imageArtifact ? (
        <ImageArtifactCard
          artifact={imageArtifact}
          cardTitle={statusText ?? config.label}
          {...(modelName ? { modelName } : {})}
          aspectRatio={aspectRatio}
          hasDetails={hasDetails}
          expanded={expanded}
          detailsId={detailsId}
          onOpenPanel={() => setExpanded((value) => !value)}
          {...(accessToken ? { accessToken } : {})}
        />
      ) : null}
      {showPreview && isVideoTool && completed && videoArtifact && (
        <VideoArtifactCard artifact={videoArtifact} accessToken={accessToken} />
      )}
      {showSummary && (
        <button
          type="button"
          onClick={() => setExpanded((value) => !value)}
          disabled={!hasDetails}
          aria-label={`${summary}，${statusLabel}`}
          aria-busy={!completed}
          aria-expanded={hasDetails ? expanded : undefined}
          aria-controls={hasDetails ? detailsId : undefined}
          title={summary}
          className="flex min-h-8 w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-muted-foreground transition-colors enabled:hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {!completed ? (
            <LoaderCircle
              aria-hidden="true"
              className="h-3.5 w-3.5 shrink-0 motion-safe:animate-spin"
            />
          ) : unconfirmed ? (
            <CircleHelp aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
          ) : null}
          <ToolIcon type={config.icon} className="h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0 flex-1 truncate">{summary}</span>
          {hasDetails && (
            <ChevronRight
              aria-hidden="true"
              className={`h-3.5 w-3.5 shrink-0 transition-transform motion-reduce:transition-none ${expanded ? "rotate-90" : ""}`}
            />
          )}
        </button>
      )}
      {expanded && hasDetails && (
        <section
          id={detailsId}
          // biome-ignore lint/a11y/noNoninteractiveTabindex: Scrollable details need keyboard access.
          tabIndex={0}
          aria-label={`${config.label}详情`}
          className="ml-5 max-h-80 min-w-0 space-y-3 overflow-auto border-l border-border py-2 pl-3 text-xs text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [overflow-wrap:anywhere]"
        >
          {isMediaTool ? (
            <MediaGenerationDetailsView block={block} details={details} />
          ) : (
            <>
              {hasInput && input && (
                <div>
                  <div className="mb-2 font-medium">输入参数</div>
                  <dl className="space-y-2">
                    {Object.entries(input).map(([key, value]) => (
                      <div key={key}>
                        <dt className="text-[11px]">{formatParamName(key)}</dt>
                        <dd className="mt-0.5 whitespace-pre-wrap">
                          {redactMediaDetailText(
                            typeof value === "string"
                              ? value
                              : (JSON.stringify(value, null, 2) ?? ""),
                          ).replace(
                            /\/(?:Users|home|Volumes|private|tmp)\/[^\s]*/g,
                            "[已隐藏]",
                          )}
                        </dd>
                      </div>
                    ))}
                  </dl>
                </div>
              )}
              {hasOutput && output ? (
                <ToolOutputRenderer toolName={block.toolName} output={output} />
              ) : block.outputSummary ? (
                <pre className="whitespace-pre-wrap rounded-md bg-muted/50 p-3 font-mono text-xs leading-5">
                  {redactMediaDetailText(block.outputSummary).replace(
                    /\/(?:Users|home|Volumes|private|tmp)\/[^\s]*/g,
                    "[已隐藏]",
                  )}
                </pre>
              ) : null}
            </>
          )}
          {!isImageTool &&
            block.artifacts?.map((artifact) =>
              artifact.type === "image" ? (
                <ChatImage
                  key={artifact.url}
                  src={artifact.url}
                  alt={
                    isMediaTool && artifact.title
                      ? redactMediaDetailText(artifact.title)
                      : (artifact.title ?? "Generated image")
                  }
                  className="max-w-full rounded-lg border border-border"
                  {...(artifact.assetId ? { assetId: artifact.assetId } : {})}
                  {...(accessToken ? { accessToken } : {})}
                />
              ) : null,
            )}
        </section>
      )}
    </div>
  );
});
