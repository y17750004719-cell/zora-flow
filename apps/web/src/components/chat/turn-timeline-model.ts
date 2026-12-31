import {
  followUpSuggestionSchema,
  imageSearchOutputSchema,
  linkPreviewOutputSchema,
  redactMediaDetailText,
  visualCheckSummarySchema,
} from "@zora/shared";
import type {
  ActivityMeta,
  ContentBlock,
  ToolArtifact,
  ToolBlock,
} from "@zora/shared";
import { isToolFailure } from "./utils";

export type TraceStep = Extract<
  ContentBlock,
  { type: "thinking" | "tool" | "text" }
>;
export type TimelineNode =
  | { kind: "trace"; id: string; steps: TraceStep[] }
  | { kind: "persistent"; id: string; block: ContentBlock; index: number }
  | { kind: "error"; id: string; block: ToolBlock };
export type MediaDeliveryEntry = {
  key: string;
  block: ToolBlock;
  artifact?: ToolArtifact;
};
export function isGenerationTool(block: ToolBlock) {
  return (
    block.toolName === "generate_image" || block.toolName === "generate_video"
  );
}

export function isPendingMedia(block: ToolBlock) {
  return (
    !["unconfirmed", "canceled", "failed"].includes(
      String(block.output?.jobStatus),
    ) &&
    (block.status === "running" || block.output?.jobPending === true)
  );
}

