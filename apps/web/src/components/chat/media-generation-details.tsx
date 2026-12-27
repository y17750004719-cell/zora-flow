import { ZHENZHEN_VIDEO_METADATA_LABELS } from "@zora/addon-zhenzhen/web/video-labels";
import {
  type MediaGenerationDetails,
  type ToolBlock,
  publicMediaModel,
  readImageGenerationToolInput,
  readMediaGenerationParams,
  redactMediaDetailText,
} from "@zora/shared";
import React from "react";

import { isHumanReadable } from "./utils";

const labels = {
  aspectRatio: "宽高比",
  resolution: "清晰度",
  quality: "质量",
  thinkingLevel: "思考等级",
  outputFormat: "输出格式",
  size: "像素尺寸",
  inputFidelity: "参考图保真度",
  background: "背景",
  outputCompression: "输出压缩",
  complexity: "复杂度",
  moderation: "内容审核",
  n: "输出数量",
  frameCount: "帧数",
  frameDurationMs: "每帧时长",
  svg: "SVG 设置",
  duration: "时长",
  enableAudio: "音频",
} as const;

const modeLabels = {
  manual_preference: "手动偏好",
  agent_auto: "自动（Agent 选择）",
  mention_auto: "自动（@ 指定模型）",
  auto_default_fallback: "自动（默认模型）",
};
const valueLabels: Record<string, string> = {
  auto: "自动",
  minimal: "最低",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "超高",
  max: "最高",
  jpg: "JPEG",
  webp: "WebP",
  png: "PNG",
  gif: "GIF",
  svg: "SVG",
  opaque: "不透明",
  transparent: "透明",
  none: "无",
};

function format(key: string, value: unknown): string {
  if (typeof value === "boolean") return value ? "开启" : "关闭";
  if (typeof value === "number") {
    if (key === "duration") return `${value}s`;
    if (key === "outputCompression") return `${value}%`;
    if (key === "frameCount") return `${value} 帧`;
    if (key === "frameDurationMs") return `${value} ms`;
    return String(value);
  }
  if (typeof value === "string") return valueLabels[value] ?? value;
  return "";
}

const svgFields = { svgModel: "SVG 模型", svgEffort: "SVG 推理力度" };

export function safeImageToolText(value: unknown) {
  return typeof value === "string" && isHumanReadable(value)
    ? redactMediaDetailText(value).trim() || undefined
    : undefined;
}

function MediaToolOutput({ block }: { block: ToolBlock }) {
  const { output, outputSummary } = block;
  const isVideo = block.toolName === "generate_video";
  const artifact = block.artifacts?.find(
    ({ type }) => type === (isVideo ? "video" : "image"),
  );
  const lines = new Set(
    [
      outputSummary,
      output?.summary,
      output?.error,
      output?.canvasInsertError,
      artifact?.canvasInsertError,
    ]
      .map(safeImageToolText)
      .filter((value) => value !== undefined),
  );
  const width = artifact?.width ?? output?.width;
  const height = artifact?.height ?? output?.height;
  if (
    typeof width === "number" &&
    Number.isSafeInteger(width) &&
    width > 0 &&
    typeof height === "number" &&
    Number.isSafeInteger(height) &&
    height > 0
  ) {
    lines.add(`${isVideo ? "视频" : "图片"}尺寸：${width} × ${height} px`);
  }
  const duration =
    artifact?.type === "video"
      ? artifact.durationSeconds
      : output?.durationSeconds;
  if (
    isVideo &&
    typeof duration === "number" &&
    Number.isFinite(duration) &&
    duration > 0
  )
    lines.add(`视频时长：${duration} 秒`);
  if (!lines.size) return null;
  return (
    <div className="space-y-1.5">
      <div className="font-medium text-foreground">输出结果</div>
      {[...lines].map((line) => (
        <p key={line} className="whitespace-pre-wrap leading-relaxed">
          {line}
        </p>
      ))}
    </div>
  );
}

