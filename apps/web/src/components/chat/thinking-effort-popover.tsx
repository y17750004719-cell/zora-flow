"use client";

import { Dialog } from "@base-ui/react/dialog";
import { Popover } from "@base-ui/react/popover";
import type { ChatModelThinkingCapability, ThinkingEffort } from "@zora/shared";
import { Gauge, X } from "lucide-react";
import { useBreakpoint } from "../../hooks/use-breakpoint";
import {
  effectiveThinkingEffort,
  selectableThinkingEfforts,
} from "../../hooks/use-thinking-effort";
import { cn } from "../../lib/utils";
import { StrengthSlider } from "../ui/motif/strength-slider";

const levels = {
  default: { label: "默认", description: "跟随模型原生策略。" },
  off: { label: "关闭", description: "使用模型允许的最低思考强度。" },
  on: { label: "开启", description: "让模型在回答前进行推理。" },
  low: { label: "低", description: "用较少的推理预算尽快回应。" },
  medium: { label: "中", description: "平衡推理深度与响应速度。" },
  high: { label: "高", description: "更深入推理，适合复杂步骤规划。" },
  xhigh: { label: "极高", description: "使用最大推理预算，响应较慢。" },
} satisfies Record<ThinkingEffort, { label: string; description: string }>;

export function ThinkingEffortPopover({
  capability,
  value,
  onChange,
}: {
  capability?: ChatModelThinkingCapability | undefined;
  value: ThinkingEffort;
  onChange: (value: ThinkingEffort) => void;
}) {
  const mobile = useBreakpoint() === "mobile";
  const visible = selectableThinkingEfforts(capability);
  if (visible.length === 0) return null;
  const effort = effectiveThinkingEffort(value, { thinking: capability });
  const trigger = {
    "aria-label": `思考强度：${levels[effort].label}`,
    title: `思考强度：${levels[effort].label}`,
    className:
      "flex h-8 shrink-0 items-center gap-1 rounded-full px-1.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline focus-visible:outline-ring @max-xs/chat-input:px-1",
  };
  const icon = (
    <>
      <Gauge className="size-3.5" aria-hidden="true" />
      <span className="@max-xs/chat-input:hidden">{levels[effort].label}</span>
    </>
  );
  const options = visible.map((choice) => ({
    value: choice,
    ...levels[choice],
  }));
  const slider = (
    <>
      <StrengthSlider
        aria-label="思考强度"
        options={options}
        value={effort}
        onChange={onChange}
      />
      <p className="mt-2 min-h-4 text-muted-foreground">
        {levels[effort].description}
      </p>
    </>
  );
  const frame =
    "border border-border bg-popover text-xs text-popover-foreground shadow-card outline-none";
  const header = "mb-3 flex items-center justify-between gap-2 font-medium";
  const close =
    "grid size-6 place-items-center rounded-md text-muted-foreground hover:bg-muted";
  if (mobile)
    return (
      <Dialog.Root>
        <Dialog.Trigger {...trigger}>{icon}</Dialog.Trigger>
        <Dialog.Portal>
          <Dialog.Backdrop className="fixed inset-0 z-[110] bg-black/30" />
          <Dialog.Popup
            className={cn(
              frame,
              "fixed inset-x-0 bottom-0 z-[111] rounded-t-xl p-4 pb-[max(16px,env(safe-area-inset-bottom))]",
            )}
          >
            <div className={header}>
              <Dialog.Title>思考强度</Dialog.Title>
              <Dialog.Close aria-label="关闭思考强度" className={close}>
                <X className="size-3.5" />
              </Dialog.Close>
            </div>
            {slider}
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    );
  return (
    <Popover.Root>
      <Popover.Trigger {...trigger}>{icon}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner
          side="top"
          align="end"
          sideOffset={8}
          className="z-[110]"
        >
          <Popover.Popup
            className={cn(
              frame,
              "w-[min(272px,calc(100vw-24px))] rounded-xl p-3",
            )}
          >
            <div className={header}>
              <Popover.Title>思考强度</Popover.Title>
              <Popover.Close aria-label="关闭思考强度" className={close}>
                <X className="size-3.5" />
              </Popover.Close>
            </div>
            {slider}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
