import { useImageModelPreference } from "@/hooks/use-image-model-preference";
import { sanitizeErrorMessage } from "@/lib/error-message";
import {
  type ImageModelInfo,
  createImageGenerationJob,
} from "@/lib/server-api";
import { normalizeWorkflowImageSettings } from "@/providers/image-options";
import type { Edge } from "@xyflow/react";
import {
  IMAGE_ASPECT_RATIO_AUTO,
  imageModelSupportsAspectRatio,
  isLayerDecompositionOnlyModel,
  isMidjourneyModelId,
  isValidWorkflowConnection,
  resolveImageAspectRatioSubmission,
} from "@zora/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  WorkflowCanvasContextValue,
  WorkflowNode,
  WorkflowNodeData,
} from "../types";
import {
  imageBlobToDataUrl,
  loadSameOriginImageObjectUrl,
} from "../utils/same-origin-image";
import { useWorkflowCanvas } from "../workflow-context";

export const VISUAL_REFERENCE_LIMIT = 24 * 1024 * 1024;
export const NO_VISUAL_IMAGE_MODELS =
  "没有可用的参考图生图模型，请前往设置配置。";

export type VisualImageEditRequest = {
  sourceNodeId: string;
  sourceAssetId: string;
  label: string;
  prompt: string;
  modelId: string;
  sourceRatio?: string | undefined;
  signal: AbortSignal;
  prepareReferences?: (
    original: () => Promise<string>,
    signal: AbortSignal,
  ) => Promise<string[]>;
};

export function resolveUsableVisualImageModels(
  models: readonly ImageModelInfo[],
) {
  return models.filter(
    ({ id, model, imageCapabilities }) =>
      !isMidjourneyModelId(id) &&
      !isMidjourneyModelId(model) &&
      !isLayerDecompositionOnlyModel(imageCapabilities) &&
      imageCapabilities?.maxInputImages !== 0,
  );
}

export function resolveDefaultVisualImageModel(
  models: readonly ImageModelInfo[],
  sourceModel?: string,
  preferences: readonly string[] = [],
) {
  return (
    [sourceModel, ...preferences]
      .map((id) => models.find((model) => model.id === id))
      .find(Boolean) ?? models[0]
  );
}

export function resolveVisualSourceEdgeOrigin(
  source: WorkflowNode,
  nodes: readonly WorkflowNode[],
  edges: readonly Edge[],
  target: string,
) {
  if (edges.length >= 2000) return undefined;
  const upstream =
    source.type === "image-preview"
      ? edges
          .filter((edge) => edge.target === source.id)
          .map((edge) => edge.source)
      : [source.id];
  return upstream.find((id) =>
    isValidWorkflowConnection(nodes, edges, {
      source: id,
      sourceHandle: "image",
      target,
      targetHandle: "image",
    }),
  );
}

type VisualEditOptions = Pick<
  WorkflowCanvasContextValue,
  "accessToken" | "canvas" | "imageModels" | "updateNodeData"
> & {
  graph: Pick<
    import("./use-workflow-graph").WorkflowGraph,
    "nodesRef" | "edgesRef" | "setEdges" | "setNodes"
  >;
  appendImage: (
    source: string,
    data: WorkflowNodeData,
    type: string,
    gap: number,
  ) => string;
  commit: () => void;
  persistNow: () => Promise<void>;
  focusNode: (node: WorkflowNode) => void;
};