export function MediaGenerationDetailsView({
  block,
  details,
}: { block: ToolBlock; details: MediaGenerationDetails | undefined }) {
  const isImageTool = block.toolName === "generate_image";
  const input =
    (isImageTool ? readImageGenerationToolInput(block.input) : block.input) ??
    {};
  const title =
    typeof input.title === "string" && (!isImageTool || input.title.trim())
      ? redactMediaDetailText(input.title)
      : isImageTool
        ? (safeImageToolText(block.output?.title) ??
          safeImageToolText(
            block.artifacts?.find(({ type }) => type === "image")?.title,
          ))
        : undefined;
  const prompt =
    typeof input.prompt === "string"
      ? redactMediaDetailText(input.prompt)
      : undefined;
  const images =
    details?.task.inputImageCount ??
    (typeof input.inputImageCount === "number"
      ? input.inputImageCount
      : Array.isArray(input.inputImages)
        ? input.inputImages.length
        : 0);
  const video =
    details?.task.hasInputVideo ??
    (input.hasInputVideo === true ||
      (typeof input.inputVideo === "string" && Boolean(input.inputVideo)));
  const effective = details?.effective ?? readMediaGenerationParams(input);
  const selected =
    details?.preferenceMode === "manual" ? details.selected : undefined;
  const hasEffective = details?.submission !== "not_submitted";
  const showValue = (key: string, actual: unknown, chosen: unknown) => {
    if (actual === undefined) {
      if (chosen === undefined) return undefined;
      return `${hasEffective ? "不适用或未生效" : "未提交"}（偏好选择：${format(key, chosen)}）`;
    }
    const text = format(key, actual);
    const suffix = actual === "auto" && details ? " · 供应商最终值未知" : "";
    if (details?.preferenceMode !== "manual" || chosen === actual)
      return text + suffix;
    return `${text}（${chosen === undefined ? "模型默认" : `偏好选择：${format(key, chosen)}`}）${suffix}`;
  };
  const fields: [string, string | undefined][] = [];
  for (const key of Object.keys(labels) as (keyof typeof labels)[]) {
    if (key === "svg") continue;
    if (key === "duration" && details?.automaticDuration) {
      fields.push([
        labels.duration,
        `自动 · 供应商最终值未知${selected?.duration !== undefined ? `（偏好选择：${format(key, selected.duration)}）` : ""}`,
      ]);
      continue;
    }
    fields.push([labels[key], showValue(key, effective[key], selected?.[key])]);
  }
  fields.push(
    [
      svgFields.svgModel,
      showValue("svgModel", effective.svg?.model, selected?.svg?.model),
    ],
    [
      svgFields.svgEffort,
      showValue(
        "svgEffort",
        effective.svg?.reasoning?.effort,
        selected?.svg?.reasoning?.effort,
      ),
    ],
  );
  const actualPlugin = effective.pluginOptions?.zhenzhen;
  const chosenPlugin = selected?.pluginOptions?.zhenzhen;
  for (const key of new Set([
    ...Object.keys(actualPlugin ?? {}),
    ...Object.keys(chosenPlugin ?? {}),
  ])) {
    const label = ZHENZHEN_VIDEO_METADATA_LABELS[key];
    if (label)
      fields.push([
        label,
        showValue(
          key,
          actualPlugin?.[key as keyof typeof actualPlugin],
          chosenPlugin?.[key as keyof typeof chosenPlugin],
        ),
      ]);
  }
  const model = details
    ? (details.modelDisplayName ?? details.model)
    : publicMediaModel(input.model);
  const rows: [string, string | undefined][] = [
    ["来源", safeImageToolText(block.output?.source)],
    ["修订提示词", safeImageToolText(block.output?.revisedPrompt)],
    [
      "画布落盘",
      block.output?.canvasNodeId
        ? "已上画布"
        : safeImageToolText(block.output?.canvasInsertError),
    ],
    [
      "格式",
      safeImageToolText(
        block.artifacts?.find((artifact) => artifact.type === "image")
          ?.mimeType ?? block.output?.mimeType,
      ),
    ],
    ["偏好模式", details ? modeLabels[details.modelSource] : "未记录"],
    ["模型", model ?? "未记录"],
    [
      "提交状态",
      details?.submission === "not_submitted"
        ? "未提交"
        : details?.submission === "unconfirmed"
          ? "提交结果待确认"
          : details?.submission === "queued"
            ? "已入队"
            : undefined,
    ],
    ...fields,
  ];
  return (
    <>
      {(title || prompt || images > 0 || video) && (
        <div className="space-y-1.5">
          <div className="font-medium text-foreground">任务输入</div>
          {title && (
            <div
              className={
                isImageTool
                  ? "whitespace-pre-wrap font-medium"
                  : "truncate font-medium"
              }
              title={title}
            >
              {title}
            </div>
          )}
          {prompt && (
            <p className="whitespace-pre-wrap leading-relaxed">{prompt}</p>
          )}
          {(images > 0 || video) && (
            <p>
              {[
                images > 0 ? `参考图：${images} 张` : "",
                video ? "参考视频：已附带" : "",
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
          )}
        </div>
      )}
      <div className="space-y-1.5">
        <div className="font-medium text-foreground">生成配置</div>
        <dl className="divide-y divide-border/60">
          {rows.map(
            ([label, value]) =>
              value !== undefined && (
                <div
                  key={label}
                  className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-2 py-1"
                >
                  <dt>{label}</dt>
                  <dd className="text-foreground">{value}</dd>
                </div>
              ),
          )}
        </dl>
      </div>
      <MediaToolOutput block={block} />
    </>
  );
}
