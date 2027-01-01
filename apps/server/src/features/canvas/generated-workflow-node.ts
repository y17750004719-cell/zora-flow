import {
  type CanvasVisibleBounds,
  IMAGE_RATIOS,
  type MediaPlacementContext,
  type WorkflowCanvasContent,
  type WorkflowCanvasNode,
  mediaPlacementContextSchema,
} from "@zora/shared";
import type {
  ImageBackground,
  ImageComplexity,
  ImageOutputFormat,
  ImageSvgOptions,
} from "@zora/shared";

const outputFormats = ["png", "jpg", "webp", "gif", "svg"] as const;
const backgrounds = ["auto", "opaque", "transparent"] as const;
const complexities = ["low", "medium", "high"] as const;
const moderations = ["auto", "low"] as const;
const reasoningEfforts = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;

const GRID_GAP = 64;
const COLLISION_PADDING = 32;
const ERASE_GAP = 32;
const BATCH_MAX_COLUMNS = 4;
const BATCH_MAX_ROW_WIDTH = 1800;
const FALLBACK_VIEWPORT_WIDTH = 960;
const FALLBACK_VIEWPORT_HEIGHT = 640;

function getNodeSize(node: WorkflowCanvasNode) {
  const width = node.width ?? (node.type === "text" ? 280 : 400);
  const defaultHeight =
    node.type === "text"
      ? 160
      : node.type === "video-generator"
        ? Math.round((width * 9) / 16)
        : 400;
  return { width, height: node.height ?? defaultHeight };
}

type NodeRect = { x: number; y: number; width: number; height: number };

function hasCollision(rect: NodeRect, node: NodeRect, padding: number) {
  return (
    rect.x < node.x + node.width + padding &&
    rect.x + rect.width + padding > node.x &&
    rect.y < node.y + node.height + padding &&
    rect.y + rect.height + padding > node.y
  );
}

type Point = Pick<NodeRect, "x" | "y">;
type Size = Pick<NodeRect, "width" | "height">;

function findNearestFreeSpot(
  preferred: Point,
  size: Size,
  rects: readonly NodeRect[],
  bounds?: CanvasVisibleBounds,
): Point {
  const blockers = rects.filter((rect) =>
    hasCollision({ ...preferred, ...size }, rect, COLLISION_PADDING),
  );
  if (!blockers.length) return preferred;

  const stepX = size.width + GRID_GAP;
  const stepY = size.height + GRID_GAP;
  const initialRings = bounds
    ? Math.min(
        8,
        Math.max(
          2,
          Math.ceil(Math.max(bounds.width / stepX, bounds.height / stepY)),
        ),
      )
    : 2;
  type Candidate = Point & {
    bucket: number;
    distance: number;
    direction: number;
  };
  const candidates: Candidate[] = [];
  const add = (x: number, y: number, direction: number) => {
    const point = { x: Math.round(x), y: Math.round(y) };
    if (
      !Number.isFinite(point.x) ||
      !Number.isFinite(point.y) ||
      rects.some((rect) =>
        hasCollision({ ...point, ...size }, rect, COLLISION_PADDING),
      )
    )
      return;

    let bucket = 0;
    if (bounds) {
      const right = bounds.x + bounds.width;
      const bottom = bounds.y + bounds.height;
      const centerX = point.x + size.width / 2;
      const centerY = point.y + size.height / 2;
      if (
        point.x < bounds.x ||
        point.y < bounds.y ||
        point.x + size.width > right ||
        point.y + size.height > bottom
      ) {
        bucket =
          centerX >= bounds.x &&
          centerX <= right &&
          centerY >= bounds.y &&
          centerY <= bottom
            ? 1
            : 2;
      }
    }
    candidates.push({
      ...point,
      bucket,
      direction,
      distance: Math.hypot(point.x - preferred.x, point.y - preferred.y),
    });
  };

  for (const blocker of blockers) {
    add(blocker.x + blocker.width + GRID_GAP, preferred.y, 0);
    add(preferred.x, blocker.y + blocker.height + GRID_GAP, 1);
    add(blocker.x - size.width - GRID_GAP, preferred.y, 2);
    add(preferred.x, blocker.y - size.height - GRID_GAP, 3);
  }

  for (let ring = 1; ring <= 32; ring++) {
    const addOffset = (gx: number, gy: number, direction: number) =>
      add(preferred.x + gx * stepX, preferred.y + gy * stepY, direction);
    addOffset(ring, 0, 0);
    addOffset(0, ring, 1);
    addOffset(-ring, 0, 2);
    addOffset(0, -ring, 3);
    for (let offset = 1; offset <= ring; offset++) {
      addOffset(ring, offset, 4);
      addOffset(-ring, offset, 5);
      addOffset(ring, -offset, 6);
      addOffset(-ring, -offset, 7);
      if (offset === ring) continue;
      addOffset(offset, ring, 4);
      addOffset(-offset, ring, 5);
      addOffset(offset, -ring, 6);
      addOffset(-offset, -ring, 7);
    }
    if (ring < initialRings || !candidates.length) continue;
    const bestBucket = Math.min(...candidates.map(({ bucket }) => bucket));
    const closest = Math.min(
      ...candidates
        .filter(({ bucket }) => bucket === bestBucket)
        .map(({ distance }) => distance),
    );
    const best = candidates
      .filter(
        ({ bucket, distance }) =>
          bucket === bestBucket && distance - closest < 1,
      )
      .sort((a, b) => a.direction - b.direction || a.distance - b.distance)[0];
    if (best) return { x: best.x, y: best.y };
  }
  return {
    x: preferred.x,
    y: Math.round(
      Math.max(...rects.map((rect) => rect.y + rect.height)) + GRID_GAP,
    ),
  };
}

