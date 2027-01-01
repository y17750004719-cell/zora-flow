"use client";

import { Dialog } from "@base-ui/react/dialog";
import { Popover } from "@base-ui/react/popover";
import type { ContextStatus, SessionStats } from "@zora/shared";
import { X } from "lucide-react";
import { useBreakpoint } from "../../hooks/use-breakpoint";
import { ContextDetailPanel } from "./context-detail-panel";

export function ContextRing({
  status,
  stats,
}: { status?: ContextStatus | undefined; stats?: SessionStats | undefined }) {
  const mobile = useBreakpoint() === "mobile";
  const ratio = status?.capacity
    ? (status.tokens / status.capacity) * 100
    : undefined;
  const percent = ratio === undefined ? undefined : Math.round(ratio);
  const label = status
    ? `上下文用量：约 ${status.tokens.toLocaleString("en-US")} tokens${percent === undefined ? "；模型容量未知" : `，${percent}% 已用${status.userLimit === undefined ? "" : "（本地窗口）"}`}`
    : "上下文用量：暂无统计";
  const color =
    ratio === undefined ? "text-muted-foreground" : "text-foreground";
  const triggerProps = {
    type: "button" as const,
    className: `flex h-8 w-8 shrink-0 items-center justify-center rounded-full transition-colors hover:bg-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring ${color}`,
    title: label,
    "aria-label": label,
  };
  const icon = (
    <svg
      width="20"
      height="20"
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
    >
      <circle
        cx="10"
        cy="10"
        r="7"
        className="text-muted-foreground"
        stroke="currentColor"
        strokeWidth="2"
        opacity="0.35"
      />
      {ratio !== undefined ? (
        <circle
          cx="10"
          cy="10"
          r="7"
          stroke="currentColor"
          strokeWidth="2"
          pathLength="100"
          strokeDasharray={`${Math.min(100, Math.max(0, ratio))} 100`}
          transform="rotate(-90 10 10)"
        />
      ) : (
        <circle cx="10" cy="10" r="1" fill="currentColor" />
      )}
    </svg>
  );
  const closeClass =
    "rounded p-1 text-muted-foreground hover:bg-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring";
  const description = status
    ? "预计下次请求的上下文用量，不含当前草稿。"
    : "查看上下文占用、构成与会话统计。";
  if (mobile)
    return (
      <Dialog.Root key={status?.route ?? "unmeasured"}>
        <Dialog.Trigger {...triggerProps}>{icon}</Dialog.Trigger>
        <Dialog.Portal>
          <Dialog.Backdrop className="fixed inset-0 z-[110] bg-black/30" />
          <Dialog.Popup
            data-native-chat-portal="true"
            className="fixed inset-x-0 bottom-0 z-[111] flex max-h-[85dvh] flex-col overflow-hidden rounded-t-xl border border-border bg-popover p-4 pb-[max(16px,env(safe-area-inset-bottom))] text-xs text-popover-foreground shadow-card outline-none transition-transform duration-200 data-starting-style:translate-y-full data-ending-style:translate-y-full motion-reduce:transition-none"
          >
            <div className="mb-3 flex shrink-0 items-center justify-between gap-2">
              <Dialog.Title className="font-medium">上下文用量</Dialog.Title>
              <Dialog.Close aria-label="关闭上下文用量" className={closeClass}>
                <X aria-hidden="true" className="h-3.5 w-3.5" />
              </Dialog.Close>
            </div>
            <Dialog.Description className="sr-only">
              {description}
            </Dialog.Description>
            <div className="min-h-0 overflow-y-auto overscroll-contain">
              <ContextDetailPanel status={status} stats={stats} />
            </div>
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    );
  return (
    <Popover.Root key={status?.route ?? "unmeasured"}>
      <Popover.Trigger {...triggerProps}>{icon}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner
          side="top"
          align="end"
          sideOffset={8}
          className="z-[110]"
        >
          <Popover.Popup
            data-native-chat-portal="true"
            className="flex max-h-[min(80vh,var(--available-height))] w-[min(400px,calc(100vw-24px))] flex-col overflow-hidden rounded-xl border border-border bg-popover p-3 text-xs text-popover-foreground shadow-card outline-none"
          >
            <div className="mb-3 flex shrink-0 items-center justify-between gap-2">
              <Popover.Title className="font-medium">上下文用量</Popover.Title>
              <Popover.Close aria-label="关闭上下文用量" className={closeClass}>
                <X aria-hidden="true" className="h-3.5 w-3.5" />
              </Popover.Close>
            </div>
            <Popover.Description className="sr-only">
              {description}
            </Popover.Description>
            <div className="min-h-0 overflow-y-auto overscroll-contain">
              <ContextDetailPanel status={status} stats={stats} />
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
