import { sanitizeErrorMessage } from "@/lib/error-message";
import { generateCanvasText } from "@/lib/server-api";
import { connectedWorkflowTexts, isWorkflowTextEdge } from "@zora/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { resolveOrderedNodeReferences } from "../utils/reference-order";
import type { WorkflowGraph } from "./use-workflow-graph";

type TextGenerationState = { running: true } | { error: string };

export function useTextGeneration(
  accessToken: string,
  { nodes, nodesRef, edgesRef, updateNodeData }: WorkflowGraph,
  updateTextNodeContent: (id: string, text: string) => void,
  ensureFresh: (nodeId: string) => Promise<string>,
) {
  const active = useRef(new Map<string, AbortController>());
  const [states, setStates] = useState<Record<string, TextGenerationState>>({});
  const setState = useCallback((id: string, state?: TextGenerationState) => {
    setStates((previous) => {
      if (state) return { ...previous, [id]: state };
      if (!(id in previous)) return previous;
      const next = { ...previous };
      delete next[id];
      return next;
    });
  }, []);
  const cancel = useCallback(
    (id: string) => {
      active.current.get(id)?.abort();
      active.current.delete(id);
      setState(id);
    },
    [setState],
  );
  useEffect(() => {
    const requests = active.current;
    return () => {
      for (const controller of requests.values()) controller.abort();
      requests.clear();
    };
  }, []);
  useEffect(() => {
    for (const id of Object.keys(states)) {
      if (!nodes.some((node) => node.id === id && node.type === "text"))
        cancel(id);
    }
  }, [nodes, states, cancel]);

  const run = useCallback(
    async (id: string, model: string) => {
      if (active.current.has(id)) return;
      const snapshot = () => {
        const allNodes = nodesRef.current;
        const edges = edgesRef.current;
        const node = allNodes.find((candidate) => candidate.id === id);
        if (node?.type !== "text") return;
        const byId = new Map(
          allNodes.map((candidate) => [candidate.id, candidate]),
        );
        const imageEdges = edges.filter(
          (edge) => edge.target === id && !isWorkflowTextEdge(edge, byId),
        );
        const images = resolveOrderedNodeReferences(node, allNodes, imageEdges);
        const texts = connectedWorkflowTexts(allNodes, edges, id);
        return {
          imageEdges,
          images,
          texts,
          storedModel: node.data.model,
          payload: {
            model,
            instruction: node.data.prompt ?? "",
            currentText: node.data.text ?? "",
            upstreamTexts: texts.map(({ label, text }) => ({ label, text })),
            inputImageAssetIds: images.map(({ assetId }) => assetId),
          },
        };
      };
      const initial = snapshot();
      if (!initial || !model) return;
      updateNodeData(id, { error: undefined });
      const controller = new AbortController();
      active.current.set(id, controller);
      setState(id, { running: true });
      const isCurrent = () => active.current.get(id) === controller;
      const key = (input: typeof initial) =>
        JSON.stringify([
          input.storedModel,
          input.payload,
          input.imageEdges.map(({ id }) => id),
          input.texts.map(({ key }) => key),
        ]);
      try {
        for (const edge of initial.imageEdges) {
          if (
            nodesRef.current.some(
              (node) => node.id === edge.source && node.type === "layer-frame",
            )
          ) {
            await ensureFresh(edge.source);
            if (!isCurrent()) return;
          }
        }
        const requested = snapshot();
        if (!requested || !isCurrent()) return;
        if (requested.images.length !== requested.imageEdges.length) {
          setState(id, {
            error: "有上游节点尚未提供图片，请先上传素材或运行上游节点。",
          });
          return;
        }
        const { text } = await generateCanvasText(
          accessToken,
          requested.payload,
          controller.signal,
        );
        const latest = snapshot();
        if (isCurrent() && latest && key(latest) === key(requested))
          updateTextNodeContent(id, text);
      } catch (error) {
        if (isCurrent())
          setState(id, {
            error: sanitizeErrorMessage(error, "文本生成失败，请重试。"),
          });
      } finally {
        if (isCurrent()) {
          active.current.delete(id);
          setStates((previous) => {
            if (!previous[id] || !("running" in previous[id])) return previous;
            const next = { ...previous };
            delete next[id];
            return next;
          });
        }
      }
    },
    [
      accessToken,
      edgesRef,
      ensureFresh,
      nodesRef,
      setState,
      updateTextNodeContent,
      updateNodeData,
    ],
  );

  return { states, run, cancel };
}
