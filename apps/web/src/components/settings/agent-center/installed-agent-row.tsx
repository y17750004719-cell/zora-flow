// Adapted from stablyai/orca (src/renderer/src/components/settings/agents/launch/AgentCatalogRow.tsx @ d79403de), MIT License, Copyright (c) 2026 Lovecast Inc.
"use client";

import {
  formatEffortLabel,
  settingsEfforts,
} from "@/components/chat/effort-levels";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { DropdownSelect } from "@/components/ui/dropdown-select";
import { Switch } from "@/components/ui/switch";
import type { AgentDetection } from "@/lib/agent-center-api";
import type { AgentCatalogItem, AgentConfig } from "@zora/shared";
import { ChevronDown, ChevronRight, MoreHorizontal } from "lucide-react";
import { useEffect, useState } from "react";
import { AgentIcon } from "./agent-icon";

type Patch = Parameters<
  typeof import("@/lib/agent-center-api").updateAgentConfig
>[2];
export function InstalledAgentRow({
  item,
  config,
  detection,
  token,
  globalPermission,
  onPatch,
  onUpdate,
  onUninstall,
  onAccounts,
}: {
  item: AgentCatalogItem;
  config?: AgentConfig | undefined;
  detection: AgentDetection;
  token: string;
  globalPermission: "safe" | "workspace";
  onPatch: (patch: Patch) => Promise<void>;
  onUpdate: () => Promise<void>;
  onUninstall: () => Promise<void>;
  onAccounts: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [enabledDraft, setEnabledDraft] = useState<boolean>();
  const [error, setError] = useState("");
  const [path, setPath] = useState(config?.binaryPath ?? "");
  const [directory, setDirectory] = useState(config?.workspaceDir ?? "");
  const [permissionDraft, setPermissionDraft] =
    useState<AgentConfig["permissionMode"]>();
  const permission = permissionDraft ?? config?.permissionMode ?? "inherit";
  const [model, setModel] = useState(config?.defaultModel ?? "");
  useEffect(() => setPath(config?.binaryPath ?? ""), [config?.binaryPath]);
  useEffect(
    () => setDirectory(config?.workspaceDir ?? ""),
    [config?.workspaceDir],
  );
  useEffect(() => setModel(config?.defaultModel ?? ""), [config?.defaultModel]);
  const source = detection.sources[0];
  const perform = async (action: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "操作失败。");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="border-b border-border/70 last:border-0">
      <div className="flex min-h-20 items-center gap-3 px-4 py-3">
        <AgentIcon id={item.id} name={item.name} token={token} />
        <button
          type="button"
          className="min-w-0 flex-1 text-left"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          <span className="block font-medium">{item.name}</span>
          <span className="block truncate font-mono text-xs text-muted-foreground">
            {source?.executablePath ?? source?.version ?? "已检测"}
          </span>
        </button>
        {source?.updateAvailable && (
          <button
            type="button"
            className="rounded-md border px-2 py-1 text-xs"
            disabled={busy}
            onClick={() => void perform(onUpdate)}
          >
            更新
          </button>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger aria-label={`${item.name} 更多操作`}>
            <MoreHorizontal className="size-5" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={onAccounts}>
              管理账户与用量
            </DropdownMenuItem>
            {source?.updateAvailable && (
              <DropdownMenuItem onClick={() => void perform(onUpdate)}>
                更新
              </DropdownMenuItem>
            )}
            {detection.sources.some((entry) => entry.source === "managed") && (
              <DropdownMenuItem onClick={() => void perform(onUninstall)}>
                卸载托管版本
              </DropdownMenuItem>
            )}
            <DropdownMenuItem
              onClick={() =>
                void perform(() =>
                  onPatch({
                    binaryPath: null,
                    defaultModel: null,
                    workspaceDir: null,
                    defaultReasoningEffort: "default",
                    permissionMode: "inherit",
                  }),
                )
              }
            >
              恢复默认
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <Switch
          aria-label={`启用 ${item.name}`}
          checked={enabledDraft ?? config?.enabled ?? false}
          disabled={busy}
          onCheckedChange={(enabled) => {
            setEnabledDraft(enabled);
            void perform(async () => {
              try {
                await onPatch({ enabled });
              } finally {
                setEnabledDraft(undefined);
              }
            });
          }}
        />
        <button
          type="button"
          aria-label={`${expanded ? "收起" : "展开"} ${item.name}`}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? (
            <ChevronDown className="size-4" />
          ) : (
            <ChevronRight className="size-4" />
          )}
        </button>
      </div>
      {expanded && (
        <div className="space-y-4 pb-5 pl-15 pr-4 text-sm">
          <div className="flex items-center justify-between gap-2">
            <span>
              当前账户：
              {config?.activeAccountId === "system" || !config
                ? "系统默认"
                : (config.accounts.find((a) => a.id === config.activeAccountId)
                    ?.label ?? config.activeAccountId)}
            </span>
            <button type="button" className="text-primary" onClick={onAccounts}>
              管理账户与用量 →
            </button>
          </div>
          <label className="block">
            默认模型
            <input
              className="mt-1 h-9 w-full rounded-md border bg-background px-2"
              value={model}
              onChange={(event) => setModel(event.target.value)}
              onBlur={() => {
                if (model !== (config?.defaultModel ?? ""))
                  void perform(() => onPatch({ defaultModel: model || null }));
              }}
              placeholder="跟随智能体默认"
            />
          </label>
          <label className="block" htmlFor="installed-agent-row.tsx0">
            默认推理强度
            <DropdownSelect
              id="installed-agent-row.tsx0"
              label="默认推理强度"
              className="mt-1 w-full"
              value={config?.defaultReasoningEffort ?? "default"}
              options={[
                ...new Set([
                  ...settingsEfforts,
                  config?.defaultReasoningEffort ?? "default",
                ]),
              ].map((value) => ({ value, label: formatEffortLabel(value) }))}
              onValueChange={(defaultReasoningEffort) =>
                void perform(() => onPatch({ defaultReasoningEffort }))
              }
            />
          </label>
          <label className="block" htmlFor="installed-agent-row.tsx1">
            权限
            <DropdownSelect
              id="installed-agent-row.tsx1"
              label="权限"
              className="mt-1 w-full"
              value={permission}
              options={[
                {
                  value: "inherit",
                  label: `与所有智能体相同 · ${globalPermission === "safe" ? "创作安全模式" : "本地目录增强"}`,
                },
                { value: "safe", label: "创作安全模式" },
                { value: "workspace", label: "本地目录增强" },
              ]}
              onValueChange={(next) => {
                setPermissionDraft(next);
                const needsDirectory =
                  next === "workspace" ||
                  (next === "inherit" && globalPermission === "workspace");
                if (!needsDirectory || directory)
                  void perform(async () => {
                    await onPatch({
                      permissionMode: next,
                      ...(needsDirectory && directory
                        ? { workspaceDir: directory }
                        : {}),
                    });
                    setPermissionDraft(undefined);
                  });
              }}
            />
          </label>
          {(permission === "workspace" ||
            (permission !== "safe" && globalPermission === "workspace")) && (
            <label className="block">
              本地目录
              <input
                className="mt-1 h-9 w-full rounded-md border bg-background px-2 font-mono"
                value={directory}
                onChange={(event) => setDirectory(event.target.value)}
                onBlur={() => {
                  if (
                    directory &&
                    (directory !== config?.workspaceDir || permissionDraft)
                  )
                    void perform(async () => {
                      await onPatch({
                        workspaceDir: directory,
                        permissionMode: permission,
                      });
                      setPermissionDraft(undefined);
                    });
                }}
                placeholder="绝对路径"
              />
            </label>
          )}
          <label className="block">
            自定义可执行路径
            <input
              className="mt-1 h-9 w-full rounded-md border bg-background px-2 font-mono"
              value={path}
              onChange={(event) => setPath(event.target.value)}
              onBlur={() => {
                if (path !== (config?.binaryPath ?? ""))
                  void perform(() => onPatch({ binaryPath: path || null }));
              }}
              placeholder="自动检测"
            />
          </label>
          <p className="text-xs text-muted-foreground">
            如果可执行文件不在 PATH 中，请输入完整路径。
          </p>
        </div>
      )}
      {error && (
        <p role="alert" className="px-4 pb-3 text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
