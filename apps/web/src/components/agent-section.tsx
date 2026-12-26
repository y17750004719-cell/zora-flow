"use client";

import { useAgentRunners } from "@/hooks/use-agent-runners";
import { selectableThinkingEfforts } from "@/hooks/use-thinking-effort";
import {
  updateAgentRunnerConfig,
  updateAgentRunnerDefaults,
} from "@/lib/agent-runners-api";
import type {
  AgentEngineId,
  ModelInfo,
  ModelListResponse,
  ThinkingEffort,
} from "@zora/shared";
import { useEffect, useState } from "react";

import { formatEffortLabel, settingsEfforts } from "./chat/effort-levels";
import { SettingsCard } from "./settings/settings-primitives";
import { Button } from "./ui/button";
import { Label } from "./ui/label";
import { Select } from "./ui/select";

interface AgentSectionProps {
  token?: string | undefined;
  defaultModel: string;
  onSave: (defaultModel: string) => Promise<void>;
  fetchModels: () => Promise<ModelListResponse>;
}

/** @deprecated Replaced by Agent Center and Provider Accounts settings. */
export function AgentSection({
  token,
  defaultModel: initialModel,
  onSave,
  fetchModels,
}: AgentSectionProps) {
  const { overview, codex, hasEnabledExternalRunners } = useAgentRunners(token);
  const [selectedModel, setSelectedModel] = useState(initialModel);
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [modelsLoading, setModelsLoading] = useState(true);
  const [defaultModelUnavailable, setDefaultModelUnavailable] = useState(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);

  const [engineDraft, setEngineDraft] = useState<AgentEngineId>();
  const [builtinEffort, setBuiltinEffort] = useState<ThinkingEffort>();
  const [codexDraft, setCodexDraft] = useState<{
    model: string;
    effort: ThinkingEffort;
  }>();
  const savedEngine = overview?.defaultEngine ?? "builtin";
  const engine = hasEnabledExternalRunners
    ? (engineDraft ?? savedEngine)
    : "builtin";
  const isCodex = engine === "codex";
  const savedBuiltinEffort = overview?.defaultReasoningEffort ?? "default";
  const savedCodexModel = codex?.config.defaultModel ?? "";
  const savedCodexEffort = codex?.config.defaultReasoningEffort ?? "default";
  const codexModel = codexDraft?.model ?? savedCodexModel;
  const capability = isCodex
    ? codex?.probe?.models.find(
        ({ id }) => id === (codexModel || codex.probe?.defaultModel),
      )?.thinking
    : models.find(({ id }) => id === selectedModel)?.thinking;
  const efforts = selectableThinkingEfforts(capability);
  const chosenEffort = isCodex
    ? (codexDraft?.effort ?? savedCodexEffort)
    : (builtinEffort ?? savedBuiltinEffort);
  const effort = chosenEffort;
  const hasChanges =
    engine !== savedEngine ||
    (isCodex
      ? codexModel !== savedCodexModel ||
        (codexDraft !== undefined && effort !== savedCodexEffort)
      : selectedModel !== initialModel ||
        (builtinEffort !== undefined && effort !== savedBuiltinEffort));

  useEffect(() => {
    fetchModels()
      .then((data) => {
        setModels(data.models);
        const ids = data.models.map((m: ModelInfo) => m.id);
        setDefaultModelUnavailable(!data.defaultModel);
        if (data.defaultModel && ids.includes(data.defaultModel))
          setSelectedModel(data.defaultModel);
        else
          setSelectedModel((current) => (ids.includes(current) ? current : ""));
      })
      .catch(() => setModels([]))
      .finally(() => setModelsLoading(false));
  }, [fetchModels]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!isCodex && !selectedModel) return;

    setSaving(true);
    setFeedback(null);

    try {
      if (isCodex && token) {
        if (codexDraft)
          await updateAgentRunnerConfig(token, {
            defaultModel: codexModel || null,
            defaultReasoningEffort: effort,
          });
        if (engine !== savedEngine)
          await updateAgentRunnerDefaults(token, { defaultEngine: engine });
      } else {
        if (selectedModel !== initialModel) await onSave(selectedModel);
        if (
          token &&
          (engine !== savedEngine ||
            (builtinEffort !== undefined && effort !== savedBuiltinEffort))
        ) {
          await updateAgentRunnerDefaults(token, {
            defaultEngine: engine,
            ...(builtinEffort !== undefined
              ? { defaultReasoningEffort: effort }
              : {}),
          });
        }
      }
      setEngineDraft(undefined);
      setBuiltinEffort(undefined);
      setCodexDraft(undefined);
      setDefaultModelUnavailable(false);
      setFeedback({ type: "success", message: "Agent 设置已更新。" });
    } catch {
      setFeedback({
        type: "error",
        message: "更新设置失败，请重试。",
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <SettingsCard title="默认智能体与模型" className="overflow-visible">
      {token && hasEnabledExternalRunners && (
        <label
          htmlFor="defaultAgentEngine"
          className="block max-w-md px-5 pt-5"
        >
          默认智能体引擎
          <Select
            id="defaultAgentEngine"
            value={engine}
            disabled={saving}
            onChange={(event) =>
              setEngineDraft(
                event.target.value === "codex" ? "codex" : "builtin",
              )
            }
          >
            <option value="builtin">Zora 内置</option>
            <option value="codex">Codex</option>
          </Select>
        </label>
      )}
      <form onSubmit={handleSubmit} className="max-w-md space-y-4 p-5">
        <div className="space-y-2">
          <Label htmlFor="defaultModel">默认模型</Label>
          {isCodex ? (
            <Select
              id="defaultModel"
              disabled={saving}
              value={codexModel}
              onChange={(event) =>
                setCodexDraft({ model: event.target.value, effort: "default" })
              }
            >
              <option value="">跟随 Codex 默认</option>
              {codex?.probe?.models.map(({ id, displayName }) => (
                <option key={id} value={id}>
                  {displayName}
                </option>
              ))}
            </Select>
          ) : modelsLoading ? (
            <p className="text-sm text-muted-foreground">正在加载模型…</p>
          ) : (
            <Select
              id="defaultModel"
              value={selectedModel}
              onChange={(e) => setSelectedModel(e.target.value)}
            >
              {!selectedModel && (
                <option value="" disabled>
                  请选择明确的模型路由...
                </option>
              )}
              {models.map((model) => (
                <option key={model.id} value={model.id}>
                  {model.name} ({model.provider})
                </option>
              ))}
            </Select>
          )}
          {!isCodex && defaultModelUnavailable && !modelsLoading && (
            <output className="text-sm text-destructive">
              当前工作区默认模型不可用，请选择明确的模型路由并保存。
            </output>
          )}
          <p className="text-xs text-muted-foreground">
            工作区中所有新建的 Agent 对话默认使用此模型。
          </p>
        </div>

        {token && overview && (
          <div className="space-y-2">
            <Label htmlFor="defaultAgentEffort">默认推理强度</Label>
            <Select
              id="defaultAgentEffort"
              value={effort}
              disabled={saving}
              onChange={(event) => {
                const next = event.target.value as ThinkingEffort;
                if (isCodex) setCodexDraft({ model: codexModel, effort: next });
                else setBuiltinEffort(next);
              }}
            >
              <option value="default">跟随模型默认</option>
              {[
                ...new Set([
                  ...(isCodex ? settingsEfforts : []),
                  ...efforts,
                  effort,
                ]),
              ]
                .filter((value) => value !== "default")
                .map((value) => (
                  <option key={value} value={value}>
                    {formatEffortLabel(value)}
                  </option>
                ))}
            </Select>
          </div>
        )}
        {feedback && (
          <p
            className={`text-sm ${feedback.type === "success" ? "text-success" : "text-destructive"}`}
          >
            {feedback.message}
          </p>
        )}

        <Button
          type="submit"
          disabled={saving || !hasChanges || (!isCodex && !selectedModel)}
          size="sm"
        >
          {saving ? "保存中…" : "保存更改"}
        </Button>
      </form>
    </SettingsCard>
  );
}
