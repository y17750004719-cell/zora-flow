// Adapted from stablyai/orca (AgentPickerModelRow.tsx, AgentLaunchSetupSearchInput.tsx and NativeChatSessionOptionPickerTrigger.tsx @ 778b35d9), MIT License, Copyright (c) 2026 Lovecast Inc.
"use client";

import { useAgentModel } from "@/hooks/use-agent-model";
import type { useAgentRunners } from "@/hooks/use-agent-runners";
import {
  effectiveThinkingEffort,
  useThinkingEffort,
} from "@/hooks/use-thinking-effort";
import { Popover } from "@base-ui/react/popover";
import type { AgentEngineId, ModelInfo, ThinkingEffort } from "@zora/shared";
import { Check, ChevronDown, RefreshCw, Search, X } from "lucide-react";
import { useRef, useState } from "react";
import { formatTriggerEffortLabel } from "./chat/effort-levels";
import {
  type PickerAgent,
  PickerAgentIcon,
  SWITCHER_GEOMETRY,
  UnifiedAgentRail,
  builtinAgent,
} from "./chat/unified-agent-rail";
import { UnifiedEffortSlider } from "./chat/unified-effort-slider";

const searchLabel = "搜索所有模型和智能体...";
const neutralFocus =
  "outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-foreground/45";
type RunnerPicker = ReturnType<typeof useAgentRunners>;
type Row = {
  agent: PickerAgent;
  id: string;
  name: string;
  detail?: string | undefined;
};

function automaticRow(agent: PickerAgent): Row {
  return {
    agent,
    id: "",
    name: agent.id === "builtin" ? "自动（工作区默认）" : "跟随智能体默认",
  };
}

type PickerProps = {
  compact?: boolean;
  runners?: RunnerPicker | undefined;
  activeModelInfo?: Pick<ModelInfo, "thinking"> | undefined;
  thinkingEffort?: ThinkingEffort | undefined;
  onThinkingEffortChange?: ((effort: ThinkingEffort) => void) | undefined;
};
type ModelDirectory = ReturnType<typeof useAgentModel>;

export function AgentModelSelector({
  directory,
  ...props
}: PickerProps & { directory?: ModelDirectory | undefined } = {}) {
  return directory ? (
    <AgentModelPicker {...props} directory={directory} />
  ) : (
    <StandaloneAgentModelPicker {...props} />
  );
}

function StandaloneAgentModelPicker(props: PickerProps) {
  const directory = useAgentModel();
  return <AgentModelPicker {...props} directory={directory} />;
}

