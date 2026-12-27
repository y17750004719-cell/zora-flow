"use client";

import { cn } from "@/lib/utils";
import { Popover } from "@base-ui/react/popover";
import { ChevronDown } from "lucide-react";
import { type ReactNode, useId, useRef, useState } from "react";
import { ModelSelectPanel } from "./parts";
import type { ModelSelectGroup, ModelSelectOption } from "./types";

type ModelSelectProps = Pick<
  Popover.Positioner.Props,
  "collisionBoundary" | "side" | "align" | "sideOffset" | "positionMethod"
> & {
  ariaLabel: string;
  title?: string;
  groups: readonly ModelSelectGroup[];
  leadingOption?: ModelSelectOption;
  value?: string | null | undefined;
  defaultValue?: string;
  onValueChange?: (id: string) => void;
  open?: boolean | undefined;
  onOpenChange?: (open: boolean) => void;
  disabled?: boolean | undefined;
  trigger?: ReactNode;
  triggerClassName?: string;
  positionerClassName?: string;
  portalContainer?: Popover.Portal.Props["container"];
  placeholder?: string;
  selectedLabelOverride?: string | undefined;
  emptyLabel?: string;
  warning?: ReactNode;
  footer?: ReactNode;
};

export function ModelSelect({
  ariaLabel,
  title = ariaLabel,
  groups,
  leadingOption,
  value,
  defaultValue,
  onValueChange,
  open,
  onOpenChange,
  disabled,
  trigger,
  triggerClassName,
  positionerClassName,
  portalContainer,
  placeholder = "选择模型",
  selectedLabelOverride,
  emptyLabel = "没有匹配的模型",
  warning,
  footer,
  collisionBoundary,
  positionMethod,
  side = "bottom",
  align = "start",
  sideOffset = 8,
}: ModelSelectProps) {
  const [picked, setPicked] = useState(defaultValue);
  const selected = value === undefined ? picked : value;
  const selectedOption = groups
    .flatMap((group) => group.models)
    .find(({ id }) => id === selected);
  const selectedLabel =
    selectedLabelOverride ??
    selectedOption?.name ??
    (leadingOption && leadingOption.id === selected
      ? leadingOption.name
      : placeholder);
  const labelId = useId();
  const actions = useRef<Popover.Root.Actions>(null);
  const search = useRef<HTMLInputElement>(null);

  return (
    <Popover.Root open={open} onOpenChange={onOpenChange} actionsRef={actions}>
      <Popover.Trigger
        type="button"
        aria-label={ariaLabel}
        aria-describedby={trigger == null ? labelId : undefined}
        disabled={disabled}
        className={cn(
          "flex min-w-0 items-center gap-1.5 rounded-md text-xs text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-not-allowed",
          triggerClassName,
        )}
      >
        {trigger ?? (
          <>
            {selectedOption?.icon}
            <span id={labelId} className="min-w-0 flex-1 truncate text-left">
              {selectedLabel}
            </span>
            <ChevronDown
              aria-hidden="true"
              className="size-3 shrink-0 text-muted-foreground"
            />
          </>
        )}
      </Popover.Trigger>
      <Popover.Portal container={portalContainer}>
        <Popover.Positioner
          side={side}
          align={align}
          sideOffset={sideOffset}
          collisionBoundary={collisionBoundary}
          positionMethod={positionMethod}
          className={cn("z-[120]", positionerClassName)}
        >
          <Popover.Popup
            data-slot="model-select-popup"
            initialFocus={search}
            className="@container/model-select nodrag nopan nowheel nokey pointer-events-auto flex max-h-[min(28rem,var(--available-height))] w-[min(24rem,calc(100vw-24px))] max-w-[var(--available-width)] flex-col overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-card outline-none"
            onKeyDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
          >
            <Popover.Title className="sr-only">{title}</Popover.Title>
            <ModelSelectPanel
              {...{
                groups,
                leadingOption,
                selected,
                emptyLabel,
                warning,
                footer,
                search,
              }}
              onSelect={(id) => {
                if (value === undefined) setPicked(id);
                onValueChange?.(id);
                actions.current?.close();
              }}
            />
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
