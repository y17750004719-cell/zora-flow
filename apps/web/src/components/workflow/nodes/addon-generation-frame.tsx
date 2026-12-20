import {
  ComposerBoundaryContext,
  useComposerBoundary,
} from "@/components/canvas/composer-boundary";
import {
  GenerateButton,
  GeneratorComposer,
} from "@/components/canvas/generator-composer";
import {
  ImageGeneratorDropdownLabel,
  imageGeneratorDropdownClass,
} from "@/components/canvas/image-generator-controls";
import { ImageInputThumbnail } from "@/components/canvas/video-generator-frames";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Popover } from "@base-ui/react/popover";
import type { NodeProps } from "@xyflow/react";
import type { CanvasGenerationProps, NodeDescriptor } from "@zora/addon-sdk";
import { Check } from "lucide-react";
import { Puzzle } from "lucide-react";
import type { ReactNode } from "react";
import { groupedImageHandle } from "../hooks/use-workflow-graph";
import type { WorkflowNode } from "../types";
import { getWorkflowNodeBlockingState } from "../utils/node-blocking";
import { useWorkflowCanvas } from "../workflow-context";
import { GenerationFrame } from "./generation-node";
import { ReferenceImageMenu } from "./reference-image-menu";
import { WorkflowPort } from "./workflow-node-frame";
import { WorkflowNodeLabel } from "./workflow-node-label";

export function AddonGenerationFrame({
  node,
  descriptor,
  content,
  label,
  iconSrc,
}: {
  node: NodeProps<WorkflowNode>;
  descriptor?: NodeDescriptor | undefined;
  content: CanvasGenerationProps<ReactNode>;
  label: string;
  iconSrc?: string | undefined;
}) {
  const { data, type, isConnectable } = node;
  const ports = descriptor?.getPorts?.({ type, data }) ?? descriptor?.ports;
  const imagePorts = ports?.filter((port) => port.kind === "image") ?? [];
  const otherPorts = ports?.filter((port) => port.kind !== "image") ?? [];
  const middle = Math.ceil(otherPorts.length / 2);
  return (
    <GenerationFrame
      node={node}
      observeHandleMutations
      header={
        <WorkflowNodeLabel
          icon={
            iconSrc ? (
              <img
                src={iconSrc}
                alt=""
                width={14}
                height={14}
                aria-hidden="true"
              />
            ) : (
              <Puzzle size={14} aria-hidden="true" />
            )
          }
          label={label}
        />
      }
      ports={
        <>
          {imagePorts.length > 0 && (
            <WorkflowPort
              type="target"
              id={groupedImageHandle}
              connectedHandleIds={imagePorts.map((port) => port.input)}
              title="输入图片"
              connectable={isConnectable}
            />
          )}
          {/* Existing edges still anchor to their saved field IDs. */}
          {imagePorts.map((port) => (
            <WorkflowPort
              key={port.input}
              type="target"
              id={port.input}
              connectable={false}
              hidden
            />
          ))}
          {otherPorts.length > 0 && (
            <div className="pointer-events-none absolute inset-y-0 left-0">
              {otherPorts.map((port, index) => {
                const offset = imagePorts.length
                  ? index < middle
                    ? (index + 1) / (middle + 1) / 2
                    : 0.5 +
                      (index - middle + 1) /
                        (otherPorts.length - middle + 1) /
                        2
                  : (index + 1) / (otherPorts.length + 1);
                return (
                  <div
                    key={port.input}
                    className="absolute left-0"
                    style={{ top: `${offset * 100}%` }}
                  >
                    <WorkflowPort
                      type="target"
                      id={port.input}
                      title={port.input}
                      connectable={isConnectable}
                    />
                  </div>
                );
              })}
            </div>
          )}
          {content.imageOutput !== undefined && (
            <WorkflowPort
              type="source"
              id="image"
              title="输出图片"
              connectable={isConnectable && content.imageOutput}
            />
          )}
        </>
      }
    />
  );
}