export async function runVisualImageEdit(
  options: VisualEditOptions,
  request: VisualImageEditRequest,
) {
  const {
    accessToken,
    canvas,
    graph,
    appendImage,
    imageModels,
    commit,
    persistNow,
    updateNodeData,
    focusNode,
  } = options;
  const { signal, sourceNodeId, sourceAssetId, prompt, label, modelId } =
    request;
  const { nodesRef, edgesRef, setNodes, setEdges } = graph;
  function checkSource() {
    signal.throwIfAborted();
    const source = nodesRef.current.find((node) => node.id === sourceNodeId);
    if (!source) throw new Error("原图节点已不存在。");
    if (nodesRef.current.length >= 500)
      throw new Error("画布已达到 500 个节点，请先删除部分节点。");
    return source;
  }
  checkSource();
  const model = resolveUsableVisualImageModels(imageModels).find(
    ({ id }) => id === modelId,
  );
  if (!model) throw new Error(NO_VISUAL_IMAGE_MODELS);
  const original = async () => {
    const image = await loadSameOriginImageObjectUrl(
      sourceAssetId,
      accessToken,
      signal,
    );
    try {
      if (Math.ceil(image.blob.size / 3) * 4 >= VISUAL_REFERENCE_LIMIT)
        throw new Error("参考图片编码后不能超过 24 MB。");
      return await imageBlobToDataUrl(image.blob, signal);
    } finally {
      image.release();
    }
  };
  const references = request.prepareReferences
    ? await request.prepareReferences(original, signal)
    : [await original()];
  if (
    !references.length ||
    references.length > (model.imageCapabilities?.maxInputImages ?? 1)
  )
    throw new Error("参考图片数量超出当前模型的限制。");
  if (
    references.reduce((total, image) => total + image.length, 0) >
    VISUAL_REFERENCE_LIMIT
  )
    throw new Error("参考图片编码后不能超过 24 MB。");
  const source = checkSource();
  const settings = normalizeWorkflowImageSettings(
    model.id,
    model,
    {
      aspectRatio: request.sourceRatio ?? source.data.aspectRatio,
    },
    "image-to-image",
  );
  const aspectRatio = resolveImageAspectRatioSubmission({
    selected: settings.aspectRatio,
    supportsAspectRatio: imageModelSupportsAspectRatio(model.imageCapabilities),
  });
  commit();
  const id = appendImage(
    source.id,
    {
      ...settings,
      label,
      prompt,
      model: model.id,
      status: "queued",
      outputs: [],
    },
    "image-generator",
    32,
  );
  const origin = resolveVisualSourceEdgeOrigin(
    source,
    nodesRef.current,
    edgesRef.current,
    id,
  );
  if (origin) {
    const edge = {
      id: crypto.randomUUID(),
      source: origin,
      sourceHandle: "image",
      target: id,
      targetHandle: "image",
    };
    const next = [...edgesRef.current, edge];
    edgesRef.current = next;
    setEdges(next);
  }
  let submitting = false;
  let accepted = false;
  try {
    await persistNow();
    signal.throwIfAborted();
    submitting = true;
    const { job } = await createImageGenerationJob(accessToken, {
      project_id: canvas.projectId,
      canvas_id: canvas.id,
      node_id: id,
      idempotency_key: crypto.randomUUID(),
      model: model.id,
      prompt,
      input_images: references,
      ...(aspectRatio ? { aspect_ratio: aspectRatio } : {}),
      ...(settings.aspectRatio === IMAGE_ASPECT_RATIO_AUTO
        ? { aspect_ratio_mode: "provider" }
        : {}),
      resolution: settings.resolution,
      size: settings.size,
      quality: settings.quality,
      input_fidelity: settings.inputFidelity,
      thinking_level: settings.thinkingLevel,
      output_format: settings.outputFormat,
      background: settings.background,
      output_compression: settings.outputCompression,
      complexity: settings.complexity,
      moderation: settings.moderation,
      frame_count: settings.frameCount,
      frame_duration_ms: settings.frameDurationMs,
      svg: settings.svg,
    });
    accepted = true;
    updateNodeData(id, {
      status: job.status === "queued" ? "queued" : "running",
      jobId: job.id,
    });
    commit();
    await persistNow();
    const result = nodesRef.current.find((node) => node.id === id);
    if (result && !signal.aborted) focusNode(result);
  } catch (error) {
    if (!submitting && signal.aborted) {
      const remainingNodes = nodesRef.current.filter((node) => node.id !== id);
      const remainingEdges = edgesRef.current.filter(
        (edge) => edge.target !== id && edge.source !== id,
      );
      nodesRef.current = remainingNodes;
      edgesRef.current = remainingEdges;
      setNodes(remainingNodes);
      setEdges(remainingEdges);
      await persistNow();
    } else if (!accepted) {
      updateNodeData(id, {
        status: "failed",
        error: sanitizeErrorMessage(error, "生成任务创建失败。"),
      });
      commit();
      await persistNow();
    }
    throw error;
  }
}

export function useVisualImageEdit(options: VisualEditOptions) {
  const {
    accessToken,
    canvas,
    imageModels,
    graph: { nodesRef, edgesRef, setEdges, setNodes },
    appendImage,
    updateNodeData,
    commit,
    persistNow,
    focusNode,
  } = options;
  return useCallback(
    (request: VisualImageEditRequest) =>
      runVisualImageEdit(
        {
          accessToken,
          canvas,
          imageModels,
          graph: { nodesRef, edgesRef, setEdges, setNodes },
          appendImage,
          updateNodeData,
          commit,
          persistNow,
          focusNode,
        },
        request,
      ),
    [
      accessToken,
      canvas,
      imageModels,
      nodesRef,
      edgesRef,
      setEdges,
      setNodes,
      appendImage,
      updateNodeData,
      commit,
      persistNow,
      focusNode,
    ],
  );
}

export type VisualToolProps = {
  node: WorkflowNode;
  assetId: string;
  onClose: () => void;
};

export function useVisualImageModel(node: WorkflowNode) {
  const { imageModels, openProviderSettings } = useWorkflowCanvas();
  const { preference } = useImageModelPreference(false, false);
  const models = resolveUsableVisualImageModels(imageModels);
  const [selected, selectModel] = useState<string>();
  const model =
    models.find(({ id }) => id === selected) ??
    resolveDefaultVisualImageModel(models, node.data.model, preference.models);
  return { models, model, selectModel, openProviderSettings };
}

export function useVisualImageSubmission(
  nodeId: string,
  assetId: string,
  onClose: () => void,
) {
  const { runVisualImageEdit } = useWorkflowCanvas();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  async function submit(
    values: Omit<
      VisualImageEditRequest,
      "sourceNodeId" | "sourceAssetId" | "signal"
    >,
  ) {
    if (pending.current) return;
    if (!runVisualImageEdit) {
      setError("画布生成队列尚未就绪。");
      return;
    }
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError("");
    try {
      await runVisualImageEdit({
        ...values,
        sourceNodeId: nodeId,
        sourceAssetId: assetId,
        signal: controller.signal,
      });
      if (!controller.signal.aborted) onClose();
    } catch (cause) {
      if (!controller.signal.aborted)
        setError(sanitizeErrorMessage(cause, "生成任务创建失败。"));
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  return { busy, error, setError, submit };
}
