"use client";

import type { ModelInfo, ModelListResponse } from "@zora/shared";
import { useEffect, useState } from "react";

import { SettingsCard } from "./settings/settings-primitives";
import { Button } from "./ui/button";
import { Label } from "./ui/label";
import { Select } from "./ui/select";

interface AgentSectionProps {
  defaultModel: string;
  onSave: (defaultModel: string) => Promise<void>;
  fetchModels: () => Promise<ModelListResponse>;
}

export function AgentSection({
  defaultModel: initialModel,
  onSave,
  fetchModels,
}: AgentSectionProps) {
  const [selectedModel, setSelectedModel] = useState(initialModel);
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [modelsLoading, setModelsLoading] = useState(true);
  const [defaultModelUnavailable, setDefaultModelUnavailable] = useState(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);

  const hasChanges = selectedModel !== initialModel;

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
    if (!selectedModel) return;

    setSaving(true);
    setFeedback(null);

    try {
      await onSave(selectedModel);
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
    <SettingsCard title="默认对话模型" className="overflow-visible">
      <form onSubmit={handleSubmit} className="max-w-md space-y-4 p-5">
        <div className="space-y-2">
          <Label htmlFor="defaultModel">默认模型</Label>
          {modelsLoading ? (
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
          {defaultModelUnavailable && !modelsLoading && (
            <output className="text-sm text-destructive">
              当前工作区默认模型不可用，请选择明确的模型路由并保存。
            </output>
          )}
          <p className="text-xs text-muted-foreground">
            工作区中所有新建的 Agent 对话默认使用此模型。
          </p>
        </div>

        {feedback && (
          <p
            className={`text-sm ${feedback.type === "success" ? "text-success" : "text-destructive"}`}
          >
            {feedback.message}
          </p>
        )}

        <Button
          type="submit"
          disabled={saving || !hasChanges || !selectedModel}
          size="sm"
        >
          {saving ? "保存中…" : "保存更改"}
        </Button>
      </form>
    </SettingsCard>
  );
}
