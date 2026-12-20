import { sanitizeErrorMessage } from "@/lib/error-message";
import {
  createImageRegionEditJob,
  createLayerDecompositionJob,
} from "@/lib/server-api";
import { imageActionAdapters } from "@/providers/addons";
import { imageEraseBindingSchema } from "@zora/shared";
import { useCallback, useRef } from "react";
import type {
  WorkflowCanvasContextValue,
  WorkflowCanvasProps,
  WorkflowNodeData,
} from "../types";
import { actionLabels } from "../utils/image-action";
import type { WorkflowGraph } from "./use-workflow-graph";

type ActionRun = NonNullable<WorkflowNodeData["imageAction"]>;

export function useImageAction(
  { accessToken, canvas, refreshImageActions, syncRemote }: WorkflowCanvasProps,
  { nodesRef, updateNodeData }: WorkflowGraph,
  actions: WorkflowCanvasContextValue["actions"],
  appendImage: NonNullable<WorkflowCanvasContextValue["appendImage"]>,
  persistNow: () => Promise<void>,
) {
  const submitting = useRef(new Set<string>());
  return useCallback(
    async (
      action: ActionRun,
      retryId?: string,
      options?: Parameters<
        NonNullable<WorkflowCanvasContextValue["runImageAction"]>
      >[2],
    ) => {
      const lock = `${action.sourceNodeId}:${action.kind}`;
      const existing = nodesRef.current.find(
        ({ data }) =>
          data.imageAction?.sourceNodeId === action.sourceNodeId &&
          data.imageAction.kind === action.kind &&
          (data.status === "running" || data.status === "queued") &&
          (action.kind === "upscale" || Boolean(data.jobId)),
      );
      if (submitting.current.has(lock) || existing) {
        if (action.kind === "expand" && !retryId)
          throw new Error("这张图片已有扩图任务在执行。");
        return;
      }
      submitting.current.add(lock);
      let nodeId = retryId;
      const source =
        (action.kind === "decompose" ? actions?.decompose : action.source) ??
        actions?.[action.kind];
      const adapter = imageActionAdapters.find(
        (item) => item.sourceType === source?.type,
      );
      const binding =
        (action.kind === "expand" ||
          action.kind === "upscale" ||
          action.kind === "decompose") &&
        source?.type === "model"
          ? imageEraseBindingSchema.safeParse(source).data
          : undefined;
      const idempotencyField = binding
        ? "requestId"
        : adapter?.idempotencyField;
      let pending = action;
      try {
        if (
          !source ||
          !idempotencyField ||
          (action.kind === "decompose" && !binding) ||
          (action.kind === "expand" && !action.expand)
        )
          throw new Error("图片工具来源不可用，请重新配置。");
        const prepared =
          options?.prepared ??
          (await adapter?.prepare(accessToken, action.kind, source));
        const key = action[idempotencyField];
        const idempotencyKey =
          typeof key === "string" ? key : crypto.randomUUID();
        pending = { ...action, source, [idempotencyField]: idempotencyKey };
        const patch: Partial<WorkflowNodeData> = {
          status: "queued",
          error: undefined,
          ...(options ? { aspectRatio: options.targetAspectRatio } : {}),
          imageAction: pending,
        };
        if (nodeId) updateNodeData(nodeId, patch);
        else
          nodeId = appendImage(
            action.sourceNodeId,
            {
              ...patch,
              label: `${actionLabels[action.kind]}结果`,
            },
            action.kind === "decompose" ? "layer-frame" : undefined,
          );
        options?.onQueued?.();
        await persistNow();
        const jobId =
          binding && action.kind === "decompose"
            ? (
                await createLayerDecompositionJob(accessToken, {
                  canvasId: canvas.id,
                  sourceNodeId: action.sourceNodeId,
                  nodeId,
                  imageAssetId: action.imageAssetId,
                  binding,
                  note: action.note ?? "",
                  requestId: idempotencyKey,
                  ...(pending.decomposeOptions
                    ? { options: pending.decomposeOptions }
                    : {}),
                })
              ).job.id
            : binding && action.kind === "upscale"
              ? (
                  await createImageRegionEditJob(accessToken, {
                    operation: "upscale",
                    canvasId: canvas.id,
                    sourceNodeId: action.sourceNodeId,
                    nodeId,
                    imageAssetId: action.imageAssetId,
                    binding,
                    ...(action.resolution
                      ? { resolution: action.resolution }
                      : {}),
                    note: action.note ?? "",
                    requestId: idempotencyKey,
                  })
                ).job.id
              : binding && action.expand
                ? (
                    await createImageRegionEditJob(accessToken, {
                      operation: "expand",
                      canvasId: canvas.id,
                      sourceNodeId: action.sourceNodeId,
                      nodeId,
                      imageAssetId: action.imageAssetId,
                      expand: action.expand,
                      ...(action.resolution && action.resolution !== "8k"
                        ? { resolution: action.resolution }
                        : {}),
                      binding,
                      note: action.note ?? "",
                      requestId: idempotencyKey,
                    })
                  ).job.id
                : await prepared?.submit({
                    projectId: canvas.projectId,
                    canvasId: canvas.id,
                    nodeId,
                    imageAssetId: action.imageAssetId,
                    maskAssetId: action.maskAssetId,
                    expand: action.expand,
                    params: action.params,
                    note: action.note,
                    idempotencyKey,
                  });
        if (!jobId) throw new Error("图片工具未返回任务编号。");
        updateNodeData(nodeId, { jobId, imageAction: pending });
        await persistNow().catch(() => undefined);
      } catch (error) {
        const bindingChanged =
          error &&
          typeof error === "object" &&
          "status" in error &&
          error.status === 409;
        if (bindingChanged) {
          void refreshImageActions?.();
          void syncRemote?.().catch(() => undefined);
        }
        if (!nodeId) throw error;
        const clearIdempotency =
          error &&
          typeof error === "object" &&
          "status" in error &&
          Number(error.status) >= 400 &&
          Number(error.status) < 500 &&
          idempotencyField;
        if (clearIdempotency) {
          const {
            [idempotencyField]: _idempotency,
            source: _source,
            ...rest
          } = pending;
          pending = rest as ActionRun;
        }
        updateNodeData(nodeId, {
          status: "failed",
          jobId: undefined,
          error: sanitizeErrorMessage(error, "图片工具提交失败，请重试。"),
          imageAction: pending,
        });
        if (clearIdempotency) void persistNow().catch(() => undefined);
      } finally {
        submitting.current.delete(lock);
      }
    },
    [
      actions,
      accessToken,
      appendImage,
      canvas.id,
      canvas.projectId,
      nodesRef,
      persistNow,
      refreshImageActions,
      syncRemote,
      updateNodeData,
    ],
  );
}
