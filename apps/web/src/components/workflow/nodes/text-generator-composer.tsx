import {
  GenerateButton,
  GeneratorComposer,
} from "@/components/canvas/generator-composer";
import { ImageLightbox } from "@/components/chat/image-lightbox";
import { useToast } from "@/components/toast";
import { ModelSelect } from "@/components/ui/motif/model-select";
import { SortableAttachmentStrip } from "@/components/ui/motif/sortable-attachment-strip";
import { localMediaUrl } from "@/lib/local-media-url";
import { isWorkflowTextEdge } from "@zora/shared";
import { Square } from "lucide-react";
import { useState } from "react";
import type { ImageReference, WorkflowNodeData } from "../types";
import {
  resolveOrderedNodeReferences,
  resolveOrderedNodeTextReferences,
} from "../utils/reference-order";
import { useWorkflowCanvas } from "../workflow-context";
import { ReferenceImageMenu } from "./reference-image-menu";
import { TextReferenceStrip } from "./text-reference-strip";

export function TextGeneratorComposer({
  id,
  data,
  position,
}: {
  id: string;
  data: WorkflowNodeData;
  position: { x: number; y: number };
}) {
  const {
    chatModels = [],
    defaultChatModel,
    nodesRef,
    edgesRef,
    composerBoundaryRef,
    textGeneration,
    updateNodeData,
    openProviderSettings,
    reorderNodeReferences,
    removeNodeReference,
  } = useWorkflowCanvas();
  const toast = useToast(true)?.toast;
  const selected =
    chatModels.find(({ id }) => id === data.model) ??
    chatModels.find(({ id }) => id === defaultChatModel) ??
    chatModels[0];
  const state = textGeneration?.states[id];
  const running = !!state && "running" in state;
  const error = state && "error" in state ? state.error : undefined;
  const noticeError = error ?? data.error;
  const uploading = Boolean(data.uploading);
  const nodes = nodesRef.current;
  const edges = edgesRef.current;
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const node = byId.get(id);
  const incomingTexts = resolveOrderedNodeTextReferences(id, nodes, edges);
  const images = node ? resolveOrderedNodeReferences(node, nodes, edges) : [];
  const [preview, setPreview] = useState<ImageReference | null>(null);
  const hasImage = edges.some(
    (edge) => edge.target === id && !isWorkflowTextEdge(edge, byId),
  );
  const canSubmit = () =>
    !!(
      nodesRef.current
        .find((candidate) => candidate.id === id)
        ?.data.prompt?.trim() ||
      data.text?.trim() ||
      incomingTexts.some(({ summary }) => summary) ||
      hasImage
    );
  const run = () => {
    if (!running && !uploading && selected && canSubmit())
      void textGeneration?.run(id, selected.id);
  };
  return (
    <GeneratorComposer
      kind="text"
      position={position}
      prompt={data.prompt ?? ""}
      onPromptChange={(prompt) => updateNodeData(id, { prompt })}
      placeholder={
        data.text?.trim()
          ? "输入改写、扩写、翻译或润色要求…"
          : "描述你想生成的文本内容…"
      }
      onGenerate={run}
      loading={running}
      uploading={uploading}
      references={
        <>
          <TextReferenceStrip
            id={id}
            references={incomingTexts}
            disabled={running}
          />
          <SortableAttachmentStrip
            label="参考图片"
            items={images.map((image) => ({
              id: image.key,
              name: image.label,
              src: image.imageUrl,
              size: "md",
              onPreview: () => setPreview(image),
              ...(!running &&
                removeNodeReference && {
                  onRemove: () => removeNodeReference(id, image.key),
                }),
            }))}
            onReorder={
              !running && reorderNodeReferences
                ? (from, to) => {
                    const first = images[from];
                    const second = images[to];
                    if (first && second)
                      reorderNodeReferences(id, first.key, second.key);
                  }
                : undefined
            }
          />
          <ReferenceImageMenu
            nodeId={id}
            label="上传图片"
            ariaLabel="上传文本参考图"
            disabled={running || uploading || images.length >= 8}
          />
        </>
      }
      notice={
        <>
          {preview && (
            <ImageLightbox
              src={localMediaUrl("", preview.assetId)}
              alt={preview.label}
              onClose={() => setPreview(null)}
            />
          )}
          {uploading && (
            <output className="px-1 py-1 text-xs text-muted-foreground">
              图片上传中…
            </output>
          )}
          {noticeError && (
            <p role="alert" className="px-1 py-1 text-xs text-destructive">
              {noticeError}
            </p>
          )}
        </>
      }
    >
      {selected ? (
        <ModelSelect
          ariaLabel="文本生成模型"
          value={selected.id}
          groups={[
            {
              id: "chat",
              label: "对话模型",
              models: chatModels.map((model) => ({
                id: model.id,
                name: model.displayName || model.name,
                keywords: [model.provider],
              })),
            },
          ]}
          disabled={running}
          onValueChange={(model) => updateNodeData(id, { model })}
          portalContainer={composerBoundaryRef}
          collisionBoundary={composerBoundaryRef?.current ?? undefined}
          triggerClassName="max-w-[80%] px-2 py-1.5 hover:bg-muted"
          side="top"
        />
      ) : (
        <div className="pl-1 text-xs text-muted-foreground">
          没有可用的对话模型
          {openProviderSettings && (
            <button
              type="button"
              className="ml-2 text-primary underline"
              onClick={() =>
                void openProviderSettings().catch(() =>
                  toast?.("画布保存失败，无法打开设置。", "error"),
                )
              }
            >
              供应商设置
            </button>
          )}
        </div>
      )}
      {running ? (
        <button
          type="button"
          className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground hover:bg-primary/80"
          aria-label="取消文本生成"
          title="取消文本生成"
          onClick={() => textGeneration?.cancel(id)}
        >
          <Square size={12} fill="currentColor" aria-hidden="true" />
        </button>
      ) : (
        <GenerateButton
          label={error ? "重试文本生成" : "生成文本"}
          run={run}
          disabled={uploading || !selected || !canSubmit()}
          loading={false}
        />
      )}
    </GeneratorComposer>
  );
}
