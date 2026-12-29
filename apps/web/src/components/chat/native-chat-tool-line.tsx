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
import { resolveSkillLoadInfo } from "./skill-tool-helper";
import { VideoArtifactCard } from "./tool-media-preview";
import { ToolOutputRenderer } from "./tool-output-renderer";
import { useNestedDisclosure, useTraceVisible } from "./turn-disclosure-store";
import {
  formatParamName,
  getToolConfig,
  getToolSummary,
  isToolFailure,
  resolveWebToolAction,
} from "./utils";
import { VisualCheckSection } from "./visual-check-section";
export function NativeChatToolLine({
  block,
  accessToken,
  hideSource = false,
  showPreview = true,
}: {
  block: ToolBlock;
  accessToken?: string;
  showPreview?: boolean;
  hideSource?: boolean;
}) {
  const traceVisible = useTraceVisible();
  const [expanded, setExpanded] = useNestedDisclosure(
    `tool-${block.toolCallId}`,
  );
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
  const skill = resolveSkillLoadInfo(block);
  const web = resolveWebToolAction(block.toolName, block.input, block.output);
  const label = skill
    ? skill.label
    : block.toolName === "collab_agent"
      ? (getToolSummary(block.toolName, block.input).split("：")[0] ??
        config.label)
      : (web?.label ?? config.label);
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
  const stopped =
    !running &&
    block.toolName === "collab_agent" &&
    (block.outputSummary === "已停止生成。" ||
      block.output?.status === "interrupted");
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
  const mediaStatus =
    block.output?.jobStatus === "unconfirmed" ||
    (media &&
      block.status === "completed" &&
      block.output?.jobPending !== true &&
      !block.artifacts?.length &&
      !failed &&
      block.output?.jobStatus !== "canceled")
      ? "结果待确认"
      : block.output?.jobStatus === "canceled" ||
          block.outputSummary === "已停止生成。"
        ? "已取消"
        : block.output?.jobPending === true
          ? "已提交 · 后台生成中"
          : block.status === "running"
            ? "生成中"
            : failed
              ? "生成失败"
              : block.output?.canvasInsertError ||
                  block.artifacts?.some(
                    (artifact) => artifact.canvasInsertError,
                  )
                ? "已生成（未上画布）"
                : "已完成";
  const viewedCount = Array.isArray(block.output?.images)
    ? block.output.images.filter(
        (image) =>
          image &&
          typeof image === "object" &&
          "status" in image &&
          image.status === "viewed",
      ).length
    : Number(block.outputSummary?.match(/Viewed (\d+)\/\d+ images/)?.[1]);
  const summary = redactMediaDetailText(
    web
      ? `${web.label}${web.target ? `：${web.target}` : ""}`
      : block.toolName === "view_images" &&
          block.status === "completed" &&
          !isToolFailure(block)
        ? Number.isFinite(viewedCount)
          ? `查看图片：已查看 ${viewedCount} 张图片`
          : "查看图片：已查看图片"
        : getToolSummary(block.toolName, block.input),
  );
  const safeSummary = (skill?.label ?? summary).replace(
    /\/(?:Users|home|Volumes|private|tmp)\/[^\s]*/g,
    "[已隐藏]",
  );
  const detail = safeSummary.startsWith(label)
    ? safeSummary.slice(label.length).replace(/^：/, "")
    : safeSummary;
  return (
    <div>
      <button
        type="button"
        disabled={!hasDetails}
        aria-expanded={hasDetails ? expanded : undefined}
        aria-controls={hasDetails ? id : undefined}
        aria-label={`${safeSummary}，${media ? mediaStatus : running ? "运行中" : stopped ? "已中断" : failed ? "失败" : "已完成"}`}
        onClick={() => setExpanded(!expanded)}
        className="flex w-full min-w-0 items-center gap-2 rounded-md px-1.5 py-1 text-left text-xs transition-colors enabled:hover:bg-foreground/[0.05]"
      >
        {running ? (
          <LoaderCircle className="size-3.5 shrink-0 motion-safe:animate-spin" />
        ) : failed ? (
          <AlertCircle
            className={`size-3.5 shrink-0 ${block.toolName === "collab_agent" ? "text-muted-foreground" : "text-destructive"}`}
          />
        ) : (
          <Icon className="size-3.5 shrink-0" />
        )}
        <span className="shrink-0 font-medium text-foreground/85">{label}</span>
        {web?.source && !hideSource && (
          <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
            {web.source}
          </span>
        )}
        <span className="min-w-0 flex-1 truncate text-muted-foreground/80">
          {media ? mediaStatus : detail}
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
              traceVisible &&
              (skill ? (
                <p>SKILL.md · {skill.label}</p>
              ) : block.toolName === "collab_agent" ? (
                <CollabDetails block={block} label={label} running={running} />
              ) : media ? (
                <>
                  {" "}
                  <MediaGenerationDetailsView block={block} details={details} />
                  <VisualCheckSection value={block.output?.visualCheck} />{" "}
                </>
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
                            ).replace(
                              /\/(?:Users|home|Volumes|private|tmp)\/[^\s]*/g,
                              "[已隐藏]",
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
            {showPreview &&
              renderDetails &&
              traceVisible &&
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

function CollabDetails({
  block,
  label,
  running,
}: { block: ToolBlock; label: string; running: boolean }) {
  const names: Record<string, string> = {
    inProgress: "进行中",
    running: "运行中",
    pendingInit: "等待启动",
    completed: "已完成",
    failed: "失败",
    errored: "失败",
    interrupted: "已中断",
    shutdown: "已关闭",
    notFound: "未找到",
    unknown: "未知",
  };
  const states = Array.isArray(block.output?.states) ? block.output.states : [];
  const agents = Array.isArray(block.input?.agents)
    ? block.input.agents.filter((v): v is string => typeof v === "string")
    : [];
  return (
    <div className="space-y-1 rounded bg-muted/40 p-2">
      <div>动作：{label}</div>
      <div>
        状态：
        {running
          ? "进行中"
          : (names[String(block.output?.status)] ??
            (block.outputSummary || "已完成"))}
      </div>
      {agents.length > 0 && <div>子代理：{agents.join("、")}</div>}
      {typeof block.input?.prompt === "string" && (
        <div className="whitespace-pre-wrap break-words">
          任务：{block.input.prompt}
        </div>
      )}
      {states.map((value, index) => {
        if (!value || typeof value !== "object") return null;
        const state = value as Record<string, unknown>;
        return (
          <div
            key={`${String(state.agent)}-${index}`}
            className="whitespace-pre-wrap break-words"
          >
            {typeof state.agent === "string" ? state.agent : "子代理"}：
            {names[String(state.status)] ?? "未知"}
            {typeof state.summary === "string" && state.summary
              ? ` · ${state.summary}`
              : ""}
          </div>
        );
      })}
    </div>
  );
}
