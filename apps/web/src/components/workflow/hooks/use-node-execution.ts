import { sanitizeErrorMessage } from "@/lib/error-message";
import { supportedResolutions } from "@/lib/media-display-dimensions";
import { submitMidjourney } from "@/lib/midjourney-api";
import {
  createImageGenerationJob,
  createVideoGenerationJob,
} from "@/lib/server-api";
import { getAddonNode } from "@/providers/addon-nodes";
import { getVideoAddon } from "@/providers/addons";
import { normalizeWorkflowImageSettings } from "@/providers/image-options";
import { mjParamsSchema } from "@zora/shared";
import {
  IMAGE_ASPECT_RATIO_AUTO,
  UNSUPPORTED_PROVIDER_IMAGE_ASPECT_RATIO,
  composeWorkflowPrompt,
  imageModelSupportsAspectRatio,
  isMidjourneyModelId,
  isWorkflowTextEdge,
  parseMidjourneyModelId,
  resolveImageAspectRatioSubmission,
} from "@zora/shared";
import { useCallback, useRef } from "react";
import {
  midjourneyImageRefs,
  midjourneySubmissionParams,
} from "../midjourney/midjourney-param-helpers";
import type { WorkflowCanvasProps } from "../types";
import { loadAssetImage } from "../utils/media";
import {
  resolveOrderedNodeReferences,
  resolveOrderedNodeTextReferences,
} from "../utils/reference-order";
import type { WorkflowGraph } from "./use-workflow-graph";

