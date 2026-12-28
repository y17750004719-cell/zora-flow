// Adapted from stablyai/orca (native-chat module @ 6c9fe0e2), MIT License, Copyright (c) 2026 Lovecast Inc.
// Also adapted from stablyai/orca at 4182feee1eec6adb631e6157673b8d93bd1b4c80.
"use client";
import {
  type ToolBlock,
  mediaGenerationDetailsSchema,
  redactMediaDetailText,
} from "@zora/shared";
import {
  AlertCircle,
  ChevronRight,
  Eye,
  Globe,
  Image,
  LoaderCircle,
  Palette,
  Search,
  Video,
  Wrench,
} from "lucide-react";
import { useEffect, useId, useState } from "react";
import { ChatImage } from "./image-lightbox";
import { MediaGenerationDetailsView } from "./media-generation-details";
import { VideoArtifactCard } from "./tool-media-preview";
import { ToolOutputRenderer } from "./tool-output-renderer";
import {
  formatParamName,
  getToolConfig,
  getToolSummary,
  isToolFailure,
  resolveWebToolAction,
} from "./utils";
export function NativeChatToolLine({
  block,
  accessToken,
}: { block: ToolBlock; accessToken?: string; showPreview?: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const [renderDetails, setRenderDetails] = useState(false);
  useEffect(() => {
    if (expanded) {
      setRenderDetails(true);
      return;
    }
    const timeout = window.setTimeout(() => setRenderDetails(false), 150);
    return () => window.clearTimeout(timeout);
  }, [expanded]);
  const id = useId();
  const config = getToolConfig(block.toolName);
  const web = resolveWebToolAction(block.toolName, block.input, block.output);
  const label = web?.label ?? config.label;
  const icons = {
    eye: Eye,
    globe: Globe,
    image: Image,
    video: Video,
    palette: Palette,
    search: Search,
  };
  const Icon =
    icons[(web?.icon ?? config.icon) as keyof typeof icons] ?? Wrench;
  const running =
    block.status !== "completed" || block.output?.jobPending === true;
  const failed = !running && isToolFailure(block);
  const hasDetails = Boolean(
    Object.keys(block.input ?? {}).length ||
      Object.keys(block.output ?? {}).length ||
      block.outputSummary ||
      block.artifacts?.length,
  );
  const media =
    block.toolName === "generate_image" || block.toolName === "generate_video";
  const parsed = mediaGenerationDetailsSchema.safeParse(
    block.output?.generationDetails,
  );
  const details =
    parsed.success &&
    parsed.data.medium ===
      (block.toolName === "generate_video" ? "video" : "image")
      ? parsed.data
      : undefined;
  const summary = redactMediaDetailText(
    web
      ? `${web.label}${web.target ? `：${web.target}` : ""}`
      : getToolSummary(block.toolName, block.input),
  );
  const detail = summary.startsWith(label)
    ? summary.slice(label.length).replace(/^：/, "")
    : summary;
  return (
    <div>
      <button
        type="button"
        disabled={!hasDetails}
        aria-expanded={hasDetails ? expanded : undefined}
        aria-controls={hasDetails ? id : undefined}
        aria-label={`${summary}，${running ? "运行中" : failed ? "失败" : "已完成"}`}
        onClick={() => setExpanded(!expanded)}
        className="flex w-full min-w-0 items-center gap-2 rounded-md px-1.5 py-1 text-left text-xs transition-colors enabled:hover:bg-foreground/[0.05]"
      >
        {running ? (
          <LoaderCircle className="size-3.5 shrink-0 motion-safe:animate-spin" />
        ) : failed ? (
          <AlertCircle className="size-3.5 shrink-0 text-destructive" />
        ) : (
          <Icon className="size-3.5 shrink-0" />
        )}
        <span className="shrink-0 font-medium text-foreground/85">{label}</span>
        {web?.source && (
          <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
            {web.source}
          </span>
        )}
        <span className="min-w-0 flex-1 truncate text-muted-foreground/80">
          {detail}
        </span>
        {block.durationMs != null && (
          <span className="text-[11px] tabular-nums text-muted-foreground/70">
            {(block.durationMs / 1000).toFixed(1)}s
          </span>
        )}
        {hasDetails && (
          <ChevronRight
            className={`size-3.5 shrink-0 transition-transform duration-150 motion-reduce:transition-none ${expanded ? "rotate-90" : ""}`}
          />
        )}
      </button>
      <div
        className={`grid transition-[grid-template-rows,opacity] duration-150 ease-out motion-reduce:transition-none ${expanded ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"}`}
      >
        <div className="overflow-hidden">
          <section
            id={id}
            aria-label={`${label}详情`}
            aria-hidden={!expanded}
            inert={!expanded}
            className="ml-2 mt-1 max-h-80 overflow-auto border-l border-border/45 pl-3 text-xs text-muted-foreground"
          >
            {expanded &&
              (media ? (
                <MediaGenerationDetailsView block={block} details={details} />
              ) : web ? (
                <ToolOutputRenderer
                  toolName={block.toolName}
                  input={block.input}
                  output={block.output ?? {}}
                  outputSummary={block.outputSummary}
                  failed={failed}
                />
              ) : (
                <>
                  {block.input && (
                    <div className="space-y-1 rounded bg-muted/40 p-2 font-mono">
                      {Object.entries(block.input).map(([key, value]) => (
                        <div key={key}>
                          <span>{formatParamName(key)}: </span>
                          <span className="whitespace-pre-wrap">
                            {redactMediaDetailText(
                              typeof value === "string"
                                ? value
                                : (JSON.stringify(value) ?? ""),
                            )}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                  {block.output ? (
                    <ToolOutputRenderer
                      toolName={block.toolName}
                      output={block.output}
                    />
                  ) : (
                    block.outputSummary && (
                      <pre className="whitespace-pre-wrap">
                        {redactMediaDetailText(block.outputSummary)}
                      </pre>
                    )
                  )}
                </>
              ))}
            {renderDetails &&
              block.toolName !== "generate_image" &&
              block.artifacts?.map((artifact) =>
                artifact.type === "image" ? (
                  <ChatImage
                    key={artifact.url}
                    src={artifact.url}
                    alt={redactMediaDetailText(
                      artifact.title ?? "Generated image",
                    )}
                    className="max-w-full rounded-lg border border-border"
                    {...(artifact.assetId ? { assetId: artifact.assetId } : {})}
                    {...(accessToken ? { accessToken } : {})}
                  />
                ) : artifact.type === "video" ? (
                  <VideoArtifactCard
                    key={artifact.url}
                    artifact={artifact}
                    accessToken={accessToken}
                  />
                ) : null,
              )}
          </section>
        </div>
      </div>
    </div>
  );
}
