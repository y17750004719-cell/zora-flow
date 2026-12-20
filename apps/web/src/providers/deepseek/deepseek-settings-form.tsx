"use client";

import { parseModelListText } from "@/components/providers/parse-model-list";
import {
  ProviderApiKeyField,
  ProviderModelsField,
} from "@/components/providers/provider-fields";

import { Loader2, RefreshCw, Trash2 } from "lucide-react";
import { useState } from "react";

import { ModelPicker } from "@/components/model-picker";
import { ModelsList } from "@/components/models-list";
import { Button } from "@/components/ui/button";
import { SegmentedPlatePicker } from "@/components/ui/motif/resolution-picker";
import { Switch } from "@/components/ui/switch";
import {
  type FetchModelsResponse,
  type ProviderSettingsConnection,
  fetchAvailableModels,
  fetchModelsFromTemporaryConnection,
} from "@/lib/provider-settings-api";
import type { ProviderProxyConfig } from "@zora/shared";
import { DEEPSEEK_BUILTIN_KEY } from "../builtin-providers";
import { DeepSeekWebToolsSettings } from "./deepseek-web-tools-settings";

const API_BASE_URL = "https://api.deepseek.com";
const MODELS_ENDPOINT = `${API_BASE_URL}/models`;
const DEFAULT_MODELS = ["deepseek-flash", "deepseek-v4-pro"];
type ChatProtocol = "responses" | "chat-completions";

