"use client";

import {
  type ToolBlock,
  mediaGenerationDetailsSchema,
  readImageGenerationToolInput,
} from "@zora/shared";
import { Image } from "lucide-react";
import { useId } from "react";
import { ChatImage } from "./image-lightbox";
import {
  MediaGenerationDetailsView,
  safeImageToolText,
} from "./media-generation-details";
import { useNestedDisclosure, useTraceVisible } from "./turn-disclosure-store";
import { isPendingMedia } from "./turn-timeline-model";
import { isToolFailure } from "./utils";

function mediaOutcome(block: ToolBlock) {
  if (
    block.output?.jobStatus === "canceled" ||
    block.outputSummary === "已停止生成。"
  )
    return "canceled";
  if (block.output?.jobStatus === "failed" || isToolFailure(block))
    return "failed";
  if (block.output?.jobStatus === "unconfirmed") return "unconfirmed";
  if (block.artifacts?.length) return "completed";
  return isPendingMedia(block) ? "pending" : "unconfirmed";
}

export function canGroupMedia(block: ToolBlock) {
  const state = mediaOutcome(block);
  return state === "completed" || state === "pending";
}

export function MediaGenerationTraceRow({
  first,
  blocks,
  pending,
  accessToken,
}: {
  first: ToolBlock;
  blocks: ToolBlock[];
  pending?: ToolBlock | undefined;
  accessToken?: string | undefined;
}) {
  const id = useId();
  const visible = useTraceVisible();
  const [expanded, setExpanded] = useNestedDisclosure(
    `media-${first.toolCallId}`,
  );
  const medium = first.toolName === "generate_video" ? "video" : "image";
  const name = medium === "video" ? "视频" : "图片";
  const rows = blocks.flatMap((block) => {
    const artifacts =
      block.artifacts?.filter((artifact) => artifact.type === medium) ?? [];
    return (artifacts.length ? artifacts : [undefined]).map((artifact) => ({
      block,
      artifact,
    }));
  });
  const uniqueRows = new Map(
    rows.map(({ block, artifact }) => [
      artifact?.assetId ??
        (artifact
          ? `${block.toolCallId}:${artifact.url}`
          : typeof block.output?.jobId === "string"
            ? block.output.jobId
            : block.toolCallId),
      { block, artifact },
    ]),
  );
  for (const [key, { block, artifact }] of uniqueRows) {
    if (artifact || typeof block.output?.jobId !== "string") continue;
    const delivered = rows.some(
      (other) =>
        other.artifact &&
        (other.artifact.jobId ?? other.block.output?.jobId) ===
          block.output?.jobId,
    );
    if (delivered) uniqueRows.delete(key);
  }
  const count = uniqueRows.size;
  const completed = [...uniqueRows.values()].filter(
    ({ artifact }) => artifact,
  ).length;
  const outcome = mediaOutcome(first);
  const pendingSummary = safeImageToolText(pending?.outputSummary);
  const status = pending
    ? "生成中…"
    : outcome === "canceled"
      ? "生成已取消"
      : outcome === "failed"
        ? "生成失败"
        : completed
          ? "生成完成"
          : "生成结果待确认";
  const label = `(${completed}/${count}) ${name}${status}`;
  const rowClass =
    "flex max-w-full items-center gap-2.5 rounded-[7px] py-0.5 pr-1.5 text-left text-[14.2px] leading-normal text-zinc-700 dark:text-neutral-300";
  const title = `将生成以下${name}（${count}）`;

  return (
    <div>
      {pending ? (
        <div className={rowClass}>
          <Image
            aria-hidden="true"
            className="size-4 shrink-0"
            strokeWidth={1.8}
          />
          <span>{label}</span>
        </div>
      ) : (
        <button
          type="button"
          className={`${rowClass} hover:bg-foreground/[0.05] hover:text-foreground`}
          aria-expanded={expanded}
          aria-controls={id}
          onClick={() => setExpanded(!expanded)}
        >
          <Image
            aria-hidden="true"
            className="size-4 shrink-0"
            strokeWidth={1.8}
          />
          <span>{label}</span>
        </button>
      )}
      {visible && (pending || expanded) && (
        <div
          id={id}
          className="ml-[7.5px] mt-2.5 border-l border-foreground/[0.11] py-0.5 pl-[18px] text-[13.8px] leading-[1.7] text-muted-foreground"
        >
          {pending ? (
            <output
              aria-label={`${name}生成中`}
              aria-busy="true"
              data-media-trace-pending
              className="relative flex h-[152px] w-[260px] max-w-full items-end overflow-hidden rounded-[12px] border border-foreground/[0.095] bg-[#eee] px-3.5 py-3 dark:bg-[#1c1c1c]"
            >
              <span
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 -translate-x-full bg-[linear-gradient(110deg,transparent_22%,currentColor_45%,transparent_68%)] text-black/5 dark:text-white/5 motion-safe:animate-[shimmer-scan_2.1s_ease-in-out_infinite]"
              />
              <span className="relative flex items-center gap-1.5 text-[11.5px]">
                <span
                  aria-hidden="true"
                  className="size-1.5 rounded-full bg-current opacity-60 motion-safe:animate-pulse"
                />
                {pendingSummary ?? `正在生成${name}…`}
              </span>
            </output>
          ) : outcome === "failed" || outcome === "canceled" ? (
            <p className="break-words">
              {safeImageToolText(first.output?.error) ??
                safeImageToolText(first.outputSummary) ??
                status}
            </p>
          ) : (
            <div
              data-media-trace-card
              className="flex max-w-[680px] flex-col gap-5 rounded-[12px] border border-foreground/[0.095] bg-foreground/[0.018] px-[22px] py-5"
            >
              <p className="text-[14.5px] font-medium text-foreground">
                {title}
              </p>
              {[...uniqueRows].map(([key, { block, artifact }]) => {
                const input =
                  medium === "image"
                    ? readImageGenerationToolInput(block.input)
                    : block.input;
                const prompt =
                  safeImageToolText(input?.prompt) ??
                  safeImageToolText(input?.title);
                const details = mediaGenerationDetailsSchema.safeParse(
                  block.output?.generationDetails,
                );
                return (
                  <div key={key} className="flex min-w-0 items-start gap-3">
                    {artifact?.type === "image" && (
                      <ChatImage
                        src={artifact.url}
                        alt={
                          safeImageToolText(artifact.title) ?? "生成图片预览"
                        }
                        className="size-[30px] shrink-0 overflow-hidden rounded-md ring-1 ring-foreground/[0.095]"
                        {...(artifact.assetId
                          ? { assetId: artifact.assetId }
                          : {})}
                        {...(accessToken ? { accessToken } : {})}
                      />
                    )}
                    <details className="min-w-0 flex-1">
                      <summary className="-mx-2 -my-1.5 block cursor-pointer list-none truncate rounded-lg px-2 py-1.5 text-[14.2px] text-zinc-600 hover:bg-foreground/[0.05] focus-visible:outline-foreground/40 dark:text-neutral-300 [&::-webkit-details-marker]:hidden">
                        {prompt ?? safeImageToolText(artifact?.title) ?? status}
                      </summary>
                      <div className="mt-3 space-y-2 break-words">
                        <MediaGenerationDetailsView
                          block={block}
                          details={
                            details.success && details.data.medium === medium
                              ? details.data
                              : undefined
                          }
                        />
                      </div>
                    </details>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
