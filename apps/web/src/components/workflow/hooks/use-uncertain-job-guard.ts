"use client";
import type { ConfirmDialogOptions } from "@/components/ui/confirm-dialog";
import { sanitizeErrorMessage } from "@/lib/error-message";
import { retryMidjourneyDownload } from "@/lib/midjourney-api";
import { useCallback, useRef } from "react";
import type { WorkflowCanvasContextValue, WorkflowNode } from "../types";
export function useUncertainJobGuard({
  accessToken,
  canvasId,
  nodesRef,
  updateNodeData,
  persistNow,
  toast,
  confirm,
  runImageActionBase,
}: {
  accessToken: string;
  canvasId: string;
  nodesRef: React.MutableRefObject<WorkflowNode[]>;
  updateNodeData: (id: string, patch: Partial<WorkflowNode["data"]>) => void;
  persistNow: () => Promise<unknown>;
  toast?:
    | ((message: string, variant?: "info" | "success" | "error") => void)
    | undefined;
  confirm: (options: ConfirmDialogOptions) => Promise<boolean>;
  runImageActionBase: NonNullable<WorkflowCanvasContextValue["runImageAction"]>;
}) {
  const activeRedownloadsRef = useRef(new Set<string>());
  const retrySavedDownload = useCallback(
    async (nodeId: string) => {
      const node = nodesRef.current.find((item) => item.id === nodeId);
      const recoveryId = node?.data.recoverableDownloadJobId;
      if (
        !recoveryId ||
        node.data.jobId ||
        node.data.status === "queued" ||
        node.data.status === "running" ||
        activeRedownloadsRef.current.has(nodeId)
      )
        return;
      activeRedownloadsRef.current.add(nodeId);
      try {
        const { job } = await retryMidjourneyDownload(accessToken, recoveryId, {
          canvasId: canvasId,
          nodeId,
        });
        updateNodeData(nodeId, {
          jobId: job.id,
          status: job.status === "running" ? "running" : "queued",
          mjProgress: "下载中",
          recoverableDownloadJobId: undefined,
          uncertainJobId: undefined,
          error: undefined,
        });
        try {
          await persistNow();
        } catch (error) {
          toast?.(
            sanitizeErrorMessage(error, "重新下载已启动，但保存画布失败。"),
            "error",
          );
        }
      } catch (error) {
        updateNodeData(nodeId, {
          status: "failed",
          jobId: undefined,
          mjProgress: undefined,
          error: sanitizeErrorMessage(
            error,
            "无法重新下载图片，请检查连接的出站代理设置。",
          ),
        });
      } finally {
        activeRedownloadsRef.current.delete(nodeId);
      }
    },
    [accessToken, canvasId, nodesRef, persistNow, toast, updateNodeData],
  );

  const runWithUncertainConfirmation = useCallback(
    async (nodeId: string, run: () => Promise<void>) => {
      const node = nodesRef.current.find((item) => item.id === nodeId);
      const uncertainJobId = node?.data.uncertainJobId;
      const recoverableDownloadJobId = node?.data.recoverableDownloadJobId;
      const previousError = node?.data.error;
      if (activeRedownloadsRef.current.has(nodeId)) return;
      if (recoverableDownloadJobId) {
        activeRedownloadsRef.current.add(nodeId);
        try {
          if (
            !(await confirm({
              title: "已有已生成的图片",
              description:
                "该任务已在供应商侧出图，只是本地下载未完成。放弃旧图并重新生成会发起新任务并可能再次扣费，建议优先使用「重新下载图片（不扣费）」。",
              confirmLabel: "放弃旧图并重新生成",
              destructive: true,
            }))
          )
            return;
          updateNodeData(nodeId, { recoverableDownloadJobId: undefined });
          try {
            await persistNow();
          } catch {
            updateNodeData(nodeId, {
              recoverableDownloadJobId,
              error: previousError ?? "保存画布状态失败，原图仍可重新下载。",
            });
            return;
          }
          try {
            await run();
          } finally {
            const current = nodesRef.current.find((item) => item.id === nodeId);
            if (current?.data.status === "failed" && !current.data.jobId) {
              updateNodeData(nodeId, {
                recoverableDownloadJobId,
                mjRunKey: undefined,
              });
              try {
                await persistNow();
              } catch (error) {
                toast?.(
                  sanitizeErrorMessage(
                    error,
                    "原图仍可重新下载，但保存画布失败。",
                  ),
                  "error",
                );
              }
            }
          }
        } finally {
          activeRedownloadsRef.current.delete(nodeId);
        }
        return;
      }
      if (uncertainJobId) {
        const confirmed = await confirm({
          title: "供应商回执未知",
          description:
            "原任务可能已提交并扣费。确认忽略待核对状态并重新生成后，可能再次扣费。",
          confirmLabel: "确认重新生成",
          destructive: true,
        });
        if (!confirmed) return;
        updateNodeData(nodeId, { uncertainJobId: undefined });
        try {
          await persistNow();
        } catch {
          updateNodeData(nodeId, {
            uncertainJobId,
            error:
              previousError ?? "保存画布状态失败，原任务仍待核对，请稍后再试。",
          });
          return;
        }
      }
      try {
        await run();
      } finally {
        const current = nodesRef.current.find((item) => item.id === nodeId);
        if (
          uncertainJobId &&
          current &&
          !current.data.jobId &&
          !current.data.uncertainJobId &&
          current.data.status === "failed"
        ) {
          updateNodeData(nodeId, {
            uncertainJobId,
            error: `新的提交回执也无法确认。${current.data.error ?? "原任务仍待核对，请避免直接重试。"}`,
          });
          await persistNow().catch(() => undefined);
        }
      }
    },
    [confirm, nodesRef, persistNow, toast, updateNodeData],
  );
  const runImageAction = useCallback<
    NonNullable<WorkflowCanvasContextValue["runImageAction"]>
  >(
    async (action, retryId, options) => {
      if (retryId)
        return runWithUncertainConfirmation(retryId, () =>
          runImageActionBase(action, retryId, options),
        );
      await runImageActionBase(action, retryId, options);
    },
    [runWithUncertainConfirmation, runImageActionBase],
  );
  return { retrySavedDownload, runWithUncertainConfirmation, runImageAction };
}