export function DeepSeekSettingsForm({
  connection,
  token,
  onSave,
  ProxyFields,
}: {
  connection: ProviderSettingsConnection | undefined;
  token: string | undefined;
  ProxyFields: React.ComponentType<{
    connection: ProviderSettingsConnection & { apiKey?: string | undefined };
    onChange(proxy: NonNullable<ProviderProxyConfig>): void;
  }>;
  onSave: (values: {
    proxy?: ProviderProxyConfig | undefined;
    apiKey?: string;
    clearApiKey?: boolean;
    protocol: ChatProtocol;
    models: string[];
    enabled: boolean;
    webToolsEnabled: boolean;
  }) => Promise<void>;
}) {
  const [apiKey, setApiKey] = useState("");
  const [clearApiKey, setClearApiKey] = useState(false);
  const [protocol, setProtocol] = useState<ChatProtocol>(
    connection?.protocol === "chat-completions"
      ? "chat-completions"
      : "responses",
  );
  const [modelText, setModelText] = useState(
    (connection?.models ?? DEFAULT_MODELS).join(", "),
  );
  const models = [...new Set(parseModelListText(modelText))];
  const [enabled, setEnabled] = useState(connection?.enabled ?? true);
  const [proxy, setProxy] = useState(
    connection?.proxy ?? { mode: "inherit" as const },
  );
  const [webToolsEnabled, setWebToolsEnabled] = useState(
    connection?.webToolsEnabled ?? false,
  );
  const [fetchingModels, setFetchingModels] = useState(false);
  const [fetchedModels, setFetchedModels] =
    useState<FetchModelsResponse | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hasWebToolsKey = Boolean(
    apiKey.trim() || (connection?.hasKey && !clearApiKey),
  );

  async function fetchModels() {
    if (!token) return;
    setFetchingModels(true);
    setError(null);
    try {
      const result = apiKey.trim()
        ? await fetchModelsFromTemporaryConnection(token, {
            providerId: "deepseek",
            protocol,
            baseUrl: API_BASE_URL,
            apiKey: apiKey.trim(),
          })
        : connection?.hasKey
          ? await fetchAvailableModels(token, {
              connectionId: "deepseek-official",
            })
          : null;
      if (!result) {
        setError("输入 API 密钥后可拉取模型。");
      } else if (result.total === 0) {
        setError(result.failures[0]?.message ?? "未找到模型。");
      } else {
        setFetchedModels(result);
      }
    } catch (fetchError) {
      setError(
        fetchError instanceof Error
          ? fetchError.message
          : "无法拉取 DeepSeek 模型。",
      );
    } finally {
      setFetchingModels(false);
    }
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (enabled && (!connection?.hasKey || clearApiKey) && !apiKey.trim()) {
      setError("启用 DeepSeek 前请填写 API 密钥。");
      return;
    }
    if (enabled && models.length === 0) {
      setError("启用 DeepSeek 前请至少选择一个模型。");
      return;
    }
    if (webToolsEnabled && !hasWebToolsKey) {
      setError("启用联网工具前请添加 DeepSeek API 密钥。");
      return;
    }

    setSaving(true);
    setError(null);
    try {
      await onSave({
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        ...(clearApiKey && !apiKey.trim() ? { clearApiKey: true } : {}),
        protocol,
        ...(proxy.mode !== "inherit" || connection?.proxy ? { proxy } : {}),
        models,
        enabled: clearApiKey && !apiKey.trim() ? false : enabled,
        webToolsEnabled,
      });
    } catch (saveError) {
      setError(
        saveError instanceof Error
          ? saveError.message
          : "无法保存 DeepSeek 设置。",
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <form
      onSubmit={submit}
      className="max-w-[760px] rounded-xl border border-border/80 bg-card p-5 space-y-5"
    >
      <header>
        <p className="text-xs uppercase tracking-[0.16em] text-muted-foreground">
          官方供应商
        </p>
        <h2 className="text-lg font-semibold">DeepSeek</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          API 基础地址: {API_BASE_URL}
        </p>
        <dl className="mt-3 grid gap-3 border-y py-3 text-sm sm:grid-cols-2">
          <div className="space-y-1">
            <dt>
              <span className="text-xs text-muted-foreground">对话协议</span>
            </dt>
            <dd>
              <SegmentedPlatePicker
                aria-label="对话协议"
                options={[
                  { value: "responses", label: "Responses" },
                  { value: "chat-completions", label: "Chat Completions" },
                ]}
                value={protocol}
                onChange={setProtocol}
                size="sm"
              />
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-muted-foreground">对话端点</dt>
            <dd className="break-all font-mono text-xs">
              POST {API_BASE_URL}/
              {protocol === "responses" ? "responses" : "chat/completions"}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-muted-foreground">模型发现</dt>
            <dd className="break-all font-mono text-xs">
              GET {MODELS_ENDPOINT}
            </dd>
          </div>
        </dl>
      </header>

      <ProviderApiKeyField
        id="deepseek-api-key"
        value={apiKey}
        keyPreview={connection?.hasKey ? connection.keyPreview : undefined}
        clearPending={clearApiKey}
        clearTitle
        onChange={(value) => {
          setApiKey(value);
          if (value) setClearApiKey(false);
        }}
        onClear={() => {
          setClearApiKey(!clearApiKey);
          if (!clearApiKey) {
            setEnabled(false);
            setWebToolsEnabled(false);
          }
        }}
        help={
          connection?.hasKey
            ? `已保存密钥：${connection.keyPreview}`
            : "API 密钥保存在供应商设置中。"
        }
      />

      <section aria-labelledby="deepseek-models-heading" className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 id="deepseek-models-heading" className="text-sm font-medium">
            模型
          </h3>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="清除全部模型"
              title="清除全部模型"
              disabled={saving || fetchingModels || models.length === 0}
              onClick={() => setModelText("")}
            >
              <Trash2 aria-hidden="true" />
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={fetchingModels || saving || !token}
              onClick={fetchModels}
            >
              {fetchingModels ? (
                <Loader2 aria-hidden="true" className="animate-spin" />
              ) : (
                <RefreshCw aria-hidden="true" />
              )}
              {fetchingModels ? "正在拉取…" : "拉取模型"}
            </Button>
          </div>
        </div>
        <div className="max-h-80 overflow-y-auto rounded-lg border border-border bg-muted/30 p-3">
          <ModelsList models={models} />
        </div>
        <p className="text-xs text-muted-foreground">
          添加 API 密钥后即可拉取模型。
        </p>
        <ProviderModelsField
          aria-label="DeepSeek 模型 ID"
          value={modelText}
          onChange={(event) => setModelText(event.target.value)}
        />
      </section>

      <label
        htmlFor="deepseek-enabled"
        className="flex items-center gap-2 text-sm"
      >
        <Switch
          id="deepseek-enabled"
          aria-label="启用 DeepSeek 对话"
          checked={enabled}
          disabled={clearApiKey && !apiKey.trim()}
          onCheckedChange={setEnabled}
        />
        启用 DeepSeek 对话
      </label>

      <ProxyFields
        connection={{
          ...(connection ?? {
            connectionId: "deepseek-official",
            providerId: "deepseek",
            protocol,
            baseUrl: API_BASE_URL,
            capabilities: ["chat"],
            models: [],
            enabled,
            hasKey: false,
            keyPreview: "",
          }),
          proxy,
          apiKey,
        }}
        onChange={setProxy}
      />

      <DeepSeekWebToolsSettings
        enabled={webToolsEnabled}
        canEnable={hasWebToolsKey}
        onChange={setWebToolsEnabled}
      />

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      <Button type="submit" disabled={saving || fetchingModels}>
        {saving ? "保存中…" : "保存"}
      </Button>

      {fetchedModels && (
        <ModelPicker
          models={fetchedModels.models}
          failures={fetchedModels.failures}
          existingModels={models}
          connectionId={DEEPSEEK_BUILTIN_KEY}
          saveToForm
          onClose={() => setFetchedModels(null)}
          onSave={async (selectedModels) =>
            setModelText(selectedModels.join(", "))
          }
        />
      )}
    </form>
  );
}