const media = new Set([
  "generate_image",
  "generate_video",
  "image_search",
  "link_preview",
]);
const persistent = new Set([
  "ask_user",
  "remember_fact",
  "forget_fact",
  "update_soul",
]);
function hasReferenceImages(block: ToolBlock) {
  if (block.status !== "completed" || isToolFailure(block)) return false;
  const parsed =
    block.toolName === "image_search"
      ? imageSearchOutputSchema.safeParse(block.output)
      : block.toolName === "link_preview"
        ? linkPreviewOutputSchema.safeParse(block.output)
        : undefined;
  return Boolean(parsed?.success && parsed.data.images.length);
}
function isWorkingTool(block: ContentBlock): boolean {
  return (
    block.type === "tool" &&
    !persistent.has(block.toolName) &&
    block.toolName !== "suggest_next_steps"
  );
}
function isShortNarration(block: Extract<ContentBlock, { type: "text" }>) {
  const text = block.text.trim();
  const phase = (block as typeof block & { phase?: string }).phase;
  return (
    phase !== "final" &&
    text.length > 0 &&
    text.length <= 200 &&
    !/```|~~~|^\s{0,3}(?:#{1,6}\s|[-*+]\s|\d+[.)]\s|\|)|^.*\|.*$/m.test(text)
  );
}
export function projectTurnBlocks(
  blocks: ContentBlock[],
  isStreaming: boolean,
  terminalMeta?: ActivityMeta,
) {
  const nodes: TimelineNode[] = [];
  const traceSteps: TraceStep[] = [];
  let segment: TraceStep[] = [];
  let segmentErrors: TimelineNode[] = [];
  const flushTrace = () => {
    if (!segment.length) return;
    nodes.push({ kind: "trace", id: `trace-${nodes.length}`, steps: segment });
    nodes.push(...segmentErrors);
    segment = [];
    segmentErrors = [];
  };
  const lastWorkIndex = blocks.reduce(
    (last, block, index) => (isWorkingTool(block) ? index : last),
    -1,
  );
  const lastTraceIndex =
    lastWorkIndex >= 0
      ? lastWorkIndex
      : blocks.reduce(
          (last, block, index) => (block.type === "thinking" ? index : last),
          -1,
        );
  const hasFinalDelivery =
    lastTraceIndex >= 0 &&
    (blocks.some(
      (block, index) =>
        index > lastTraceIndex &&
        block.type === "text" &&
        block.phase !== "progress" &&
        Boolean(block.text.trim()) &&
        block.text.trim() !== "已停止生成。",
    ) ||
      blocks.some(
        (block) =>
          block.type === "tool" &&
          (((block.toolName === "generate_image" ||
            block.toolName === "generate_video") &&
            Boolean(block.artifacts?.length)) ||
            hasReferenceImages(block)),
      ));

  const deliveries: MediaDeliveryEntry[] = [];
  const keys = new Set<string>();
  const artifactJobs = new Set<string>();
  const deliveredJobs = new Set<string>();
  for (const block of blocks) {
    if (block.type !== "tool" || !media.has(block.toolName)) continue;
    for (const artifact of block.artifacts ?? []) {
      const job =
        artifact.jobId ??
        (typeof block.output?.jobId === "string"
          ? block.output.jobId
          : undefined);
      if (job) deliveredJobs.add(job);
      if (artifact.assetId && job) artifactJobs.add(job);
    }
  }
  const mediaBlocks: ToolBlock[] = [];
  for (const [index, block] of blocks.entries()) {
    if (block.type === "context_status") continue;
    const trace =
      block.type === "thinking" ||
      isWorkingTool(block) ||
      (block.type === "text" && block.phase === "progress") ||
      (block.type === "text" &&
        block.phase === undefined &&
        index < lastWorkIndex &&
        hasFinalDelivery &&
        isShortNarration(block));
    if (
      trace &&
      (block.type === "thinking" ||
        block.type === "tool" ||
        block.type === "text")
    ) {
      traceSteps.push(block);
      segment.push(block);
    } else if (
      block.type !== "tool" ||
      block.toolName !== "suggest_next_steps"
    ) {
      flushTrace();
      nodes.push({ kind: "persistent", id: `block-${index}`, block, index });
    }
    if (
      block.type === "tool" &&
      isWorkingTool(block) &&
      !media.has(block.toolName) &&
      block.status === "completed" &&
      isToolFailure(block)
    ) {
      segmentErrors.push({
        kind: "error",
        id: `error-${block.toolCallId}`,
        block,
      });
    }
    if (block.type !== "tool" || !media.has(block.toolName)) continue;
    mediaBlocks.push(block);
    const artifacts = block.artifacts ?? [];
    if (artifacts.length) {
      artifacts.forEach((artifact, artifactIndex) => {
        const job =
          artifact.jobId ??
          (typeof block.output?.jobId === "string"
            ? block.output.jobId
            : undefined);
        if (!artifact.assetId && job && artifactJobs.has(job)) return;
        const key = artifact.assetId
          ? `asset:${artifact.assetId}`
          : job
            ? `job:${job}:${artifact.type}`
            : `call:${block.toolCallId}:${artifactIndex}`;
        if (!keys.has(key)) {
          keys.add(key);
          deliveries.push({ key, block, artifact });
        }
      });
    } else {
      if (
        typeof block.output?.jobId === "string" &&
        deliveredJobs.has(block.output.jobId) &&
        block.output?.jobStatus !== "canceled"
      )
        continue;
      const key =
        typeof block.output?.jobId === "string"
          ? `job:${block.output.jobId}`
          : `call:${block.toolCallId}`;
      if (!keys.has(key)) {
        keys.add(key);
        deliveries.push({ key, block });
      }
    }
  }
  const cleanSuggestion = (value: unknown) => {
    const parsed = followUpSuggestionSchema.safeParse(value);
    if (!parsed.success) return [];
    const clean = (text: string) =>
      redactMediaDetailText(text).replace(
        /\/(?:Users|home|Volumes|private|tmp)\/[^\s]*/g,
        "[已隐藏]",
      );
    return [
      {
        ...parsed.data,
        label: clean(parsed.data.label),
        prompt: clean(parsed.data.prompt),
      },
    ];
  };
  const explicit = blocks.filter(
    (block) =>
      block.type === "tool" &&
      block.toolName === "suggest_next_steps" &&
      block.status === "completed",
  );
  let suggestions = explicit
    .flatMap((block) =>
      block.type === "tool" && Array.isArray(block.output?.suggestions)
        ? block.output.suggestions.flatMap(cleanSuggestion)
        : [],
    )
    .slice(0, 3);
  if (!explicit.length) {
    suggestions = deliveries
      .flatMap(({ block, artifact }) => {
        if (!artifact || block.toolName !== "generate_image") return [];
        const check = visualCheckSummarySchema.safeParse(
          block.output?.visualCheck,
        );
        if (!check.success || check.data.status !== "completed") return [];
        return check.data.suggestedTweaks.flatMap((text, index) =>
          cleanSuggestion({
            id: `tweak-${index + 1}`,
            label: text.slice(0, 48),
            prompt: text,
            ...(artifact.assetId ? { targetAssetId: artifact.assetId } : {}),
          }),
        );
      })
      .slice(0, 3);
  }
  flushTrace();
  const traceNodes = nodes.filter((node) => node.kind === "trace");
  const firstTrace = nodes.findIndex((node) => node.kind === "trace");
  const topology = !traceSteps.length
    ? "none"
    : traceNodes.length > 1 ||
        nodes
          .slice(0, firstTrace)
          .some(
            (node) =>
              node.kind === "persistent" &&
              node.block.type === "text" &&
              node.block.text.trim(),
          )
      ? "interleaved"
      : "contiguous";
  const terminalJobs = new Set(
    mediaBlocks.flatMap((block) => {
      if (
        block.status !== "completed" ||
        block.output?.jobPending === true ||
        !block.artifacts?.length
      )
        return [];
      const ids = block.artifacts.flatMap((artifact) =>
        artifact.jobId ? [artifact.jobId] : [],
      );
      if (typeof block.output?.jobId === "string") ids.push(block.output.jobId);
      return ids;
    }),
  );
  const pendingMedia = mediaBlocks.filter(
    (block) =>
      !(
        typeof block.output?.jobId === "string" &&
        terminalJobs.has(block.output.jobId)
      ) && isPendingMedia(block),
  );
  const activeMediaInTrace = new Set(
    pendingMedia.filter(isGenerationTool).map((block) => block.toolCallId),
  );
  const pendingMediaCount = new Set(
    pendingMedia.map((block) =>
      typeof block.output?.jobId === "string"
        ? `job:${block.output.jobId}`
        : `call:${block.toolCallId}`,
    ),
  ).size;
  const waiting = blocks.some(
    (block) =>
      block.type === "tool" &&
      block.toolName === "ask_user" &&
      block.status === "running",
  );
  const workingFailures = blocks.some(
    (block) =>
      block.type === "tool" &&
      isWorkingTool(block) &&
      !media.has(block.toolName) &&
      block.status === "completed" &&
      isToolFailure(block),
  );
  const bad = mediaBlocks.filter(
    (block) =>
      ((block.toolName === "generate_image" ||
        block.toolName === "generate_video") &&
        block.status === "completed" &&
        block.output?.jobPending !== true &&
        !block.artifacts?.length &&
        !isToolFailure(block)) ||
      block.output?.jobStatus === "unconfirmed" ||
      block.output?.jobStatus === "canceled" ||
      block.output?.jobStatus === "failed" ||
      block.outputSummary === "已停止生成。" ||
      (block.status === "completed" && isToolFailure(block)) ||
      block.artifacts?.some((artifact) => artifact.canvasInsertError) ||
      block.output?.canvasInsertError,
  ).length;
  const hasPersistentDelivery =
    blocks.some(
      (block) =>
        block.type === "text" &&
        !!block.text.trim() &&
        block.text.trim() !== "已停止生成。",
    ) ||
    deliveries.some((item) => item.artifact || hasReferenceImages(item.block));
  const outcome =
    terminalMeta?.status === "canceled"
      ? "canceled"
      : terminalMeta?.status === "failed"
        ? "failed"
        : waiting
          ? "waiting_input"
          : isStreaming
            ? "running"
            : pendingMediaCount
              ? "pending_media"
              : bad || workingFailures
                ? "partial"
                : "completed";
  return {
    suggestions,
    nodes,
    deliveries,
    topology,
    pendingMediaCount,
    activeMediaInTrace,
    outcome,
    hasTrace: traceSteps.length > 0,
    canAutoCollapse:
      outcome === "completed" &&
      hasPersistentDelivery &&
      hasFinalDelivery &&
      traceSteps.length > 0,
  } as const;
}
