// Adapted from stablyai/orca (src/renderer/src/components/settings/agents/launch/AgentDetectionCatalog.tsx @ d79403de), MIT License, Copyright (c) 2026 Lovecast Inc.
"use client";

import { DropdownSelect } from "@/components/ui/dropdown-select";
import { useAgentCenter } from "@/hooks/use-agent-center";
import {
  fetchAgentInstallStatus,
  operateAgent,
  updateAgentConfig,
  updateAgentDefaults,
} from "@/lib/agent-center-api";
import { useEffect, useState } from "react";
import { AgentIcon } from "./agent-icon";
import { InstalledAgentRow } from "./installed-agent-row";

export function AgentCenterSection({
  token,
  onAccounts,
}: { token: string; onAccounts: (id: string) => void }) {
  const { overview, setOverview, error, refresh } = useAgentCenter(token);
  const [query, setQuery] = useState("");
  const [distribution, setDistribution] = useState("all");
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [installing, setInstalling] = useState("");
  const [installStatus, setInstallStatus] = useState("");
  useEffect(() => {
    if (!installing) return;
    let active = true;
    const poll = () => {
      void fetchAgentInstallStatus(token, installing)
        .then((result) => {
          if (active)
            setInstallStatus(
              result.message ??
                (result.status === "installing"
                  ? "正在安装…"
                  : result.status === "pending"
                    ? "准备安装…"
                    : "安装中…"),
            );
        })
        .catch(() => {
          if (active) setInstallStatus("安装中…");
        });
    };
    poll();
    const timer = window.setInterval(poll, 1000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [installing, token]);
  if (!overview)
    return (
      <p role={error ? "alert" : "status"}>{error || "正在检测智能体…"}</p>
    );
  const installed = overview.catalog.filter((item) =>
    overview.detections.some((d) => d.id === item.id && d.sources.length),
  );
  const available = overview.catalog.filter(
    (item) =>
      !installed.includes(item) &&
      !(item.id === "antigravity-acp" && item.version === "offline") &&
      `${item.name} ${item.id} ${item.description ?? ""}`
        .toLowerCase()
        .includes(query.toLowerCase()) &&
      (distribution === "all" ||
        Boolean(item.distribution[distribution as "binary" | "npx" | "uvx"])),
  );
  const run = async (id: string, fn: () => Promise<void>) => {
    setBusy(id);
    setMessage("");
    try {
      await fn();
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : "操作失败。");
    } finally {
      setBusy("");
    }
  };
  const patch = async (
    id: string,
    value: Parameters<typeof updateAgentConfig>[2],
  ) => {
    const next = await updateAgentConfig(token, id, value);
    setOverview(next);
  };
  return (
    <div className="space-y-8 text-sm">
      <section>
        <h2 className="mb-3 text-base font-semibold">默认设置</h2>
        <div className="space-y-4 rounded-xl border bg-card p-5">
          <label
            className="flex items-center justify-between gap-4"
            htmlFor="agent-center-section.tsx0"
          >
            默认智能体
            <DropdownSelect
              id="agent-center-section.tsx0"
              label="默认智能体"
              value={overview.defaultEngine}
              options={[
                { value: "builtin", label: "Zora 内置" },
                ...installed
                  .filter((item) =>
                    overview.agents.some(
                      (agent) => agent.id === item.id && agent.config.enabled,
                    ),
                  )
                  .map((item) => ({ value: item.id, label: item.name })),
              ]}
              onValueChange={(defaultEngine) =>
                void run("defaults", async () =>
                  setOverview(
                    await updateAgentDefaults(token, { defaultEngine }),
                  ),
                )
              }
            />
          </label>
          <label
            className="flex items-center justify-between gap-4"
            htmlFor="agent-center-section.tsx1"
          >
            全局权限
            <DropdownSelect
              id="agent-center-section.tsx1"
              label="全局权限"
              value={overview.globalPermissionMode}
              options={[
                { value: "safe", label: "创作安全模式" },
                { value: "workspace", label: "本地目录增强" },
              ]}
              onValueChange={(globalPermissionMode) =>
                void run("defaults", async () =>
                  setOverview(
                    await updateAgentDefaults(token, { globalPermissionMode }),
                  ),
                )
              }
            />
          </label>
        </div>
      </section>
      <section>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-base font-semibold">
            已安装{" "}
            <span className="rounded-full border px-2 py-0.5 text-xs font-normal">
              {installed.length} 已检测
            </span>
          </h2>
          <button
            type="button"
            disabled={Boolean(busy)}
            onClick={() => void refresh(true)}
          >
            ↻ 刷新
          </button>
        </div>
        <div className="overflow-hidden rounded-xl border bg-card">
          {installed.length ? (
            installed.map((item) => (
              <InstalledAgentRow
                key={item.id}
                item={item}
                token={token}
                config={
                  overview.agents.find((agent) => agent.id === item.id)?.config
                }
                detection={
                  overview.detections.find((d) => d.id === item.id) ?? {
                    id: item.id,
                    sources: [],
                  }
                }
                globalPermission={overview.globalPermissionMode}
                onPatch={(value) => patch(item.id, value)}
                onUpdate={async () => {
                  await operateAgent(token, item.id, "update");
                  await refresh(true);
                }}
                onUninstall={async () => {
                  await operateAgent(token, item.id, "uninstall");
                  await refresh(true);
                }}
                onAccounts={() => onAccounts(item.id)}
              />
            ))
          ) : (
            <p className="p-5 text-muted-foreground">
              未检测到已安装的智能体。
            </p>
          )}
        </div>
      </section>
      <section>
        <h2 className="mb-3 text-base font-semibold">
          可安装{" "}
          <span className="rounded-full border px-2 py-0.5 text-xs font-normal">
            {available.length} 智能体
          </span>
        </h2>
        <div className="rounded-xl border bg-card p-4">
          <div className="mb-3 flex gap-2">
            <input
              aria-label="搜索智能体"
              placeholder="搜索智能体"
              className="h-9 min-w-0 flex-1 rounded-md border bg-background px-3"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <DropdownSelect
              label="安装方式"
              value={distribution}
              onValueChange={setDistribution}
              options={[
                { value: "all", label: "全部" },
                { value: "binary", label: "Binary" },
                { value: "npx", label: "NPX" },
                { value: "uvx", label: "UVX" },
              ]}
            />
          </div>
          {available.map((item) => (
            <div
              key={item.id}
              className="flex items-center gap-3 border-t py-3"
            >
              <AgentIcon id={item.id} name={item.name} token={token} />
              <div className="min-w-0 flex-1">
                <p>{item.name}</p>
                <p className="truncate text-xs text-muted-foreground">
                  {item.description ?? item.id}
                </p>
              </div>
              <button
                type="button"
                disabled={Boolean(busy)}
                className="rounded-md border px-3 py-1"
                onClick={() =>
                  void run(item.id, async () => {
                    setInstalling(item.id);
                    setInstallStatus("准备安装…");
                    try {
                      await operateAgent(token, item.id, "install");
                      await refresh(true);
                    } finally {
                      setInstalling("");
                      setInstallStatus("");
                    }
                  })
                }
              >
                {busy === item.id ? installStatus || "安装中…" : "安装"}
              </button>
            </div>
          ))}
        </div>
      </section>
      {(error || message) && (
        <p role="alert" className="text-destructive">
          {error || message}
        </p>
      )}
    </div>
  );
}
