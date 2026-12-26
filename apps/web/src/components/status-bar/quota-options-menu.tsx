// Adapted from stablyai/orca (src/renderer/src/components/status-bar/usage/UsageOptionsMenu.tsx @ 77cb0af3), MIT License, Copyright (c) 2026 Lovecast Inc.
import {
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";
import { SlidersHorizontal } from "lucide-react";
import { useId } from "react";
import type { QuotaDisplay, QuotaView } from "./quota-display";

function Segments<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly (readonly [T, string])[];
  onChange: (value: T) => void;
}) {
  const labelId = useId();
  return (
    <div className="space-y-1.5">
      <div
        id={labelId}
        className="px-0.5 text-[11px] font-medium text-muted-foreground"
      >
        {label}
      </div>
      <DropdownMenuRadioGroup
        aria-labelledby={labelId}
        value={value}
        onValueChange={(next) => {
          const match = options.find(([id]) => id === next);
          if (match) onChange(match[0]);
        }}
        className="grid grid-cols-2 rounded-lg bg-muted/70 p-0.5"
      >
        {options.map(([id, title]) => (
          <DropdownMenuRadioItem
            key={id}
            value={id}
            closeOnClick={false}
            className="justify-center rounded-md border border-transparent px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-foreground/8 focus:bg-foreground/12 data-[highlighted]:bg-foreground/12 focus-visible:ring-1 focus-visible:ring-foreground/45 focus:text-foreground data-[highlighted]:text-foreground data-[checked]:border-border data-[checked]:bg-foreground/12 data-[checked]:text-foreground [&>[data-slot=dropdown-menu-radio-item-indicator]]:hidden"
          >
            {title}
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
    </div>
  );
}

export function QuotaOptionsMenu({
  view,
  display,
  onViewChange,
  onDisplayChange,
}: {
  view: QuotaView;
  display: QuotaDisplay;
  onViewChange: (view: QuotaView) => void;
  onDisplayChange: (display: QuotaDisplay) => void;
}) {
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger
        aria-label="用量显示选项"
        openOnHover={false}
        className="grid size-6 place-items-center p-0 text-muted-foreground [&>svg:last-child]:hidden"
      >
        <SlidersHorizontal className="size-3.5" />
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent
        align="start"
        side="right"
        sideOffset={8}
        data-quota-options=""
        className="w-60 max-w-[calc(100vw-1rem)] space-y-2.5 rounded-xl border border-border/70 px-3.5 py-3"
      >
        <Segments
          label="视图"
          value={view}
          onChange={onViewChange}
          options={[
            ["detailed", "详细"],
            ["compact", "精简"],
          ]}
        />
        <Segments
          label="显示"
          value={display}
          onChange={onDisplayChange}
          options={[
            ["remaining", "剩余"],
            ["used", "已用"],
          ]}
        />
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}