export function useNodeExecution(
  {
    accessToken,
    canvas,
    imageModels,
    videoModels = [],
    midjourneyConnections = [],
  }: WorkflowCanvasProps,
  graph: WorkflowGraph,
  persistNow: () => Promise<void>,
  addonHost: unknown,
  ensureFresh?: (nodeId: string) => Promise<string>,
) {
  const { nodesRef, edgesRef, updateNodeData } = graph;
  const activeRunsRef = useRef(new Set<string>());
  const runNode = useCallback(
    async (nodeId: string) => {
      const initialNode = nodesRef.current.find((item) => item.id === nodeId);
      if (
        initialNode?.data.uncertainJobId ||
        initialNode?.data.recoverableDownloadJobId
      )
        return;
      if (
        initialNode?.type?.startsWith("midjourney-") ||
        (initialNode?.type === "image-generator" &&
          isMidjourneyModelId(initialNode.data.model))
      ) {
        if (
          activeRunsRef.current.has(nodeId) ||
          initialNode.data.jobId ||
          ["queued", "running"].includes(initialNode.data.status ?? "")
        )
          return;
        activeRunsRef.current.add(nodeId);
        const mjRunKey = initialNode.data.mjRunKey ?? crypto.randomUUID();
        updateNodeData(nodeId, {
          status: "queued",
          mjRunKey: mjRunKey,
          error: undefined,
        });
        try {
          await Promise.all(
            edgesRef.current
              .filter(
                (e) =>
                  e.target === nodeId &&
                  nodesRef.current.some(
                    (n) => n.id === e.source && n.type === "layer-frame",
                  ),
              )
              .map((e) => ensureFresh?.(e.source)),
          );
          await persistNow();
          const node = nodesRef.current.find((n) => n.id === nodeId);
          if (!node) throw new Error("Midjourney 节点已移除。");
          const params = mjParamsSchema.parse({
            ...node.data.mjParams,
            version:
              node.data.mjParams?.version ??
              parseMidjourneyModelId(node.data.model) ??
              "v8.2",
          });
          if (!params.connectionId && midjourneyConnections.length === 1)
            params.connectionId = midjourneyConnections[0]?.connectionId;
          const refs = resolveOrderedNodeReferences(
            node,
            nodesRef.current,
            edgesRef.current,
          );
          params.imageRefs = midjourneyImageRefs(params, refs);
          if (node.type !== "midjourney-result")
            assertReadyImageReferences(
              nodeId,
              nodesRef.current,
              edgesRef.current,
              refs,
            );
          if (params.imageRefs.length > 4)
            throw new Error("Midjourney 最多接收 4 张图片提示。");
          const savedAction = node.data.mjAction as
            | {
                sourceNodeId: string;
                sourceJobId?: string;
                customId: string;
                remixPrompt?: string;
              }
            | undefined;
          if (node.type === "midjourney-result" && !savedAction?.sourceJobId)
            throw new Error("Midjourney 来源无法确认，请从原结果重新发起。");
          const { job } = await submitMidjourney(
            accessToken,
            savedAction ? "action" : "imagine",
            {
              canvasId: canvas.id,
              nodeId,
              mjRunKey,
              ...(savedAction ?? {
                prompt: composeWorkflowPrompt(
                  resolveOrderedNodeTextReferences(
                    nodeId,
                    nodesRef.current,
                    edgesRef.current,
                  ),
                  node.data.prompt,
                ).replace(/[\r\n\t]+/g, " "),
                params: midjourneySubmissionParams(params),
              }),
            },
          );
          updateNodeData(nodeId, {
            jobId: job.id,
            status: "queued",
            mjRunKey: undefined,
          });
          await persistNow();
        } catch (error) {
          updateNodeData(nodeId, {
            status: "failed",
            error: sanitizeErrorMessage(error, "Midjourney 提交失败。"),
          });
        } finally {
          activeRunsRef.current.delete(nodeId);
        }
        return;
      }
      const refreshUpstream = () =>
        Promise.all(
          edgesRef.current
            .filter(
              (edge) =>
                edge.target === nodeId &&
                nodesRef.current.some(
                  (source) =>
                    source.id === edge.source && source.type === "layer-frame",
                ),
            )
            .map((edge) => ensureFresh?.(edge.source)),
        );
      const addonNode = initialNode?.type
        ? getAddonNode(initialNode.type)
        : undefined;
      if (addonNode) {
        if (activeRunsRef.current.has(nodeId)) return;
        activeRunsRef.current.add(nodeId);
        try {
          await refreshUpstream();
          await addonNode.canvasExtension?.runNode?.(
            addonHost as never,
            initialNode,
          );
        } catch (error) {
          updateNodeData(nodeId, {
            error: sanitizeErrorMessage(error, "上游图层画板无法合成。"),
          });
        } finally {
          activeRunsRef.current.delete(nodeId);
        }
        return;
      }
      if (
        !initialNode ||
        (initialNode.type !== "image-generator" &&
          initialNode.type !== "video-generator") ||
        initialNode.data.uploading ||
        initialNode.data.status === "queued" ||
        initialNode.data.status === "running" ||
        activeRunsRef.current.has(nodeId) ||
        initialNode.data.jobId
      )
        return;
      const isVideo = initialNode.type === "video-generator";
      const resolveVideoModel = (model?: string) =>
        videoModels.find((item) => item.id === (model ?? videoModels[0]?.id));
      const initialVideoModel = isVideo
        ? resolveVideoModel(initialNode.data.model)
        : undefined;
      const initialVideoAddon = getVideoAddon(initialVideoModel?.id);
      if (
        (!initialVideoModel ||
          initialVideoAddon?.requiresVideoPrompt(initialVideoModel.id) !==
            false) &&
        !composeWorkflowPrompt(
          resolveOrderedNodeTextReferences(
            nodeId,
            nodesRef.current,
            edgesRef.current,
          ),
          initialNode.data.prompt,
        )
      )
        return;
      activeRunsRef.current.add(nodeId);
      updateNodeData(nodeId, { status: "queued", error: undefined });
      try {
        if (
          !initialVideoModel ||
          initialVideoAddon?.usesVideoFrames(initialVideoModel.id) !== false
        )
          await refreshUpstream();
        await persistNow();
        const nodes = nodesRef.current;
        const edges = edgesRef.current;
        const node = nodes.find((item) => item.id === nodeId);
        if (node?.type !== initialNode.type) return;
        const videoModel = isVideo
          ? resolveVideoModel(node.data.model)
          : undefined;
        const videoAddon = getVideoAddon(videoModel?.id);
        const imageModelId = node.data.model ?? imageModels[0]?.id;
        const effectivePrompt = composeWorkflowPrompt(
          resolveOrderedNodeTextReferences(nodeId, nodes, edges),
          node.data.prompt,
        );
        if (
          !effectivePrompt &&
          (!videoModel ||
            videoAddon?.requiresVideoPrompt(videoModel.id) !== false)
        )
          throw new Error("请输入提示词或连接文本参考。");
        const useImages =
          !videoModel || videoAddon?.usesVideoFrames(videoModel.id) !== false;
        const references = useImages
          ? resolveOrderedNodeReferences(node, nodes, edges)
          : [];
        if (useImages)
          assertReadyImageReferences(nodeId, nodes, edges, references);
        if (isVideo && !videoModel)
          throw new Error("尚未配置可用的视频模型，请先配置视频 Provider。");
        const imageModel = imageModels.find((item) => item.id === imageModelId);
        const limit = isVideo
          ? (videoModel?.limits?.maxInputImages ?? 2)
          : (imageModel?.imageCapabilities?.maxInputImages ?? 14);
        if (references.length > limit)
          throw new Error(`当前模型最多支持 ${limit} 张参考图片。`);
        if (
          isVideo &&
          references.length &&
          !videoAddon &&
          videoModel?.capabilities?.imageToVideo === false
        )
          throw new Error("当前模型不支持图片输入，请选择图生视频模型。");
        if (
          isVideo &&
          !videoAddon &&
          !references.length &&
          videoModel?.capabilities?.textToVideo === false
        )
          throw new Error("当前模型需要参考图片。");
        const inputImages: string[] = [];
        let totalLength = 0;
        for (const image of references) {
          const imageData = await loadAssetImage(accessToken, image.assetId);
          totalLength += imageData.length;
          if (totalLength > 24 * 1024 * 1024)
            throw new Error("参考图片总大小不能超过 18 MB。");
          inputImages.push(imageData);
        }
        const common = {
          project_id: canvas.projectId,
          canvas_id: canvas.id,
          prompt: effectivePrompt,
          ...(inputImages.length ? { input_images: inputImages } : {}),
          node_id: nodeId,
          idempotency_key: crypto.randomUUID(),
        };
        const addonParams =
          videoAddon && videoModel
            ? videoAddon.prepareVideoRequest({
                model: videoModel.id,
                prompt: effectivePrompt,
                ...(inputImages.length ? { inputImages } : {}),
                ...(node.data.duration !== undefined
                  ? { duration: node.data.duration }
                  : {}),
                ...(node.data.resolution
                  ? { resolution: node.data.resolution }
                  : {}),
                ...(node.data.aspectRatio
                  ? { aspectRatio: node.data.aspectRatio }
                  : {}),
                ...(node.data.providerOptions
                  ? { providerOptions: node.data.providerOptions }
                  : {}),
                ...(node.data.enableAudio !== undefined
                  ? { enableAudio: node.data.enableAudio }
                  : {}),
              })
            : undefined;
        const imageSettings = isVideo
          ? {}
          : normalizeWorkflowImageSettings(
              imageModelId ?? "",
              imageModel,
              node.data,
              references.length ? "image-to-image" : "text-to-image",
            );
        const providerFraming =
          imageSettings.aspectRatio === IMAGE_ASPECT_RATIO_AUTO;
        if (
          providerFraming &&
          !imageModel?.imageCapabilities?.providerAspectRatio
        )
          throw new Error(UNSUPPORTED_PROVIDER_IMAGE_ASPECT_RATIO);
        const aspectRatio = resolveImageAspectRatioSubmission({
          selected: imageSettings.aspectRatio,
          supportsAspectRatio: imageModelSupportsAspectRatio(
            imageModel?.imageCapabilities,
          ),
        });
        const { job } = isVideo
          ? await createVideoGenerationJob(accessToken, {
              ...common,
              model: videoModel?.id,
              ...(addonParams
                ? {
                    ...(addonParams.aspectRatio
                      ? { aspect_ratio: addonParams.aspectRatio }
                      : {}),
                    ...(addonParams.resolution
                      ? { resolution: addonParams.resolution }
                      : {}),
                    ...(addonParams.duration !== undefined
                      ? { duration: addonParams.duration }
                      : {}),
                    ...(addonParams.providerOptions
                      ? { provider_options: addonParams.providerOptions }
                      : {}),
                    ...(addonParams.enableAudio !== undefined
                      ? { enable_audio: addonParams.enableAudio }
                      : {}),
                  }
                : {
                    aspect_ratio:
                      node.data.aspectRatio ??
                      videoModel?.limits?.allowedAspectRatios?.[0] ??
                      "16:9",
                    resolution:
                      node.data.resolution ??
                      supportedResolutions(videoModel)[0] ??
                      "720p",
                    ...(videoModel?.limits?.durationMode === "auto"
                      ? {}
                      : {
                          duration:
                            node.data.duration ??
                            videoModel?.limits?.defaultDuration ??
                            5,
                        }),
                  }),
              ...(node.data.enableAudio !== undefined
                ? { enable_audio: node.data.enableAudio }
                : {}),
            })
          : await createImageGenerationJob(accessToken, {
              ...common,
              ...(imageModelId ? { model: imageModelId } : {}),
              ...(providerFraming ? { aspect_ratio_mode: "provider" } : {}),
              ...(aspectRatio ? { aspect_ratio: aspectRatio } : {}),
              ...(imageSettings.resolution
                ? { resolution: imageSettings.resolution }
                : {}),
              ...(!providerFraming && imageSettings.size
                ? { size: imageSettings.size }
                : {}),
              ...(imageSettings.inputFidelity
                ? { input_fidelity: imageSettings.inputFidelity }
                : {}),
              ...(imageSettings.quality
                ? { quality: imageSettings.quality }
                : {}),
              thinking_level: imageSettings.thinkingLevel,
              output_format: imageSettings.outputFormat,
              background: imageSettings.background,
              output_compression: imageSettings.outputCompression,
              complexity: imageSettings.complexity,
              moderation: imageSettings.moderation,
              frame_count: imageSettings.frameCount,
              frame_duration_ms: imageSettings.frameDurationMs,
              svg: imageSettings.svg,
            });
        updateNodeData(nodeId, {
          status: job.status === "queued" ? "queued" : "running",
          jobId: job.id,
          error: undefined,
        });
        await persistNow().catch(() => undefined);
      } catch (error) {
        updateNodeData(nodeId, {
          status: "failed",
          jobId: undefined,
          error: sanitizeErrorMessage(error, "生成任务创建失败。"),
        });
      } finally {
        activeRunsRef.current.delete(nodeId);
      }
    },
    [
      nodesRef,
      edgesRef,
      addonHost,
      ensureFresh,
      accessToken,
      canvas.id,
      canvas.projectId,
      persistNow,
      updateNodeData,
      imageModels,
      videoModels,
      midjourneyConnections,
    ],
  );

  return runNode;
}

function assertReadyImageReferences(
  nodeId: string,
  nodes: Parameters<typeof resolveOrderedNodeReferences>[1],
  edges: Parameters<typeof resolveOrderedNodeReferences>[2],
  references: ReturnType<typeof resolveOrderedNodeReferences>,
) {
  const nodesById = new Map(nodes.map((source) => [source.id, source]));
  if (
    references.filter((image) => image.edgeId).length !==
    edges.filter(
      (edge) => edge.target === nodeId && !isWorkflowTextEdge(edge, nodesById),
    ).length
  )
    throw new Error("有上游节点尚未提供图片，请先上传素材或运行上游节点。");
}