export function generatedMediaPosition(
  { nodes, viewport }: WorkflowCanvasContent,
  size: Size,
  placement: MediaPlacementContext | undefined,
): Point {
  const rects = nodes.map((node) => ({
    ...node.position,
    ...getNodeSize(node),
    node,
  }));
  if (placement?.run_id || !placement?.reference_asset_ids?.length) {
    // Without a run ID, continue the contiguous Agent batch at the end of the graph.
    const batch = placement?.run_id
      ? rects.filter(({ node }) => node.data.originRunId === placement.run_id)
      : rects.slice(
          rects.reduce(
            (start, { node }, index) =>
              node.data.origin !== "agent" || node.data.originRunId
                ? index + 1
                : start,
            0,
          ),
        );
    const first = batch[0];
    const anchor = batch.at(-1);
    if (first && anchor) {
      const baseX = first.x;
      const rowRight =
        baseX +
        Math.max(
          BATCH_MAX_ROW_WIDTH,
          BATCH_MAX_COLUMNS * (size.width + GRID_GAP),
        );
      const row = batch.filter(
        (rect) => rect.y <= anchor.y && rect.y + rect.height > anchor.y,
      );
      let rowBottom = Math.max(
        anchor.y + anchor.height,
        ...row.map((rect) => rect.y + rect.height),
      );
      let x = anchor.x + anchor.width + GRID_GAP;
      let y = anchor.y;
      let columns = row.length;
      for (
        let attempt = 0;
        attempt < rects.length * 2 + BATCH_MAX_COLUMNS;
        attempt++
      ) {
        if (columns >= BATCH_MAX_COLUMNS || x + size.width > rowRight) {
          x = baseX;
          const nextY = rowBottom + GRID_GAP;
          if (!Number.isFinite(nextY) || nextY <= y) break;
          y = nextY;
          rowBottom = y + size.height;
          columns = 0;
        }
        const point = { x: Math.round(x), y: Math.round(y) };
        const blocker = rects.find((rect) =>
          hasCollision({ ...point, ...size }, rect, COLLISION_PADDING),
        );
        if (!blocker) return point;
        x = blocker.x + blocker.width + GRID_GAP;
        rowBottom = Math.max(
          rowBottom,
          y + size.height,
          blocker.y + blocker.height,
        );
        columns++;
      }
    }
  }

  if (placement?.reference_asset_ids?.length) {
    const recent = [...rects].reverse();
    for (const id of placement.reference_asset_ids) {
      const reference =
        recent.find(
          ({ node: { data } }) =>
            data.assetId === id ||
            data.outputs?.some(
              (output) =>
                output.id === data.currentOutputId && output.assetId === id,
            ),
        ) ??
        recent.find(({ node }) =>
          node.data.outputs?.some((output) => output.assetId === id),
        );
      if (reference) {
        return findNearestFreeSpot(
          {
            x: Math.round(reference.x + reference.width + GRID_GAP),
            y: Math.round(reference.y),
          },
          size,
          rects,
        );
      }
    }
  }

  const visibleBounds = placement?.visible_bounds;
  if (
    !visibleBounds &&
    !nodes.length &&
    viewport.x === 0 &&
    viewport.y === 0 &&
    viewport.zoom === 1
  ) {
    return { x: 160, y: 160 };
  }
  const bounds = visibleBounds ?? {
    x: -viewport.x / viewport.zoom,
    y: -viewport.y / viewport.zoom,
    width: FALLBACK_VIEWPORT_WIDTH / viewport.zoom,
    height: FALLBACK_VIEWPORT_HEIGHT / viewport.zoom,
  };
  return findNearestFreeSpot(
    {
      x: Math.round(bounds.x + bounds.width / 2 - size.width / 2),
      y: Math.round(bounds.y + bounds.height / 2 - size.height / 2),
    },
    size,
    rects,
    bounds,
  );
}

