import { sanitizeErrorMessage } from "@/lib/error-message";
import { fetchJob } from "@/lib/server-api";
import {
  getAddonNodeByJobType,
  getNodeDescriptor,
} from "@/providers/addon-nodes";
import { imageActionAdapters } from "@/providers/addons";
import {
  type BackgroundJob,
  isJobTerminal,
  layerDecompositionJobResultSchema,
  mjResultSchema,
} from "@zora/shared";
import { useCallback, useEffect, useRef } from "react";
import type { WorkflowNode, WorkflowOutput } from "../types";
import type { WorkflowGraph } from "./use-workflow-graph";
const uncertainSubmissionCodes = new Set([
  "provider_recovery_unavailable",
  "provider_submit_failed",
  "erase_provider_failed",
]);

function outputsWithLegacyMidjourney(node: WorkflowNode | undefined) {
  const data = node?.data;
  return (data?.outputs ?? []).map((output) =>
    data?.mjResult && output.jobId === data.originJobId && !output.mjResult
      ? { ...output, mjResult: data.mjResult }
      : output,
  );
}

export function useJobPolling(
  accessToken: string,
  graph: WorkflowGraph,
  addonHost: unknown,
) {
  const { nodes, nodesRef, updateNodeData } = graph;
  const pollingJobsRef = useRef(new Set<string>());
  const addonHostRef = useRef(addonHost);
  addonHostRef.current = addonHost;
  const settleJob = useCallback(
    async (nodeId: string, job: BackgroundJob) => {
      const node = nodesRef.current.find(
        (node) => node.id === nodeId && node.data.jobId === job.id,
      );
      if (!node) return;
      const isUncertainFailure =
        isJobTerminal(job) &&
        job.status !== "succeeded" &&
        uncertainSubmissionCodes.has(job.error_code ?? "");
      const failurePatch = (fallback: string) => ({
        ...(isUncertainFailure ? { uncertainJobId: job.id } : {}),
        error: sanitizeErrorMessage(
          job.error_message,
          isUncertainFailure
            ? "供应商可能已受理并扣费。请先核对远端任务，确认后再重新生成。"
            : fallback,
        ),
      });
      if (job.job_type === "midjourney_generation") {
        if (!isJobTerminal(job)) {
          const downloading =
            job.status === "running" &&
            (job.result?.stage === "downloading" ||
              Boolean(
                job.generation_completed_at && !job.download_completed_at,
              ));
          updateNodeData(nodeId, {
            status: job.status === "running" ? "running" : "queued",
            mjProgress: downloading
              ? "下载中"
              : typeof job.result?.progress === "string"
                ? job.result.progress
                : undefined,
          });
          return;
        }
        const result = mjResultSchema.safeParse(job.result?.mj_result);
        if (
          job.status === "succeeded" &&
          result.success &&
          typeof job.result?.asset_id === "string" &&
          typeof job.result.width === "number" &&
          typeof job.result.height === "number" &&
          typeof job.result.mime_type === "string"
        ) {
          const current = nodesRef.current.find((item) => item.id === nodeId);
          const outputs = outputsWithLegacyMidjourney(current);
          const existing = outputs.find((output) => output.jobId === job.id);
          const output = {
            ...(existing ?? {
              id: crypto.randomUUID(),
              jobId: job.id,
              assetId: job.result.asset_id,
              width: job.result.width,
              height: job.result.height,
              mimeType: job.result.mime_type,
              sourceModel: "midjourney",
              createdAt: job.completed_at ?? new Date().toISOString(),
            }),
            mjResult: result.data,
          };
          updateNodeData(nodeId, {
            status: "succeeded",
            mjResult: result.data,
            mjRunKey: undefined,
            mjProgress: undefined,
            originJobId: job.id,
            outputs: existing
              ? outputs.map((item) => (item.id === existing.id ? output : item))
              : [...outputs, output],
            currentOutputId: output.id,
            jobId: undefined,
            error: undefined,
            uncertainJobId: undefined,
            recoverableDownloadJobId: undefined,
          });
          return;
        }
        const hasRecoverableDownload =
          job.status === "failed" &&
          job.error_code !== "asset_download_expired" &&
          (job.has_saved_output ??
            (job.error_code === "asset_download_failed" &&
              Boolean(
                job.generation_completed_at && !job.download_completed_at,
              )));
        updateNodeData(nodeId, {
          status: "failed",
          jobId: undefined,
          mjRunKey: undefined,
          mjProgress: undefined,
          recoverableDownloadJobId: hasRecoverableDownload ? job.id : undefined,
          ...(hasRecoverableDownload
            ? {
                uncertainJobId: undefined,
                error: sanitizeErrorMessage(
                  job.error_message,
                  "成图已生成但本地下载失败。可先检查该连接的出站代理设置，再点击「重新下载图片（不扣费）」。",
                ),
              }
            : failurePatch("Midjourney 生成失败。")),
        });
        return;
      }
      const action = node.data.imageAction;
      if (action?.kind === "decompose") {
        if (!isJobTerminal(job)) {
          updateNodeData(nodeId, {
            status: job.status === "running" ? "running" : "queued",
          });
          return;
        }
        const result = layerDecompositionJobResultSchema.safeParse(job.result);
        const { source: _source, requestId: _request, ...settled } = action;
        if (job.status === "succeeded" && result.success) {
          const {
            canvasWidth,
            canvasHeight,
            layers,
            composite_asset_id,
            composite_signature,
          } = result.data;
          updateNodeData(nodeId, {
            jobId: undefined,
            originJobId: job.id,
            imageAction: settled,
            status: "succeeded",
            assetId: composite_asset_id,
            compositeSignature: composite_signature,
            canvasWidth,
            canvasHeight,
            layers,
            aspectRatio: `${canvasWidth}:${canvasHeight}`,
            error: undefined,
            uncertainJobId: undefined,
          });
        } else {
          updateNodeData(nodeId, {
            jobId: undefined,
            imageAction: settled,
            status: "failed",
            ...failurePatch("拆图层失败，请重试。"),
          });
        }
        return;
      }
      const actionAdapter =
        action &&
        imageActionAdapters.find(
          (adapter) =>
            adapter.jobType === job.job_type &&
            (!action.source || action.source.type === adapter.sourceType),
        );
      const modelAction =
        (action?.kind === "expand" || action?.kind === "upscale") &&
        job.job_type === "image_generation" &&
        (!action.source || action.source.type === "model");
      if (action && !actionAdapter && !modelAction) {
        updateNodeData(nodeId, {
          error: "图片工具来源不可用，请重新启用后恢复任务。",
        });
        return;
      }
      if (action) {
        if (!isJobTerminal(job)) {
          updateNodeData(nodeId, {
            status: job.status === "running" ? "running" : "queued",
            error: undefined,
          });
          return;
        }
        const result = job.result;
        const output =
          modelAction &&
          job.status === "succeeded" &&
          typeof result?.asset_id === "string" &&
          typeof result.width === "number" &&
          result.width > 0 &&
          typeof result.height === "number" &&
          result.height > 0
            ? {
                assetId: result.asset_id,
                width: result.width,
                height: result.height,
              }
            : actionAdapter?.result(job);
        const { source: _source, requestId: _requestId, ...settled } = action;
        if (actionAdapter) delete settled[actionAdapter.idempotencyField];
        updateNodeData(nodeId, {
          jobId: undefined,
          imageAction: settled,
          status: output ? "succeeded" : "failed",
          ...(output
            ? {
                originJobId: job.id,
                assetId: output.assetId,
                aspectRatio: `${output.width}:${output.height}`,
                error: undefined,
                uncertainJobId: undefined,
              }
            : {
                ...failurePatch("图片工具没有返回可用图片，请重试。"),
              }),
        });
        return;
      }
      const addon = getAddonNodeByJobType(job.job_type);
      if (
        addon?.canvasExtension?.settleJob &&
        (await addon.canvasExtension.settleJob(
          addonHostRef.current as never,
          nodeId,
          job,
          isJobTerminal(job),
        ))
      ) {
        if (isUncertainFailure)
          updateNodeData(nodeId, failurePatch("生成失败，请重试。"));
        return;
      }
      if (job.status === "succeeded") {
        const result = job.result;
        const assetId = result?.asset_id;
        const width = result?.width;
        const height = result?.height;
        const mimeType = result?.mime_type;
        if (
          typeof assetId !== "string" ||
          typeof width !== "number" ||
          typeof height !== "number" ||
          typeof mimeType !== "string"
        ) {
          updateNodeData(nodeId, {
            status: "failed",
            jobId: undefined,
            error: "任务已完成，但没有返回可用素材。",
          });
          return;
        }
        const current = nodesRef.current.find((node) => node.id === nodeId);
        const clearMidjourney =
          job.job_type === "image_generation" && node.type === "image-generator"
            ? {
                mjResult: undefined,
                mjProgress: undefined,
                mjRunKey: undefined,
              }
            : {};
        const outputs = outputsWithLegacyMidjourney(current);
        const existing = outputs.find((output) => output.jobId === job.id);
        if (!existing) {
          const output: WorkflowOutput = {
            id: crypto.randomUUID(),
            jobId: job.id,
            assetId,
            ...(typeof job.payload?.model === "string"
              ? { sourceModel: job.payload?.model }
              : {}),
            ...(job.payload?.provider_options &&
            typeof job.payload?.provider_options === "object"
              ? {
                  providerOptions: job.payload?.provider_options as Record<
                    string,
                    unknown
                  >,
                }
              : {}),
            ...(result?.provider_metadata &&
            typeof result.provider_metadata === "object"
              ? {
                  providerMetadata: result.provider_metadata as Record<
                    string,
                    unknown
                  >,
                }
              : {}),
            ...(typeof result?.duration_seconds === "number"
              ? { durationSeconds: result.duration_seconds }
              : {}),
            width,
            height,
            mimeType,
            createdAt: job.completed_at ?? new Date().toISOString(),
          };
          const nextOutputs = [...outputs, output];
          updateNodeData(nodeId, {
            ...clearMidjourney,
            outputs: nextOutputs,
            currentOutputId: output.id,
            status: "succeeded",
            jobId: undefined,
            error: undefined,
            uncertainJobId: undefined,
          });
        } else {
          updateNodeData(nodeId, {
            ...clearMidjourney,
            outputs,
            currentOutputId: existing.id,
            status: "succeeded",
            jobId: undefined,
            error: undefined,
            uncertainJobId: undefined,
          });
        }
        return;
      }
      if (isJobTerminal(job)) {
        updateNodeData(nodeId, {
          status: "failed",
          jobId: undefined,
          ...failurePatch("生成失败，请重试。"),
        });
        return;
      }
      updateNodeData(nodeId, {
        status:
          job.status === "queued" || job.status === "failed"
            ? "queued"
            : "running",
        error: undefined,
      });
    },
    [updateNodeData, nodesRef],
  );

  const pendingJobKey = nodes
    .filter(
      (node) =>
        (node.data.imageAction ||
          (node.type && getNodeDescriptor(node.type)?.jobType)) &&
        node.data.jobId,
    )
    .map((node) => node.data.jobId)
    .join("|");

  useEffect(() => {
    if (!pendingJobKey) return;
    const poll = async () => {
      for (const node of nodesRef.current) {
        const jobId =
          node.data.imageAction ||
          (node.type && getNodeDescriptor(node.type)?.jobType)
            ? node.data.jobId
            : undefined;
        if (!jobId || pollingJobsRef.current.has(jobId)) continue;
        pollingJobsRef.current.add(jobId);
        try {
          const { job } = await fetchJob(accessToken, jobId);
          await settleJob(node.id, job);
        } catch (error) {
          updateNodeData(node.id, {
            error: sanitizeErrorMessage(
              error,
              "暂时无法获取生成结果，正在重试。",
            ),
          });
          // Keep the job ID so transient network errors can recover on the next poll.
        } finally {
          pollingJobsRef.current.delete(jobId);
        }
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 3000);
    return () => window.clearInterval(timer);
  }, [accessToken, pendingJobKey, settleJob, updateNodeData, nodesRef]);
}
