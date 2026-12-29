import {
  type ContentBlock,
  imageArtifactSchema,
  isJobTerminal,
  videoArtifactSchema,
} from "@zora/shared";
import { getJobPolicy } from "./job-executor.js";

export function reconcileImageJobBlocks(
  blocks: ContentBlock[] | null,
  jobs: Map<string, Record<string, unknown>>,
  turnCanceled = false,
): ContentBlock[] | null {
  if (!blocks) return null;
  return blocks.map((block) => {
    if (block.type !== "tool" || typeof block.output?.jobId !== "string")
      return block;
    const job = jobs.get(block.output.jobId);
    if (!job) return block;

    const output = { ...block.output, jobStatus: job.status };
    const isVideo =
      job.job_type === "video_generation" ||
      block.output.jobType === "video_generation";
    if (job.status === "succeeded") {
      const late = turnCanceled && block.output.jobPending === true;
      const result =
        typeof job.result === "object" && job.result !== null
          ? (job.result as Record<string, unknown>)
          : {};
      const artifact = (
        isVideo ? videoArtifactSchema : imageArtifactSchema
      ).safeParse({
        type: isVideo ? "video" : "image",
        jobId: block.output.jobId,
        assetId: result.asset_id,
        url: result.signed_url,
        mimeType: result.mime_type,
        width: result.width,
        height: result.height,
        ...(isVideo ? { durationSeconds: result.duration_seconds } : {}),

        canvasNodeId: result.canvas_node_id,
        canvasInsertError: result.canvas_insert_error,
        title:
          block.artifacts?.find(
            (item) => item.type === (isVideo ? "video" : "image"),
          )?.title ??
          (typeof block.input?.title === "string"
            ? block.input.title
            : undefined) ??
          (typeof block.output?.title === "string"
            ? block.output.title
            : undefined),
      });
      return {
        ...block,
        ...(artifact.success ? { artifacts: [artifact.data] } : {}),
        status: "completed",
        output: {
          ...output,
          error: undefined,
          errorCode: undefined,
          success: true,
          summary:
            typeof result.canvas_insert_error === "string"
              ? result.canvas_insert_error
              : late
                ? "生成完成（取消后到达）"
                : "生成完成",
          ...(typeof result.canvas_node_id === "string"
            ? { canvasNodeId: result.canvas_node_id }
            : {}),
          ...(typeof result.canvas_insert_error === "string"
            ? { canvasInsertError: result.canvas_insert_error }
            : {}),
          jobPending: false,
          ...(typeof result.asset_id === "string"
            ? { assetId: result.asset_id }
            : {}),
          ...(typeof result.signed_url === "string"
            ? { [isVideo ? "videoUrl" : "imageUrl"]: result.signed_url }
            : {}),
          ...(typeof result.mime_type === "string"
            ? { mimeType: result.mime_type }
            : {}),
          ...(typeof result.width === "number" ? { width: result.width } : {}),
          ...(typeof result.height === "number"
            ? { height: result.height }
            : {}),
          ...(isVideo && typeof result.duration_seconds === "number"
            ? { durationSeconds: result.duration_seconds }
            : {}),
        },
        outputSummary: late ? "生成完成（取消后到达）" : "生成完成",
      };
    }

    const jobType = isVideo ? "video_generation" : "image_generation";
    if (
      isJobTerminal(
        { ...job, status: job.status, job_type: jobType },
        getJobPolicy(jobType)?.failureMode,
      )
    ) {
      const error =
        typeof job.error_message === "string"
          ? job.error_message
          : job.status === "canceled"
            ? "生成任务已取消。"
            : "生成失败，请重试。";
      return {
        ...block,
        status: "completed",
        output: {
          ...output,
          error,
          errorCode: job.error_code,
          success: false,
          jobPending: false,
        },
        outputSummary: `生成失败：${error}`,
      };
    }

    return {
      ...block,
      status: "completed",
      output: {
        ...output,
        error: undefined,
        errorCode: undefined,
        success: undefined,
        jobPending: true,
      },
      outputSummary: "后台仍在生成，正在同步结果...",
    };
  });
}
