"use client";

import { useCallback, useEffect, useRef } from "react";

import type { ImageArtifact, ToolBlock, VideoArtifact } from "@zora/shared";
import type { useToast } from "../components/toast";
import { formatJobError } from "../lib/format-job-error";
import type { useChatSessions } from "./use-chat-sessions";
import { useJobFallbackPolling } from "./use-job-fallback-polling";

function patchJobToolOutput(
  block: ToolBlock,
  output: ToolBlock["output"],
  outputSummary: string,
): ToolBlock {
  return {
    ...block,
    status: "completed",
    output: { ...block.output, ...output },
    outputSummary,
  };
}

export function useChatSidebarJobPolling({
  canvasId,
  accessTokenRef,
  onImageGenerated,
  onVideoGenerated,
  onCanvasSync,
  updateSessionMessages,
  showToast,
  streaming,
  connected,
  onAgentBusyChange,
  activeSessionId,
  messages,
}: {
  canvasId: string;
  accessTokenRef: ReturnType<typeof useChatSessions>["accessTokenRef"];
  onImageGenerated?:
    | ((artifact: ImageArtifact) => void | Promise<void>)
    | undefined;
  onVideoGenerated?:
    | ((artifact: VideoArtifact) => void | Promise<void>)
    | undefined;
  onCanvasSync?: (() => void | Promise<void>) | undefined;
  updateSessionMessages: ReturnType<
    typeof useChatSessions
  >["updateSessionMessages"];
  showToast: NonNullable<ReturnType<typeof useToast>>["toast"];
  streaming: boolean;
  connected: boolean;
  onAgentBusyChange?: ((busy: boolean) => void) | undefined;
  activeSessionId: string | null;
  messages: ReturnType<typeof useChatSessions>["messages"];
}) {
  const failureBurstRef = useRef({ count: 0, startedAt: 0 });

  const updateJobTool = useCallback(
    (
      sessionId: string,
      jobId: string,
      update: (block: ToolBlock, turnCanceled: boolean) => ToolBlock,
    ) => {
      updateSessionMessages(sessionId, (prev) => {
        const canceledTurns: boolean[] = [];
        let canceled = false;
        for (let index = prev.length - 1; index >= 0; index--) {
          const message = prev[index];
          if (message?.role !== "assistant") canceled = false;
          else canceled ||= message.activityMeta?.status === "canceled";
          canceledTurns[index] = canceled;
        }
        return prev.map((message, index) => ({
          ...message,
          contentBlocks: message.contentBlocks.map((block) =>
            block.type === "tool" && block.output?.jobId === jobId
              ? update(block, canceledTurns[index] ?? false)
              : block,
          ),
        }));
      });
    },
    [updateSessionMessages],
  );

  const { checkForTimedOutJobs, startPolling, hasActiveJobs } =
    useJobFallbackPolling({
      canvasId,
      accessTokenRef,
      onJobSucceeded: async (jobId, jobType, artifact, sessionId) => {
        // Await insertion so a download failure remains recoverable on the next poll.
        if (jobType === "image_generation" && artifact?.type === "image")
          await onImageGenerated?.(artifact);
        else if (jobType === "video_generation" && artifact?.type === "video")
          await onVideoGenerated?.(artifact);
        else await onCanvasSync?.();
        updateJobTool(sessionId, jobId, (block, turnCanceled) => ({
          ...patchJobToolOutput(
            block,
            {
              error: undefined,
              success: true,
              jobStatus: "succeeded",
              jobPending: false,
            },
            artifact?.canvasInsertError
              ? `已生成，但未上画布${turnCanceled && block.output?.jobPending === true ? "（取消后到达）" : ""}`
              : turnCanceled && block.output?.jobPending === true
                ? "生成完成（取消后到达）"
                : "生成完成",
          ),
          ...(artifact ? { artifacts: [artifact] } : {}),
        }));
      },
      onJobFailed: (job, sessionId) => {
        const error =
          job.status === "canceled"
            ? (job.error_message ?? "生成任务已取消。")
            : formatJobError(job.error_code, job.error_message);
        updateJobTool(sessionId, job.id, (block) =>
          patchJobToolOutput(
            block,
            {
              error,
              errorCode: job.error_code,
              success: false,
              jobStatus: job.status,
              jobPending: false,
            },
            `生成失败：${error}`,
          ),
        );
        const burst = failureBurstRef.current;
        if (Date.now() - burst.startedAt >= 5000) {
          burst.count = 0;
          burst.startedAt = Date.now();
        }
        burst.count += 1;
        showToast(
          burst.count <= 3
            ? `生成失败：${error}`
            : `${burst.count} 个任务失败，请查看聊天消息。`,
          "error",
          {
            duration: 5000,
            ...(burst.count > 3 ? { id: `job-failures-${canvasId}` } : {}),
          },
        );
      },
      onJobProgress: (job, sessionId) => {
        const summary =
          job.status === "failed"
            ? job.job_type === "image_generation"
              ? "图片任务已结束，正在同步最终状态..."
              : `第 ${job.attempt_count}/${job.max_attempts} 次尝试失败，等待重试...`
            : job.attempt_count > 1
              ? job.job_type === "image_generation"
                ? "后台任务已恢复，正在继续同步结果..."
                : `正在重试 ${job.attempt_count}/${job.max_attempts}...`
              : job.download_completed_at
                ? "图片已下载，正在存储..."
                : job.generation_completed_at
                  ? "供应商已出图，正在下载..."
                  : "后台仍在生成，正在同步结果...";
        updateJobTool(sessionId, job.id, (block) =>
          patchJobToolOutput(
            block,
            {
              error: undefined,
              success: undefined,
              jobStatus: job.status,
              jobPending: true,
            },
            summary,
          ),
        );
      },
      onPollingStopped: (jobId, sessionId) => {
        updateJobTool(sessionId, jobId, (block) =>
          patchJobToolOutput(
            block,
            {
              error: undefined,
              success: undefined,
              jobStatus: "unconfirmed",
              jobPending: false,
            },
            "暂未确认生成结果，同步已暂停，请刷新画布查看。",
          ),
        );
      },
    });
  const agentBusy = (streaming && connected) || hasActiveJobs;
  useEffect(() => {
    onAgentBusyChange?.(agentBusy);
  }, [agentBusy, onAgentBusyChange]);
  const currentCanvasIdRef = useRef(canvasId);
  const busyChangeRef = useRef(onAgentBusyChange);
  busyChangeRef.current = onAgentBusyChange;
  useEffect(() => {
    if (currentCanvasIdRef.current === canvasId) return;
    currentCanvasIdRef.current = canvasId;
    onAgentBusyChange?.(false);
  }, [canvasId, onAgentBusyChange]);
  useEffect(() => () => busyChangeRef.current?.(false), []);
  useEffect(() => {
    if (!activeSessionId) return;
    for (const message of messages) {
      for (const block of message.contentBlocks) {
        if (
          block.type === "tool" &&
          block.output?.jobPending === true &&
          typeof block.output.jobId === "string"
        ) {
          startPolling(
            block.output.jobId,
            typeof block.output.jobType === "string"
              ? block.output.jobType
              : "image_generation",
            activeSessionId,
          );
        }
      }
    }
  }, [activeSessionId, messages, startPolling]);
  const handleImageGenerated = useCallback(
    async (artifact: ImageArtifact) => {
      try {
        await onImageGenerated?.(artifact);
      } catch (error) {
        console.error("[canvas] image insertion failed:", error);
        if (artifact.jobId && activeSessionId)
          startPolling(artifact.jobId, "image_generation", activeSessionId);
      }
    },
    [onImageGenerated, activeSessionId, startPolling],
  );

  return { checkForTimedOutJobs, handleImageGenerated };
}
