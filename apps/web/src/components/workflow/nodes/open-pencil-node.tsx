import { OpenPencilIcon } from "@/components/icons/open-pencil-icon";
import { useDesignApps } from "@/lib/design-apps/design-apps-context";
import { getImageDisplayDimensions } from "@/lib/media-display-dimensions";
import { useOpenPencil } from "@/lib/open-pencil/open-pencil-context";
import type { NodeProps } from "@xyflow/react";
import { useState } from "react";
import { useNodeAuthoritativeSize } from "../hooks/use-sync-node-handle-internals";
import type { WorkflowNode } from "../types";
import { useWorkflowCanvas } from "../workflow-context";
import { WorkflowNodeFrame, WorkflowNodeResizer } from "./workflow-node-frame";
import { WorkflowNodeLabel } from "./workflow-node-label";
import { WorkflowPreviewImage } from "./workflow-preview-image";

export const openPencilNodeSize = getImageDisplayDimensions("1:1");

export function OpenPencilNode({
  id,
  data,
  selected,
  width,
  height,
}: NodeProps<WorkflowNode>) {
  const editor = useOpenPencil();
  const designApps = useDesignApps();
  const { updateNodeData } = useWorkflowCanvas();
  const [missingAsset, setMissingAsset] = useState<string>();
  const session = editor?.session;
  const active =
    session?.kind === "project-document" &&
    session.binding.nodeId === id &&
    session.binding.documentId === data.designDocumentId
      ? session
      : undefined;
  const previewPending =
    !!data.sourceRevision && data.previewRevision !== data.sourceRevision;
  const previewAssetId = data.previewAssetId;
  const previewMissing = !!previewAssetId && missingAsset === previewAssetId;
  const hasPreview = !!previewAssetId && !previewMissing;
  const size = useNodeAuthoritativeSize(
    id,
    width ?? openPencilNodeSize.width,
    height ?? openPencilNodeSize.height,
  );
  const open = () => {
    if (designApps?.isEnabled("open-pencil") === false) {
      void designApps.explainDisabled("open-pencil");
      return;
    }
    void editor?.openDocument(id, data.designDocumentId);
  };
  return (
    <WorkflowNodeFrame
      data-node-kind="open-pencil"
      style={size}
      onDoubleClick={(event) => {
        event.stopPropagation();
        open();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Enter" || !selected || event.repeat) return;
        event.preventDefault();
        event.stopPropagation();
        open();
      }}
      header={
        <WorkflowNodeLabel
          icon={<OpenPencilIcon width={15} height={15} />}
          label={data.label}
        />
      }
    >
      <WorkflowNodeResizer selected={selected} />
      <div
        className="workflow-generator-preview relative"
        data-empty={!hasPreview}
        title={
          previewPending
            ? "封面待更新"
            : previewMissing
              ? "封面暂不可用"
              : undefined
        }
      >
        {hasPreview ? (
          <WorkflowPreviewImage
            key={previewAssetId}
            assetId={previewAssetId}
            mimeType="image/png"
            alt={`${data.label}封面`}
            onLoad={({ currentTarget: { naturalWidth, naturalHeight } }) => {
              const aspectRatio = `${naturalWidth}:${naturalHeight}`;
              if (
                naturalWidth > 0 &&
                naturalHeight > 0 &&
                aspectRatio !== data.aspectRatio
              )
                updateNodeData(id, { aspectRatio });
            }}
            onError={() => {
              setMissingAsset(previewAssetId);
              if (data.aspectRatio !== undefined)
                updateNodeData(id, { aspectRatio: undefined });
            }}
            className="pointer-events-none h-full w-full object-contain"
          />
        ) : null}
        {active?.dirty && (
          <span
            role="img"
            aria-label="未保存"
            className="pointer-events-none absolute right-2 top-2 size-1.5 rounded-full bg-foreground/50"
          />
        )}
        {active?.saving && (
          <output className="pointer-events-none absolute inset-0 grid place-items-center bg-background/80 text-xs">
            保存中…
          </output>
        )}
        {editor?.bundleError && (
          <p className="pointer-events-none absolute inset-x-2 bottom-2 rounded-md bg-background/95 p-2 text-xs">
            {editor.bundleError}
          </p>
        )}
      </div>
    </WorkflowNodeFrame>
  );
}
