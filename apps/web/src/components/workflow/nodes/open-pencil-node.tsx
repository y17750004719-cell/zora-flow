import { OpenPencilIcon } from "@/components/icons/open-pencil-icon";
import { useOpenPencil } from "@/lib/open-pencil/open-pencil-context";
import type { NodeProps } from "@xyflow/react";
import { useId } from "react";
import { useNodeAuthoritativeSize } from "../hooks/use-sync-node-handle-internals";
import type { WorkflowNode } from "../types";
import { WorkflowNodeFrame, WorkflowNodeResizer } from "./workflow-node-frame";
import { WorkflowNodeLabel } from "./workflow-node-label";

export const openPencilNodeSize = { width: 248, height: 248 };

export function OpenPencilNode({
  id,
  data,
  selected,
  width,
  height,
}: NodeProps<WorkflowNode>) {
  const editor = useOpenPencil();
  const grid = useId();
  const size = useNodeAuthoritativeSize(
    id,
    width ?? openPencilNodeSize.width,
    height ?? openPencilNodeSize.height,
  );
  const open = () =>
    void editor?.openOpenPencil({ source: "node", nodeId: id });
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
      <div className="relative size-full overflow-hidden rounded-[8px] bg-muted text-foreground">
        <svg
          viewBox="0 0 248 248"
          className="pointer-events-none size-full"
          aria-hidden="true"
        >
          <defs>
            <pattern
              id={grid}
              width="16"
              height="16"
              patternUnits="userSpaceOnUse"
            >
              <path
                d="M16 0H0V16"
                fill="none"
                stroke="currentColor"
                opacity=".07"
              />
            </pattern>
          </defs>
          <rect width="248" height="248" fill={`url(#${grid})`} />
          <rect
            x="34"
            y="42"
            width="180"
            height="164"
            rx="10"
            className="fill-card stroke-foreground/15"
          />
          <rect
            x="50"
            y="60"
            width="66"
            height="44"
            rx="6"
            fill="none"
            stroke="currentColor"
            strokeDasharray="3 3"
            opacity=".45"
          />
          <circle
            cx="158"
            cy="82"
            r="21"
            fill="none"
            stroke="currentColor"
            opacity=".65"
          />
          <path
            d="M52 152C88 112 134 176 192 128"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
          <path
            d="M52 179H137M52 191H103"
            stroke="currentColor"
            strokeWidth="6"
            strokeLinecap="round"
            opacity=".18"
          />
        </svg>
        <span className="pointer-events-none absolute right-2 top-2 rounded-full bg-background/90 px-2 py-1 text-[10px]">
          应用入口
        </span>
        {editor?.bundleError && (
          <p className="pointer-events-none absolute inset-x-2 bottom-2 rounded-md bg-background/95 p-2 text-xs">
            {editor.bundleError}
          </p>
        )}
      </div>
    </WorkflowNodeFrame>
  );
}
