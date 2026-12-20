import { compositeLayerFrameApi } from "@/lib/server-api";
import {
  computeLayerCompositionSignature,
  isLayerFrameCompositeFresh,
  layerCompositeRequestSchema,
} from "@zora/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import type { WorkflowGraph } from "../hooks/use-workflow-graph";

export async function ensurePersistedLayerFrame(
  nodeId: string,
  getFrame: () => WorkflowGraph["nodes"][number] | undefined,
  ensureFresh: (nodeId: string) => Promise<string>,
  persistNow: () => Promise<void>,
) {
  for (;;) {
    const assetId = await ensureFresh(nodeId);
    await persistNow();
    const current = getFrame();
    if (current?.id !== nodeId) throw new Error("上游图层画板连接已变更。");
    if (
      current.data.assetId === assetId &&
      isLayerFrameCompositeFresh(current.data)
    )
      return assetId;
  }
}

export function useLayerFrameComposite(
  accessToken: string,
  graph: WorkflowGraph,
  notify?: (message: string) => void,
) {
  const { nodes, edges, nodesRef, updateNodeData } = graph;
  const [failures, setFailures] = useState<Record<string, string>>({});
  const reported = useRef(new Map<string, string>());
  const previousAssets = useRef(new Map<string, string>());
  const pending = useRef(
    new Map<
      string,
      {
        promise: Promise<string | undefined>;
        controller: AbortController;
      }
    >(),
  );
  useEffect(() => {
    const tasks = pending.current;
    return () => {
      for (const { controller } of tasks.values()) controller.abort();
      tasks.clear();
    };
  }, []);
  const ensureFresh = useCallback(
    async (nodeId: string): Promise<string> => {
      for (;;) {
        const data = nodesRef.current.find(
          (node) => node.id === nodeId && node.type === "layer-frame",
        )?.data;
        if (!data || data.status !== "succeeded")
          throw new Error("图层画板尚未就绪。");
        const signature = computeLayerCompositionSignature(data);
        if (signature === "empty")
          throw new Error("当前图层画板没有可见图层，请至少显示一个图层。");
        if (data.assetId && isLayerFrameCompositeFresh(data))
          return data.assetId;
        const key = `${nodeId}:${signature}`;
        let task = pending.current.get(key);
        if (!task) {
          const controller = new AbortController();
          const promise = compositeLayerFrameApi(
            accessToken,
            layerCompositeRequestSchema.parse(data),
            controller.signal,
          )
            .then((result) => {
              controller.signal.throwIfAborted();
              const current = nodesRef.current.find(
                (node) => node.id === nodeId,
              );
              if (
                !current ||
                computeLayerCompositionSignature(current.data) !== signature
              )
                return;
              if (result.signature !== signature)
                throw new Error("图层合成结果与当前画板不匹配。");
              if (
                current.data.assetId &&
                current.data.assetId !== result.assetId
              )
                previousAssets.current.set(current.data.assetId, nodeId);
              updateNodeData(nodeId, {
                assetId: result.assetId,
                compositeSignature: signature,
              });
              if (reported.current.delete(nodeId))
                setFailures((previous) => {
                  const next = { ...previous };
                  delete next[nodeId];
                  return next;
                });
              return result.assetId;
            })
            .finally(() => pending.current.delete(key));
          task = { promise, controller };
          pending.current.set(key, task);
        }
        const assetId = await task.promise;
        if (assetId) return assetId;
      }
    },
    [accessToken, nodesRef, updateNodeData],
  );

  const refreshAll = useCallback(async () => {
    await Promise.all(
      nodesRef.current
        .filter(
          ({ type, data }) =>
            type === "layer-frame" &&
            data.status === "succeeded" &&
            computeLayerCompositionSignature(data) !== "empty" &&
            !isLayerFrameCompositeFresh(data),
        )
        .map(({ id }) => ensureFresh(id)),
    );
    const replacements = new Map<string, string | null>();
    const frames = nodesRef.current.filter(
      ({ type, data }) => type === "layer-frame" && data.status === "succeeded",
    );
    for (const [asset, nodeId] of previousAssets.current) {
      const frame = frames.find(({ id }) => id === nodeId);
      if (
        frame &&
        isLayerFrameCompositeFresh(frame.data) &&
        frame.data.assetId
      ) {
        if (
          frame.data.assetId !== asset &&
          !frames.some(
            ({ data }) =>
              data.assetId === asset && isLayerFrameCompositeFresh(data),
          )
        )
          replacements.set(asset, frame.data.assetId);
      } else {
        replacements.set(asset, null);
      }
    }
    for (const { data } of frames)
      if (
        data.assetId &&
        computeLayerCompositionSignature(data) === "empty" &&
        !frames.some(
          (frame) =>
            frame.data.assetId === data.assetId &&
            isLayerFrameCompositeFresh(frame.data),
        )
      )
        replacements.set(data.assetId, null);
    return replacements;
  }, [nodesRef, ensureFresh]);

  useEffect(() => {
    const stale = nodes.filter(
      (node) =>
        node.type === "layer-frame" &&
        node.data.status === "succeeded" &&
        !node.dragging &&
        !node.resizing &&
        (node.selected || edges.some((edge) => edge.source === node.id)) &&
        !isLayerFrameCompositeFresh(node.data) &&
        computeLayerCompositionSignature(node.data) !== "empty",
    );
    if (!stale.length) return;
    const timer = window.setTimeout(() => {
      for (const node of stale) {
        const signature = computeLayerCompositionSignature(node.data);
        if (reported.current.get(node.id) === signature) continue;
        void ensureFresh(node.id).catch((error: unknown) => {
          if (error instanceof DOMException && error.name === "AbortError")
            return;
          const current = nodesRef.current.find(({ id }) => id === node.id);
          if (
            !current ||
            isLayerFrameCompositeFresh(current.data) ||
            computeLayerCompositionSignature(current.data) !== signature ||
            reported.current.get(node.id) === signature
          )
            return;
          reported.current.set(node.id, signature);
          setFailures((previous) => ({ ...previous, [node.id]: signature }));
          notify?.("图层合成更新失败，使用图片工具时可重试。");
        });
      }
    }, 600);
    return () => window.clearTimeout(timer);
  }, [nodes, edges, ensureFresh, nodesRef, notify]);
  return { ensureFresh, refreshAll, failures };
}
