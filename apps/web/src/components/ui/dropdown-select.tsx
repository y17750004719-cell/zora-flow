"use client";

import { cn } from "@/lib/utils";
import { ChevronDown } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "./dropdown-menu";

export function DropdownSelect<Value extends string>({
  id,
  label,
  className,
  value,
  options,
  onValueChange,
  neutral = false,
}: {
  id?: string;
  label: string;
  className?: string;
  value: Value;
  options: readonly { value: Value; label: string }[];
  onValueChange: (value: Value) => void;
  neutral?: boolean;
}) {
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger
        id={id}
        type="button"
        aria-label={label}
        className={cn(
          "flex h-9 items-center justify-between gap-2 rounded-lg border border-input bg-background px-3 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring dark:bg-muted/70",
          className,
        )}
      >
        {options.find((option) => option.value === value)?.label ?? value}
        <ChevronDown
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground"
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent positionerClassName="z-[10000]">
        <DropdownMenuRadioGroup
          value={value}
          onValueChange={(next) => {
            const option = options.find((item) => item.value === next);
            if (option) onValueChange(option.value);
          }}
        >
          {options.map((option) => (
            <DropdownMenuRadioItem
              key={option.value}
              value={option.value}
              closeOnClick
              className={
                neutral
                  ? "focus:bg-foreground/10 focus:text-foreground focus:**:text-foreground"
                  : undefined
              }
            >
              {option.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
