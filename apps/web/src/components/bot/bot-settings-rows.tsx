// Adapted from stablyai/orca (src/renderer/src/components/bots/settings-view/BotSettingsRows.tsx @ 01a1c30f7c14377447543bff090d305c3462111c), MIT License, Copyright (c) 2026 Lovecast Inc.
import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";

export function BotSettingsGroup({
  title,
  children,
}: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-1.5">
      <h3 className="px-3 text-xs font-medium text-muted-foreground">
        {title}
      </h3>
      <div className="overflow-hidden rounded-[10px] bg-foreground/[0.035] [&>[data-row]+[data-row]]:relative [&>[data-row]+[data-row]]:before:absolute [&>[data-row]+[data-row]]:before:left-[38px] [&>[data-row]+[data-row]]:before:right-0 [&>[data-row]+[data-row]]:before:top-0 [&>[data-row]+[data-row]]:before:border-t [&>[data-row]+[data-row]]:before:border-border [&>[data-row]+[data-row]]:before:content-['']">
        {children}
      </div>
    </section>
  );
}
export function BotSettingsRow({
  icon,
  title,
  detail,
  onClick,
  page,
}: {
  icon: ReactNode;
  title: string;
  detail: string;
  onClick: () => void;
  page: string;
}) {
  return (
    <button
      data-row
      data-settings-page={page}
      type="button"
      onClick={onClick}
      className="flex min-h-14 w-full items-center gap-2.5 py-2 pl-3 pr-2.5 text-left text-sm outline-none hover:bg-foreground/[0.06] focus-visible:bg-foreground/[0.06]"
    >
      <span className="flex w-4 shrink-0 justify-center text-muted-foreground [&_svg]:size-4">
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block font-medium">{title}</span>
        <span className="block truncate text-xs text-muted-foreground">
          {detail}
        </span>
      </span>
      <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
    </button>
  );
}