function AgentModelPicker({
  directory,
  compact,
  runners,
  activeModelInfo,
  thinkingEffort,
  onThinkingEffortChange,
}: PickerProps & { directory: ModelDirectory }) {
  const [globalEffort, setGlobalEffort] = useThinkingEffort();
  const [open, setOpen] = useState(false);
  const [browsing, setBrowsing] = useState<AgentEngineId>("builtin");
  const [query, setQuery] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const agents: PickerAgent[] = [
    builtinAgent,
    ...(runners?.codex?.enabled ? [{ id: "codex", name: "Codex" }] : []),
    ...(runners?.enabledAgents ?? []).filter(
      ({ id }) => id !== "codex" && id !== "builtin",
    ),
  ];
  const engine = runners?.selectedEngine ?? "builtin";
  const agent = agents.find(({ id }) => id === engine) ?? builtinAgent;
  const pane = agents.find(({ id }) => id === browsing) ?? builtinAgent;
  const builtinModel =
    runners?.builtinModel === undefined
      ? directory.activeModel
      : directory.validateModel(runners.builtinModel);
  const chosen = engine === "builtin" ? builtinModel : runners?.externalModel;
  const modelId =
    engine === "builtin"
      ? (chosen ?? directory.defaultModel)
      : (chosen ?? runners?.defaultModelFor?.(engine));
  const directoryModel = directory.models.find(({ id }) => id === modelId);
  const externalModels = (id: AgentEngineId) =>
    runners?.allExternalModels?.[id] ??
    (id === "codex"
      ? runners?.codex?.probe?.models
      : id === engine
        ? runners?.discoveredModels
        : undefined) ??
    [];
  const modelName =
    (engine === "builtin"
      ? directoryModel?.name
      : externalModels(engine).find(({ id }) => id === modelId)?.displayName) ??
    modelId ??
    (engine === "builtin" ? "Zora 默认" : "跟随智能体默认");
  const capability = runners
    ? activeModelInfo?.thinking
    : (activeModelInfo ?? directoryModel)?.thinking;
  const effort = effectiveThinkingEffort(thinkingEffort ?? globalEffort, {
    thinking: capability,
  });
  const effortLabel = formatTriggerEffortLabel(effort, capability);
  const rows: Row[] = [
    ...directory.models.map((model) => ({
      agent: builtinAgent,
      id: model.id,
      name: model.name,
      detail: [
        model.providerId ?? model.provider,
        model.connectionId ?? model.protocol,
      ]
        .filter(Boolean)
        .join(" / "),
    })),
    ...agents.slice(1).flatMap((entry) =>
      externalModels(entry.id).map((model) => ({
        agent: entry,
        id: model.id,
        name: model.displayName,
      })),
    ),
  ];
  const keyword = query.trim().toLowerCase();
  const filtered = keyword
    ? rows.filter((row) =>
        [row.id, row.name, row.detail, row.agent.name, row.agent.id].some(
          (field) => field?.toLowerCase().includes(keyword),
        ),
      )
    : rows.filter((row) => row.agent.id === pane.id);
  const matches = keyword
    ? new Set(filtered.map(({ agent }) => agent.id))
    : undefined;
  const visible: Row[] = keyword
    ? [
        ...filtered,
        ...agents
          .filter(
            (entry) =>
              !matches?.has(entry.id) &&
              [entry.name, entry.id, automaticRow(entry).name].some((field) =>
                field.toLowerCase().includes(keyword),
              ),
          )
          .map(automaticRow),
      ]
    : [automaticRow(pane), ...filtered];
  for (const { agent } of visible) matches?.add(agent.id);

  function choose(row: Row) {
    if (runners) runners.selectEngine(row.agent.id, row.id || undefined);
    else directory.setModel(row.id || null);
    setOpen(false);
  }

  async function refresh() {
    setRefreshing(true);
    setRefreshFailed(false);
    try {
      await Promise.all([
        directory.retryCatalog?.(),
        ...(runners
          ? agents
              .filter(({ id }) => id !== "builtin")
              .map(({ id }) => runners.refreshCatalog?.(id))
          : []),
      ]);
    } catch {
      setRefreshFailed(true);
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setBrowsing(engine);
          setQuery("");
          setRefreshFailed(false);
        }
      }}
    >
      <Popover.Trigger
        aria-label={[agent.name, modelName, effortLabel]
          .filter(Boolean)
          .join(" · ")}
        aria-haspopup="dialog"
        className={`flex h-8 min-w-0 max-w-60 shrink items-center gap-1 rounded-full bg-foreground/5 text-foreground hover:bg-foreground/10 data-[popup-open]:bg-foreground/14 ${neutralFocus} ${compact ? "px-2 text-[11px] @max-xs/chat-input:max-w-28 @max-xs/chat-input:px-1.5" : "px-3 text-xs"}`}
      >
        <PickerAgentIcon agent={agent} token={runners?.token} compact />
        <span className="min-w-0 truncate">{modelName}</span>
        {effortLabel && (
          <span className="shrink-0 text-muted-foreground">{effortLabel}</span>
        )}
        <ChevronDown aria-hidden="true" className="size-3 shrink-0" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner
          side="top"
          align="start"
          sideOffset={4}
          className="z-[9999]"
        >
          <Popover.Popup
            aria-label="智能体与模型"
            data-native-chat-portal="true"
            initialFocus={search}
            className="w-[min(368px,calc(100vw-24px))] overflow-hidden rounded-lg border border-border bg-popover text-popover-foreground dark:bg-neutral-950 shadow-card outline-none"
          >
            <div
              className="flex items-center gap-2 border-border border-b px-3"
              style={{ height: SWITCHER_GEOMETRY.search }}
            >
              <Search
                aria-hidden="true"
                className="size-3.5 shrink-0 text-muted-foreground"
              />
              <input
                ref={search}
                type="search"
                aria-label={searchLabel}
                placeholder={searchLabel}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                className="h-full min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:hidden"
              />
              <button
                type="button"
                aria-label="刷新模型"
                disabled={!query && refreshing}
                className={`grid size-6 shrink-0 place-items-center rounded-md hover:bg-foreground/8 ${neutralFocus}`}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => void refresh()}
              >
                <RefreshCw
                  className={`size-3.5 ${refreshing || directory.catalogStatus === "loading" ? "motion-safe:animate-spin" : ""}`}
                />
              </button>
              {query && (
                <button
                  type="button"
                  aria-label="清空搜索"
                  className={`grid size-6 shrink-0 place-items-center rounded-md hover:bg-foreground/8 ${neutralFocus}`}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    setQuery("");
                    search.current?.focus();
                  }}
                >
                  <X className="size-3.5" />
                </button>
              )}
            </div>
            <div className="flex" style={{ height: SWITCHER_GEOMETRY.list }}>
              <UnifiedAgentRail
                agents={agents}
                selected={pane.id}
                matches={matches}
                token={runners?.token}
                onSelect={setBrowsing}
                onLeave={() => search.current?.focus({ preventScroll: true })}
              />
              <div className="flex min-w-0 flex-1 flex-col">
                {(refreshFailed ||
                  (!keyword &&
                    pane.id === "builtin" &&
                    directory.defaultModelUnavailable)) && (
                  <p
                    role="alert"
                    className="px-2.5 py-1 text-xs text-destructive"
                  >
                    {refreshFailed
                      ? "无法刷新模型目录"
                      : "工作区默认模型不可用，请选择明确的模型路由。"}
                  </p>
                )}
                <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
                  {visible.map((row) => {
                    const selected =
                      row.agent.id === engine && row.id === (chosen ?? "");
                    const detail = keyword
                      ? [row.agent.name, row.detail].filter(Boolean).join(" · ")
                      : row.detail;
                    return (
                      <button
                        type="button"
                        key={JSON.stringify([row.agent.id, row.id])}
                        aria-pressed={selected}
                        aria-label={
                          keyword
                            ? [row.name, row.agent.name].join(" · ")
                            : row.name
                        }
                        className={`flex w-full items-center gap-2 px-2.5 text-left text-[13px] hover:bg-foreground/8 aria-pressed:bg-foreground/14 ${neutralFocus}`}
                        style={{ height: SWITCHER_GEOMETRY.row }}
                        onClick={() => choose(row)}
                      >
                        {keyword && (
                          <PickerAgentIcon
                            agent={row.agent}
                            token={runners?.token}
                            compact
                          />
                        )}
                        <span
                          className="min-w-0 flex-1 truncate"
                          title={row.name}
                        >
                          {row.name}
                        </span>
                        {detail && (
                          <span
                            className="max-w-[38%] truncate text-[11px] text-muted-foreground"
                            title={detail}
                          >
                            {detail}
                          </span>
                        )}
                        <Check
                          aria-hidden="true"
                          className={`size-3.5 shrink-0 text-muted-foreground ${selected ? "" : "invisible"}`}
                        />
                      </button>
                    );
                  })}
                  {keyword && !visible.length && (
                    <p className="px-2.5 py-2 text-xs text-muted-foreground">
                      未找到匹配的模型
                    </p>
                  )}
                </div>
              </div>
            </div>
            <div
              className="flex items-center border-border border-t px-2.5"
              style={{ height: SWITCHER_GEOMETRY.footer }}
            >
              <UnifiedEffortSlider
                capability={capability}
                value={effort}
                onChange={
                  onThinkingEffortChange ??
                  runners?.selectEffort ??
                  setGlobalEffort
                }
              />
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
