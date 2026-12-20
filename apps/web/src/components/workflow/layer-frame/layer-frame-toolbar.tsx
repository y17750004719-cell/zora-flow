import type { LayerFrameItem } from "@zora/shared";
import { Check, ExternalLink, Layers } from "lucide-react";
import { useState } from "react";
import type { WorkflowNode } from "../types";
import { useWorkflowCanvas } from "../workflow-context";
import { LayerFramePanel } from "./layer-frame-panel";

export function LayerFrameToolbar({
  node,
  selected,
  x,
  top,
  toolbarTop,
  right,
}: {
  node: WorkflowNode;
  selected: LayerFrameItem | undefined;
  x: number;
  top: number;
  toolbarTop: number;
  right: number;
}) {
  const { layerFrames, updateNodeData } = useWorkflowCanvas();
  const [panel, setPanel] = useState(true);
  if (!layerFrames) return null;
  return (
    <>
      <div
        role="toolbar"
        aria-label="图层编辑"
        className="nodrag nopan nowheel pointer-events-auto absolute z-20 flex h-[42px] -translate-x-1/2 items-center gap-1 whitespace-nowrap rounded-xl border border-border bg-card/95 px-2 text-xs shadow-card backdrop-blur-lg [&>button]:inline-flex [&>button]:h-8 [&>button]:items-center [&>button]:gap-1.5 [&>button]:rounded-md [&>button]:px-2 [&>button:hover]:bg-muted"
        style={{ left: x, top: toolbarTop - 42 - 8 }}
        onPointerDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => event.stopPropagation()}
        onWheel={(event) => event.stopPropagation()}
      >
        {selected && !selected.locked && (
          <button
            type="button"
            onClick={() => layerFrames.finishLayerDrag(node.id, selected, true)}
          >
            <ExternalLink size={16} aria-hidden="true" />
            移出画板
          </button>
        )}
        <button
          type="button"
          aria-expanded={panel}
          className={panel ? "bg-muted text-foreground" : undefined}
          onClick={() => setPanel((open) => !open)}
        >
          <Layers size={16} aria-hidden="true" />
          图层列表
        </button>
        <button type="button" onClick={layerFrames.exitEdit}>
          <Check size={16} aria-hidden="true" />
          完成编辑
        </button>
      </div>
      {panel && (
        <LayerFramePanel
          layers={node.data.layers ?? []}
          selected={selected?.id}
          onSelect={(layerId) =>
            layerFrames.selectLayer({ frameNodeId: node.id, layerId })
          }
          onChange={(layers) => {
            updateNodeData(node.id, { layers });
            layerFrames.commit();
          }}
          left={right + 12}
          top={top}
        />
      )}
    </>
  );
}
