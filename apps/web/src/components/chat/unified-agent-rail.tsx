// Adapted from stablyai/orca (AgentPickerAgentRail.tsx and AgentPickerRailTab.tsx @ 778b35d9), MIT License, Copyright (c) 2026 Lovecast Inc.
"use client";

import { Tooltip } from "@base-ui/react/tooltip";
import type { AgentEngineId } from "@zora/shared";
import { Plus } from "lucide-react";
import Link from "next/link";
import { ZoraLogo } from "../icons/zora-logo";
import { AgentIcon } from "../settings/agent-center/agent-icon";
import {
  ProviderIcon,
  providerIconPath,
} from "../settings/provider-accounts/provider-icon";

export const SWITCHER_GEOMETRY = {
  search: 38,
  list: 216,
  footer: 38,
  row: 36,
} as const;
export const builtinAgent = { id: "builtin", name: "Zora 内置" } as const;
export type PickerAgent = { id: AgentEngineId; name: string };

export function PickerAgentIcon({
  agent,
  token,
  compact = false,
}: {
  agent: PickerAgent;
  token?: string | undefined;
  compact?: boolean;
}) {
  const size = compact ? "size-3.5" : "size-[18px]";
  if (agent.id === "builtin")
    return (
      <ZoraLogo
        aria-hidden="true"
        data-agent-icon="builtin"
        className={`${size} shrink-0 text-foreground`}
      />
    );
  if (providerIconPath(agent.id))
    return <ProviderIcon id={agent.id} className={size} />;
  return (
    <span
      className={`${size} shrink-0 [&>span]:size-full [&>span]:rounded-none [&>span]:bg-transparent [&_img]:size-full [&_img]:grayscale`}
    >
      <AgentIcon id={agent.id} name={agent.name} token={token ?? ""} />
    </span>
  );
}

export function UnifiedAgentRail({
  agents,
  selected,
  matches,
  token,
  onSelect,
  onLeave,
}: {
  agents: PickerAgent[];
  selected: AgentEngineId;
  matches?: ReadonlySet<AgentEngineId> | undefined;
  token?: string | undefined;
  onSelect: (agent: AgentEngineId) => void;
  onLeave: () => void;
}) {
  return (
    <Tooltip.Provider>
      <div className="flex w-11 shrink-0 flex-col border-border border-r py-1.5">
        <div
          role="tablist"
          aria-label="智能体"
          aria-orientation="vertical"
          className="flex min-h-0 flex-1 flex-col overflow-y-auto [scrollbar-width:none]"
          onKeyDown={(event) => {
            const tabs = [
              ...event.currentTarget.querySelectorAll<HTMLElement>(
                '[role="tab"]',
              ),
            ];
            const at = tabs.indexOf(event.target as HTMLElement);
            const next = {
              ArrowDown: at + 1,
              ArrowUp: at + tabs.length - 1,
              Home: 0,
              End: tabs.length - 1,
            }[event.key];
            if (event.key === "ArrowRight") {
              event.preventDefault();
              onLeave();
            } else if (next !== undefined) {
              event.preventDefault();
              tabs[next % tabs.length]?.focus();
            }
          }}
        >
          {agents.map((agent) => {
            const active = agent.id === selected;
            const matched = matches?.has(agent.id);
            return (
              <Tooltip.Root key={agent.id}>
                <Tooltip.Trigger
                  role="tab"
                  aria-label={agent.name}
                  aria-selected={active}
                  tabIndex={active ? 0 : -1}
                  data-match={matched || undefined}
                  data-dim={(matches && !matched) || undefined}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => onSelect(agent.id)}
                  className="relative mx-auto grid size-[30px] shrink-0 cursor-pointer place-items-center rounded-[8px] outline-none hover:bg-foreground/8 focus-visible:ring-2 focus-visible:ring-foreground/45 focus-visible:ring-inset aria-selected:bg-foreground/14 data-[dim]:opacity-25"
                >
                  {matched && (
                    <span className="absolute top-0.5 right-0.5 size-1 rounded-full bg-foreground/55" />
                  )}
                  <PickerAgentIcon agent={agent} token={token} />
                </Tooltip.Trigger>
                <Tooltip.Portal>
                  <Tooltip.Positioner
                    side="left"
                    sideOffset={6}
                    className="z-[10000]"
                  >
                    <Tooltip.Popup className="rounded-md border border-border bg-popover px-2 py-1 text-xs text-popover-foreground shadow-sm">
                      {agent.name}
                    </Tooltip.Popup>
                  </Tooltip.Positioner>
                </Tooltip.Portal>
              </Tooltip.Root>
            );
          })}
        </div>
        <Tooltip.Root>
          <Tooltip.Trigger
            render={
              <Link
                href="/settings?tab=agents"
                data-guard-navigation
                prefetch={false}
              />
            }
            aria-label="管理智能体"
            className="mx-auto grid size-[30px] shrink-0 place-items-center rounded-[8px] text-muted-foreground outline-none hover:bg-foreground/8 hover:text-foreground focus-visible:ring-2 focus-visible:ring-foreground/45 focus-visible:ring-inset"
          >
            <Plus className="size-4" aria-hidden="true" />
          </Tooltip.Trigger>
          <Tooltip.Portal>
            <Tooltip.Positioner
              side="left"
              sideOffset={6}
              className="z-[10000]"
            >
              <Tooltip.Popup className="rounded-md border border-border bg-popover px-2 py-1 text-xs text-popover-foreground shadow-sm">
                管理智能体
              </Tooltip.Popup>
            </Tooltip.Positioner>
          </Tooltip.Portal>
        </Tooltip.Root>
      </div>
    </Tooltip.Provider>
  );
}
