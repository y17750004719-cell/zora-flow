"use client";

import { useAgentRunners } from "@/hooks/use-agent-runners";
import {
  type AgentRunnerConfigPatch,
  fetchAgentRunnerRateLimits,
  probeAgentRunner,
  testAgentRunnerConnection,
  updateAgentRunnerConfig,
} from "@/lib/agent-runners-api";
import type {
  AgentRunnerProbeResult,
  AgentRunnerRateLimits,
  CodexRunnerConfig,
} from "@zora/shared";
import { useEffect, useState } from "react";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select } from "../ui/select";
import { Switch } from "../ui/switch";
import { CodexRateLimitPanel } from "./codex-rate-limit-panel";
import { SettingsCard } from "./settings-primitives";

/** @deprecated Replaced by Agent Center and Provider Accounts settings. */
export function LocalCliAgentsSection({ token }: { token: string }) {
  const { codex } = useAgentRunners(token);
  const [draft, setDraft] = useState<AgentRunnerConfigPatch>({});
  const [probe, setProbe] = useState<AgentRunnerProbeResult>();
  const [limits, setLimits] = useState<AgentRunnerRateLimits | null>(null);
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [message, setMessage] = useState("");
  const enabled = draft.enabled ?? codex?.enabled ?? false;
  const config = { ...codex?.config, ...draft };
  const selected = probe?.models.find(
    ({ id }) => id === (config.defaultModel ?? probe.defaultModel),
  );

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    void probeAgentRunner(token)
      .then((result) => {
        if (active) {
          setProbe(result);
          setLimits(result.rateLimits ?? null);
        }
      })
      .catch(() => {
        if (active) setMessage("暂时无法检测 Codex。");
      });
    return () => {
      active = false;
    };
  }, [enabled, token]);

  async function operate(action: () => Promise<void>) {
    setBusy(true);
    setMessage("");
    try {
      await action();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "操作失败，请重试。");
    } finally {
      setBusy(false);
    }
  }

  async function refreshLimits() {
    setRefreshing(true);
    try {
      setLimits(await fetchAgentRunnerRateLimits(token, true));
    } catch {
      setLimits(null);
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <SettingsCard title="Codex 本地智能体">
      <div className="space-y-4 p-5 text-sm">
        <label htmlFor="codex-enabled" className="flex items-center gap-3">
          <Switch
            id="codex-enabled"
            checked={enabled}
            disabled={!codex || busy}
            onCheckedChange={(checked) =>
              setDraft({ ...draft, enabled: checked })
            }
          />
          {enabled ? "已启用" : "未启用"}
        </label>
        {enabled && (
          <>
            <div className="space-y-2">
              {probe?.installed === false && (
                <p>请安装 Codex CLI，或填写已安装的可执行文件路径。</p>
              )}
              {probe?.version && <p>{probe.version}</p>}
              {probe?.binaryPath && (
                <p className="break-all">{probe.binaryPath}</p>
              )}
              {probe?.accountLabel && <p>{probe.accountLabel}</p>}
              {probe?.installed && !probe.authenticated && (
                <p>
                  请在终端登录 Codex。{" "}
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy}
                    onClick={() =>
                      void operate(async () => {
                        await navigator.clipboard.writeText(
                          probe.loginCommand ?? "codex login",
                        );
                        setMessage("已复制 codex login。");
                      })
                    }
                  >
                    复制 codex login
                  </Button>
                </p>
              )}
              <label htmlFor="codex-binary" className="block">
                自定义 Codex 二进制路径
                <Input
                  id="codex-binary"
                  value={config.binaryPath ?? ""}
                  onChange={(event) =>
                    setDraft({
                      ...draft,
                      binaryPath: event.target.value || null,
                    })
                  }
                />
              </label>
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() =>
                  void operate(async () => {
                    const result = await probeAgentRunner(token, true);
                    setProbe(result);
                    setLimits(result.rateLimits ?? null);
                  })
                }
              >
                重新检测
              </Button>
            </div>
            <CodexRateLimitPanel
              limits={limits}
              refreshing={refreshing}
              onRefresh={() => void refreshLimits()}
            />
            <label htmlFor="codex-model" className="block">
              默认模型
              <Select
                id="codex-model"
                value={config.defaultModel ?? ""}
                onChange={(event) =>
                  setDraft({
                    ...draft,
                    defaultModel: event.target.value || null,
                    defaultReasoningEffort: "default",
                  })
                }
              >
                <option value="">跟随 Codex 默认</option>
                {probe?.models.map((model) => (
                  <option key={model.id} value={model.id}>
                    {model.displayName}
                  </option>
                ))}
              </Select>
            </label>
            <label htmlFor="codex-effort" className="block">
              默认推理强度
              <Select
                id="codex-effort"
                value={config.defaultReasoningEffort ?? "default"}
                onChange={(event) =>
                  setDraft({
                    ...draft,
                    defaultReasoningEffort: event.target
                      .value as CodexRunnerConfig["defaultReasoningEffort"],
                  })
                }
              >
                <option value="default">默认</option>
                {selected?.thinking?.efforts
                  .filter((effort) => effort !== "default")
                  .map((effort) => (
                    <option key={effort} value={effort}>
                      {effort}
                    </option>
                  ))}
              </Select>
            </label>
            <p>
              创作安全模式仅开放 Zora 画布 MCP 工具，禁止 Shell 与写入本地磁盘。
            </p>
            <label
              htmlFor="codex-workspace"
              className="flex items-center gap-3"
            >
              <Switch
                id="codex-workspace"
                checked={config.permissionMode === "workspace"}
                onCheckedChange={(checked) =>
                  setDraft({
                    ...draft,
                    permissionMode: checked ? "workspace" : "safe",
                  })
                }
              />
              本地目录增强
            </label>
            {config.permissionMode === "workspace" && (
              <label htmlFor="codex-directory" className="block">
                授予 Codex 本地目录访问权限，请填写绝对路径
                <Input
                  id="codex-directory"
                  value={config.workspaceDir ?? ""}
                  onChange={(event) =>
                    setDraft({
                      ...draft,
                      workspaceDir: event.target.value || null,
                    })
                  }
                />
              </label>
            )}
          </>
        )}
        <div className="flex gap-2">
          {enabled && (
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() =>
                void operate(async () => {
                  const result = await testAgentRunnerConnection(token, draft);
                  setMessage(
                    [
                      result.message ?? (result.ok ? "连通成功" : "连通失败"),
                      result.latencyMs === undefined
                        ? null
                        : `${result.latencyMs} ms`,
                    ]
                      .filter(Boolean)
                      .join(" · "),
                  );
                })
              }
            >
              测试连通
            </Button>
          )}
          <Button
            type="button"
            disabled={!codex || busy || !Object.keys(draft).length}
            onClick={() =>
              void operate(async () => {
                if (
                  enabled &&
                  config.permissionMode === "workspace" &&
                  !config.workspaceDir?.startsWith("/")
                ) {
                  throw new Error("请输入本地目录的绝对路径。");
                }
                try {
                  await updateAgentRunnerConfig(token, draft);
                } catch (error) {
                  if (
                    config.permissionMode === "workspace" &&
                    error instanceof Error &&
                    error.message === "Agent 驱动配置无效。"
                  ) {
                    throw new Error(
                      "服务端拒绝了本地目录。请选择存在且不受保护的绝对路径。",
                    );
                  }
                  throw error;
                }
                setDraft({});
                setMessage("已保存 Codex 配置。");
              })
            }
          >
            保存配置
          </Button>
        </div>
        {message && <output className="block">{message}</output>}
      </div>
    </SettingsCard>
  );
}
