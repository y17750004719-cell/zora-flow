"use client";
import { addonNodes } from "@/providers/addon-nodes";
import { useReactFlow } from "@xyflow/react";
import type { NodeProps } from "@xyflow/react";
import type { CanvasNodeUi, NodeDescriptor } from "@zora/addon-sdk";
import { Puzzle } from "lucide-react";
import {
  type ComponentType,
  type ReactElement,
  type ReactNode,
  createContext,
  useContext,
} from "react";
import {
  AddonGenerationComposer,
  AddonGenerationFrame,
} from "../nodes/addon-generation-frame";
import { WorkflowNodeFrame, WorkflowPort } from "../nodes/workflow-node-frame";
import { WorkflowNodeLabel } from "../nodes/workflow-node-label";
import type { WorkflowNode } from "../types";
import { useWorkflowCanvas } from "../workflow-context";
export const PortContext = createContext<{
  inputs: ReadonlySet<string>;
  connectable: boolean;
}>({ inputs: new Set(), connectable: false });

export const GenerationContext = createContext<{
  node: NodeProps;
  descriptor?: NodeDescriptor | undefined;
  label: string;
  iconSrc?: string | undefined;
} | null>(null);

export const ComposerPositionContext = createContext<{
  x: number;
  y: number;
} | null>(null);

export const canvasUi: CanvasNodeUi<ReactNode, ReactElement> = {
  Generation(content) {
    const context = useContext(GenerationContext);
    const position = useContext(ComposerPositionContext);
    if (!context) return <></>;
    if (position) {
      return (
        <AddonGenerationComposer
          node={context.node as NodeProps<WorkflowNode>}
          content={content}
          position={position}
        />
      );
    }
    return (
      <AddonGenerationFrame
        node={context.node as NodeProps<WorkflowNode>}
        descriptor={context.descriptor}
        content={content}
        label={context.label}
        {...(context.iconSrc ? { iconSrc: context.iconSrc } : {})}
      />
    );
  },
  InputRow({ portId, label, children }) {
    const { inputs, connectable } = useContext(PortContext);
    return (
      <div className="workflow-input-row">
        {inputs.has(portId) && (
          <WorkflowPort
            type="target"
            id={portId}
            title={label}
            connectable={connectable}
          />
        )}
        {children}
      </div>
    );
  },
  ImageOutputPort({ connectable, label }) {
    const ports = useContext(PortContext);
    return (
      <WorkflowPort
        type="source"
        id="image"
        title={label}
        connectable={connectable && ports.connectable}
      />
    );
  },
};

export function AddonNodeFrame({
  node,
  descriptor,
  menuLabel,
  menuIconSrc,
  children,
}: {
  node: NodeProps;
  descriptor: NodeDescriptor | undefined;
  menuLabel: string;
  menuIconSrc?: string;
  children: ReactNode;
}) {
  const ports =
    descriptor?.getPorts?.({ type: descriptor.type, data: node.data }) ??
    descriptor?.ports;
  return (
    <WorkflowNodeFrame
      observeHandleMutations
      className="bg-card text-card-foreground shadow-card"
      header={
        <WorkflowNodeLabel
          icon={
            menuIconSrc ? (
              <img
                src={menuIconSrc}
                alt=""
                width={14}
                height={14}
                aria-hidden="true"
              />
            ) : (
              <Puzzle size={14} aria-hidden="true" />
            )
          }
          label={menuLabel}
        />
      }
    >
      <PortContext.Provider
        value={{
          inputs: new Set(ports?.map((port) => port.input)),
          connectable: node.isConnectable,
        }}
      >
        {children}
      </PortContext.Provider>
    </WorkflowNodeFrame>
  );
}

export const addonNodeTypes = Object.fromEntries(
  addonNodes.map((node) => [
    node.type,
    function AddonNode(props: NodeProps) {
      const { addonHost, addonCanvasContexts } = useWorkflowCanvas();
      const Component = node.component as ComponentType<
        Record<string, unknown>
      >;
      const content = (
        <Component
          {...props}
          host={addonHost}
          canvasState={addonCanvasContexts[node.manifest.id]}
          {...(node.canvasFrame ? { canvasUi } : {})}
        />
      );
      if (node.canvasFrame === "generation") {
        return (
          <GenerationContext.Provider
            value={{
              node: props,
              descriptor: node.descriptor,
              label: node.menuLabel || node.manifest.displayName,
              ...(node.menuIconSrc ? { iconSrc: node.menuIconSrc } : {}),
            }}
          >
            {content}
          </GenerationContext.Provider>
        );
      }
      return node.canvasFrame ? (
        <AddonNodeFrame
          node={props}
          descriptor={node.descriptor}
          menuLabel={node.menuLabel || node.manifest.displayName}
          {...(node.menuIconSrc ? { menuIconSrc: node.menuIconSrc } : {})}
        >
          {content}
        </AddonNodeFrame>
      ) : (
        content
      );
    },
  ]),
);

export function UnknownWorkflowNode({ id, type }: NodeProps<WorkflowNode>) {
  const { deleteElements } = useReactFlow<WorkflowNode>();
  return (
    <article className="w-64 space-y-2 rounded border border-dashed border-border bg-card p-3 text-sm">
      <strong>此节点来自未安装的插件</strong>
      <p className="break-all text-xs text-muted-foreground">{type}</p>
      <button
        type="button"
        className="nodrag rounded border border-border px-2 py-1 text-xs"
        onClick={() => void deleteElements({ nodes: [{ id }] })}
      >
        删除节点
      </button>
    </article>
  );
}