function isOneOf<T extends string>(
  value: unknown,
  choices: readonly T[],
): value is T {
  return typeof value === "string" && choices.includes(value as T);
}

function imageSvgOptions(value: unknown): ImageSvgOptions | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return undefined;
  const input = value as Record<string, unknown>;
  const model = typeof input.model === "string" ? input.model : undefined;
  const reasoning =
    input.reasoning && typeof input.reasoning === "object"
      ? (input.reasoning as Record<string, unknown>)
      : undefined;
  const effort = reasoning?.effort;
  if (!model && !isOneOf(effort, reasoningEfforts)) return undefined;
  return {
    ...(model ? { model } : {}),
    ...(isOneOf(effort, reasoningEfforts) ? { reasoning: { effort } } : {}),
  };
}

export type MediaResult = {
  asset_id: string;
  signed_url: string;
  object_path: string;
  width: number;
  height: number;
  mime_type: string;
  duration_seconds?: number;
  provider_metadata?: Record<string, unknown>;
};

export function createGeneratedWorkflowNode(
  content: WorkflowCanvasContent,
  jobId: string,
  result: MediaResult,
  payload: Record<string, unknown>,
): WorkflowCanvasNode {
  const nodeId = `agent-${jobId}`;
  const video = result.mime_type.startsWith("video/");
  const ratio =
    typeof payload.custom_ratio === "string" && payload.ratio === "custom"
      ? payload.custom_ratio
      : typeof payload.aspect_ratio === "string"
        ? payload.aspect_ratio
        : typeof payload.aspectRatio === "string"
          ? payload.aspectRatio
          : typeof payload.ratio === "string" && payload.ratio.includes(":")
            ? payload.ratio
            : typeof payload.ratio === "string" && payload.ratio in IMAGE_RATIOS
              ? IMAGE_RATIOS[payload.ratio as keyof typeof IMAGE_RATIOS]
              : `${result.width}:${result.height}`;
  const scale = 400 / Math.max(result.width, result.height);
  const size = {
    width: Math.round(result.width * scale),
    height: Math.round(result.height * scale),
  };
  const source =
    typeof payload.eraseSourceNodeId === "string"
      ? content.nodes.find((node) => node.id === payload.eraseSourceNodeId)
      : undefined;
  const placement = mediaPlacementContextSchema.safeParse(
    payload.placement,
  ).data;
  const position = source
    ? {
        x: source.position.x + getNodeSize(source).width + ERASE_GAP,
        y: source.position.y,
      }
    : undefined;
  if (position)
    for (const node of [...content.nodes].sort(
      (a, b) => a.position.y - b.position.y,
    )) {
      const rect = { ...node.position, ...getNodeSize(node) };
      if (
        hasCollision(
          {
            ...position,
            width: result.width * scale,
            height: result.height * scale,
          },
          rect,
          COLLISION_PADDING,
        )
      )
        position.y = rect.y + rect.height + ERASE_GAP;
    }
  const node: WorkflowCanvasNode = {
    id: nodeId,
    type: video ? "video-generator" : "image-input",
    ...size,
    position: position ?? generatedMediaPosition(content, size, placement),
    data: {
      label: String(payload.title ?? (video ? "视频生成" : "图片生成")),
      origin: "agent",
      ...(placement?.run_id ? { originRunId: placement.run_id } : {}),
      ...(!video ? { assetId: result.asset_id } : {}),
      ...(!video ? { mimeType: result.mime_type } : {}),
      prompt: String(payload.prompt ?? ""),
      model: typeof payload.model === "string" ? payload.model : undefined,
      aspectRatio: ratio,
      quality:
        typeof payload.quality === "string" ? payload.quality : undefined,
      resolution:
        typeof payload.resolution === "string" ? payload.resolution : undefined,
      size: typeof payload.size === "string" ? payload.size : undefined,
      inputFidelity:
        payload.input_fidelity === "high" || payload.input_fidelity === "low"
          ? payload.input_fidelity
          : undefined,
      thinkingLevel:
        payload.thinking_level === "minimal" ||
        payload.thinking_level === "medium" ||
        payload.thinking_level === "high"
          ? payload.thinking_level
          : undefined,
      duration:
        typeof payload.duration === "number" ? payload.duration : undefined,
      enableAudio:
        typeof payload.enable_audio === "boolean"
          ? payload.enable_audio
          : undefined,
      outputFormat: isOneOf(payload.output_format, outputFormats)
        ? payload.output_format
        : undefined,
      n: typeof payload.n === "number" ? payload.n : undefined,
      background: isOneOf(payload.background, backgrounds)
        ? (payload.background as ImageBackground)
        : undefined,
      outputCompression:
        typeof payload.output_compression === "number"
          ? payload.output_compression
          : undefined,
      complexity: isOneOf(payload.complexity, complexities)
        ? (payload.complexity as ImageComplexity)
        : undefined,
      moderation: isOneOf(payload.moderation, moderations)
        ? payload.moderation
        : undefined,
      frameCount:
        typeof payload.frame_count === "number"
          ? payload.frame_count
          : undefined,
      frameDurationMs:
        typeof payload.frame_duration_ms === "number"
          ? payload.frame_duration_ms
          : undefined,
      svg: imageSvgOptions(payload.svg),
      providerOptions:
        payload.provider_options &&
        typeof payload.provider_options === "object" &&
        !Array.isArray(payload.provider_options)
          ? (payload.provider_options as Record<string, unknown>)
          : undefined,
      status: "succeeded",
      currentOutputId: `output-${jobId}`,
      outputs: [
        {
          id: `output-${jobId}`,
          assetId: result.asset_id,
          width: result.width,
          height: result.height,
          mimeType: result.mime_type,
          createdAt: new Date().toISOString(),
          jobId,
          ...(typeof payload.model === "string"
            ? { sourceModel: payload.model }
            : {}),
          ...(payload.provider_options &&
          typeof payload.provider_options === "object" &&
          !Array.isArray(payload.provider_options)
            ? {
                providerOptions: payload.provider_options as Record<
                  string,
                  unknown
                >,
              }
            : {}),
          ...(result.provider_metadata
            ? { providerMetadata: result.provider_metadata }
            : {}),
          ...(result.duration_seconds !== undefined
            ? { durationSeconds: result.duration_seconds }
            : {}),
        },
      ],
    },
  };
  return node;
}