export function AddonGenerationComposer({
  node: { id, data },
  content,
  position,
}: {
  node: Pick<WorkflowNode, "id" | "data">;
  content: CanvasGenerationProps<ReactNode>;
  position: { x: number; y: number };
}) {
  const { imageConnection } = useWorkflowCanvas();
  const pending = imageConnection?.nodeId === id ? imageConnection : null;
  const { loading, uploading, blocked } = getWorkflowNodeBlockingState(
    data,
    pending !== null,
  );
  const canRun = content.canRun && !blocked;
  const { selection } = content;
  return (
    <GeneratorComposer
      position={position}
      textInputs={content.textInputs ?? []}
      loading={loading}
      uploading={uploading}
      blocked={blocked}
      references={
        content.imageInputs.length > 0 &&
        content.imageInputs.map(
          ({ portId, label, imageUrl, disabled, content: input }) =>
            pending ? (
              <ImageInputThumbnail
                key={portId}
                kind="image"
                label={label}
                imageUrl={imageUrl}
                disabled={!pending.ports.includes(portId)}
                className="enabled:ring-1 enabled:ring-inset enabled:ring-primary disabled:opacity-50"
                onClick={() => pending.finish(portId)}
              />
            ) : input === undefined ? (
              <ReferenceImageMenu
                key={portId}
                nodeId={id}
                portId={portId}
                label={label}
                imageUrl={imageUrl}
                disabled={blocked || disabled === true}
              />
            ) : (
              <ComposerPopover
                key={portId}
                title={label}
                trigger={
                  <ImageInputThumbnail
                    kind="image"
                    label={label}
                    imageUrl={imageUrl}
                    disabled={loading}
                  />
                }
              >
                {input}
              </ComposerPopover>
            ),
        )
      }
      notice={
        <>
          {pending && (
            <div className="flex items-center justify-between px-4 py-2 text-xs">
              <output>选择连线要接入的图片位</output>
              <button
                type="button"
                onClick={() => pending.finish()}
                className="rounded px-2 py-1 hover:bg-muted"
              >
                取消连线
              </button>
            </div>
          )}
          {content.notice && (
            <div className="px-4 py-1 text-xs">{content.notice}</div>
          )}
        </>
      }
    >
      <>
        <ComposerPopover
          title="选项"
          trigger={
            <button
              type="button"
              aria-label="选项"
              className={`${imageGeneratorDropdownClass} gap-1`}
            >
              <ImageGeneratorDropdownLabel>选项</ImageGeneratorDropdownLabel>
            </button>
          }
        >
          {content.options}
        </ComposerPopover>
        <div className="flex min-w-0 items-center gap-1">
          {selection && (
            <DropdownMenu>
              <DropdownMenuTrigger
                aria-label={selection.label}
                className={`${imageGeneratorDropdownClass} gap-1.5`}
                disabled={blocked || selection.disabled}
              >
                <ImageGeneratorDropdownLabel>
                  {selection.items.find(
                    (item) => item.value === selection.value,
                  )?.label ?? selection.label}
                </ImageGeneratorDropdownLabel>
              </DropdownMenuTrigger>
              <ComposerBoundaryContext.Consumer>
                {(boundary) => (
                  <DropdownMenuContent
                    collisionBoundary={
                      boundary?.boundaryRef.current ?? undefined
                    }
                    side="top"
                    align="end"
                    sideOffset={8}
                    positionerClassName="z-[110]"
                    className="w-[260px] max-w-[min(calc(100vw-24px),var(--available-width))]"
                  >
                    {selection.items.length === 0 && (
                      <DropdownMenuItem disabled className="text-xs">
                        暂无可选项
                      </DropdownMenuItem>
                    )}
                    {selection.items.map((item) => (
                      <DropdownMenuItem
                        key={item.value}
                        onClick={() => selection.change(item.value)}
                        className="text-xs"
                      >
                        <span className="min-w-0 flex-1 truncate">
                          {item.label}
                        </span>
                        {item.value === selection.value && (
                          <Check
                            aria-hidden="true"
                            className="h-3 w-3 shrink-0"
                          />
                        )}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                )}
              </ComposerBoundaryContext.Consumer>
            </DropdownMenu>
          )}
          {content.cancel && (
            <button
              type="button"
              className="rounded px-2 py-1 text-xs hover:bg-muted"
              onClick={content.cancel}
            >
              请求取消
            </button>
          )}
          <GenerateButton
            label="启动"
            run={content.run}
            disabled={!canRun}
            loading={loading}
          />
        </div>
      </>
    </GeneratorComposer>
  );
}

function ComposerPopover({
  title,
  trigger,
  children,
}: { title: string; trigger: React.ReactElement; children: ReactNode }) {
  const collisionBoundary = useComposerBoundary();
  return (
    <Popover.Root>
      <Popover.Trigger render={trigger} />
      <Popover.Portal>
        <Popover.Positioner
          collisionBoundary={collisionBoundary}
          side="top"
          align="start"
          sideOffset={6}
          className="z-[110]"
        >
          <Popover.Popup
            className="nodrag nowheel max-h-[min(600px,var(--available-height))] w-72 max-w-[min(calc(100vw-24px),var(--available-width))] space-y-3 overflow-y-auto rounded-xl border border-border bg-popover p-4 text-sm text-popover-foreground shadow-card"
            onKeyDown={(event) => event.stopPropagation()}
          >
            <Popover.Title className="font-semibold">{title}</Popover.Title>
            {children}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
