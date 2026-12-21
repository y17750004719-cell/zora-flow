"use client";

import { parseModelListText } from "@/components/providers/parse-model-list";
import {
  ProviderApiKeyField,
  ProviderModelsField,
} from "@/components/providers/provider-fields";
import {
  IMAGE_SEARCH_DEFAULT_BASE_URLS,
  type ImageSearchConnectionConfig,
} from "@zora/shared";
import { ImageSearchSettings } from "./image-search-settings";
import { MidjourneySettings } from "./midjourney-settings";
import { ProviderProxyFields } from "./provider-proxy-fields";

import {
  type ModelContext,
  type ModelRules,
  normalizeProviderEnvKey,
  validateCustomProviderId,
} from "@zora/shared";
import { ArrowLeft, Loader2, RefreshCw, Trash2 } from "lucide-react";
import { useId, useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SegmentedPlatePicker } from "@/components/ui/motif/resolution-picker";
import { Select } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  type FetchModelsResponse,
  type ProviderSettingsConnection,
  fetchAvailableModels,
  fetchModelsFromTemporaryConnection,
  updateProviderConnection,
} from "@/lib/provider-settings-api";
import { ModelPicker } from "../model-picker";
import { ModelsList } from "../models-list";
import { useToast } from "../toast";

type Protocol = ProviderSettingsConnection["protocol"];
type Capability = ProviderSettingsConnection["capabilities"][number];

export type ProviderFormData = {
  imageSearchConfig?: ImageSearchConnectionConfig | undefined;
  proxy?: import("@zora/shared").ProviderProxyConfig | undefined;
  midjourneyConfig?:
    | import("@zora/shared").MidjourneyConnectionConfig
    | undefined;
  modelRules?: ModelRules;
  modelContexts?: Record<string, ModelContext>;
  connectionId: string;
  providerId: string;
  newProvider: boolean;
  protocol: Protocol;
  baseUrl: string;
  apiKey: string;
  clearApiKey: boolean;
  capabilities: Capability[];
  models: string;
  enabled: boolean;
};

export function ConnectionForm({
  mode,
  token,
  data,
  existingProviderIds,
  reservedProviderIds,
  editingConnectionId,
  keyPreview,
  saving,
  error,
  saved,
  onChange,
  onModelsSaved,
  onSubmit,
  onCancel,
}: {
  mode: "edit" | "create";
  token: string | undefined;
  data: ProviderFormData;
  existingProviderIds: string[];
  reservedProviderIds: string[];
  editingConnectionId: string | null;
  keyPreview: string;
  saving: boolean;
  error: string | null;
  saved: boolean;
  onChange: (data: ProviderFormData) => void;
  onModelsSaved: (providers: ProviderSettingsConnection[]) => void;
  onSubmit: (event: React.FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}) {
  const [fetchingModels, setFetchingModels] = useState(false);
  const [fetchedModels, setFetchedModels] =
    useState<FetchModelsResponse | null>(null);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const baseModelListId = useId();
  const { success, error: showError, toast } = useToast();
  const set = <K extends keyof ProviderFormData>(
    key: K,
    value: ProviderFormData[K],
  ) => onChange({ ...data, [key]: value });
  const showModelSettings =
    data.protocol !== "midjourney-proxy" && data.protocol !== "image-search";
  const models = parseModelListText(data.models);
  const missingPreviewFields = !data.baseUrl.trim() || !data.apiKey.trim();
  const providerIdError = data.newProvider
    ? (validateCustomProviderId(data.providerId, reservedProviderIds) ??
      (existingProviderIds.some(
        (id) =>
          normalizeProviderEnvKey(id) ===
          normalizeProviderEnvKey(data.providerId.trim()),
      )
        ? `Provider "${data.providerId.trim()}" already exists. Select it in the sidebar and click Add connection.`
        : null))
    : null;

  async function fetchModels() {
    if (!token) return;
    setFetchingModels(true);
    setFetchError(null);
    try {
      let result: FetchModelsResponse;
      if (mode === "create") {
        result = await fetchModelsFromTemporaryConnection(token, {
          providerId: data.providerId.trim(),
          protocol: data.protocol,
          baseUrl: data.baseUrl.trim(),
          apiKey: data.apiKey.trim(),
        });
      } else {
        if (!editingConnectionId) return;
        result = await fetchAvailableModels(token, {
          connectionId: editingConnectionId,
        });
      }
      if (result.total === 0) {
        const message =
          mode === "create"
            ? "该供应商未返回可用模型。"
            : `No models found from connection "${editingConnectionId}".`;
        setFetchError(message);
        toast(message);
        return;
      }
      setFetchedModels(result);
      success(`Found ${result.total} model(s).`);
    } catch (fetchError) {
      const message =
        fetchError instanceof Error ? fetchError.message : "无法拉取模型。";
      setFetchError(message);
      showError(message);
    } finally {
      setFetchingModels(false);
    }
  }

  async function importModels(models: string[]) {
    const modelRules = { ...data.modelRules };
    const modelContexts = { ...data.modelContexts };
    for (const item of fetchedModels?.metadata ?? []) {
      if (
        models.includes(item.id) &&
        !modelContexts[item.id] &&
        (item.inputTokenLimit || item.outputTokenLimit)
      )
        modelContexts[item.id] = {
          ...(item.inputTokenLimit
            ? { maxInputTokens: item.inputTokenLimit }
            : {}),
          ...(item.outputTokenLimit
            ? { maxOutputTokens: item.outputTokenLimit }
            : {}),
        };
      if (
        models.includes(item.id) &&
        item.thinking !== undefined &&
        modelRules[item.id]?.supportsThinking === undefined
      )
        modelRules[item.id] = {
          ...modelRules[item.id],
          supportsThinking: item.thinking,
        };
    }
    if (mode === "create") {
      onChange({
        ...data,
        models: models.join(", "),
        modelRules,
        modelContexts,
      });
      return;
    }
    if (!token || !editingConnectionId) throw new Error("请先保存连接。");
    const result = await updateProviderConnection(token, editingConnectionId, {
      models,
      ...(Object.keys(modelRules).length ? { modelRules } : {}),
      ...(Object.keys(modelContexts).length ? { modelContexts } : {}),
    });
    const updated = result.providers.find(
      (connection) => connection.connectionId === editingConnectionId,
    );
    if (updated)
      onChange({
        ...data,
        models: updated.models.join(", "),
        modelRules: updated.modelRules ?? {},
        modelContexts: updated.modelContexts ?? {},
      });
    onModelsSaved(result.providers);
    success("模型已保存。");
  }

  return (
    <form
      onSubmit={onSubmit}
      className="max-w-[760px] rounded-xl border border-border/80 bg-card p-5 space-y-4"
    >
      <div className="mb-5 flex items-start gap-3">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="返回连接列表"
          onClick={onCancel}
        >
          <ArrowLeft aria-hidden="true" />
        </Button>
        <div>
          <p className="text-xs uppercase tracking-[0.16em] text-muted-foreground">
            {mode === "edit"
              ? "编辑连接"
              : data.newProvider
                ? "新建供应商"
                : "新建连接"}
          </p>
          <h2 className="text-lg font-semibold">
            {data.providerId || "供应商设置"}
          </h2>
        </div>
      </div>
      <div className="space-y-2">
        <Label htmlFor="provider-id">供应商 ID</Label>
        <Input
          id="provider-id"
          value={data.providerId}
          maxLength={64}
          readOnly={!data.newProvider}
          aria-invalid={Boolean(providerIdError)}
          onChange={(event) => set("providerId", event.target.value)}
          placeholder="OpenRouter"
        />
        {providerIdError ? (
          <p className="text-xs text-destructive">{providerIdError}</p>
        ) : (
          <p className="text-xs text-muted-foreground">
            显示在供应商列表和模型列表中。创建后固定。
          </p>
        )}
      </div>
      <div className="space-y-2">
        <Label htmlFor="connection-id">系统连接 ID</Label>
        <Input id="connection-id" readOnly value={data.connectionId} />
      </div>
      <div className="space-y-2">
        <Label htmlFor="protocol">协议</Label>
        <Select
          id="protocol"
          value={data.protocol}
          onChange={(event) => {
            const protocol = event.target.value as Protocol;
            onChange(
              protocol === "image-search"
                ? {
                    ...data,
                    protocol,
                    imageSearchConfig: {
                      engine: "serper",
                      priority: 100,
                      safeSearch: "moderate",
                    },
                    capabilities: ["search"],
                    models: "",
                    modelRules: {},
                    modelContexts: {},
                    baseUrl: IMAGE_SEARCH_DEFAULT_BASE_URLS.serper,
                  }
                : {
                    ...data,
                    protocol,
                    capabilities: data.capabilities.filter(
                      (capability) => capability !== "search",
                    ),
                  },
            );
          }}
          className="flex h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          <option value="responses">OpenAI 对话（Responses）</option>
          <option value="chat-completions">OpenAI Chat Completions</option>
          <option value="openai-image">OpenAI 图像</option>
          <option value="midjourney-proxy">Midjourney（Proxy 兼容）</option>
          <option value="image-search">
            图片搜索（Serper / Tavily / Brave / SerpAPI）
          </option>
          <option value="gemini">Gemini</option>
        </Select>
        <p className="text-xs text-muted-foreground">
          {protocolDescription(data.protocol)}
        </p>
      </div>
      {showModelSettings && (
        <>
          <div className="space-y-2">
            <Label htmlFor="capabilities">能力</Label>
            <Select
              id="capabilities"
              value={data.capabilities.join(",")}
              onChange={(event) =>
                set(
                  "capabilities",
                  event.target.value.split(",") as Capability[],
                )
              }
              className="flex h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              <option value="chat">对话</option>
              <option value="image">图像</option>
              <option value="video">视频</option>
              <option value="chat,image">对话和图像</option>
              <option value="chat,video">对话和视频</option>
              <option value="image,video">图像和视频</option>
              <option value="chat,image,video">对话、图像和视频</option>
            </Select>
            <p className="text-xs text-muted-foreground">
              可在下方自定义各模型的类别。
            </p>
          </div>
          <section aria-labelledby="models-heading" className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h3 id="models-heading" className="text-sm font-medium">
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
                  onClick={() => set("models", "")}
                >
                  <Trash2 aria-hidden="true" />
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={fetchModels}
                  disabled={
                    saving ||
                    fetchingModels ||
                    !token ||
                    (mode === "create"
                      ? missingPreviewFields ||
                        !data.providerId.trim() ||
                        Boolean(providerIdError)
                      : !editingConnectionId || !keyPreview || data.clearApiKey)
                  }
                  title={
                    mode === "create"
                      ? missingPreviewFields
                        ? "请填写基础 URL 和 API 密钥"
                        : "测试连接并获取可用模型"
                      : !editingConnectionId
                        ? "请先保存连接"
                        : !keyPreview || data.clearApiKey
                          ? "请先保存 API 密钥"
                          : "从已保存的连接拉取模型"
                  }
                >
                  {fetchingModels ? (
                    <Loader2
                      aria-hidden="true"
                      className="animate-spin motion-reduce:animate-none"
                    />
                  ) : (
                    <RefreshCw aria-hidden="true" />
                  )}
                  {fetchingModels
                    ? "正在拉取…"
                    : mode === "create"
                      ? "测试并拉取模型"
                      : "拉取模型"}
                </Button>
              </div>
            </div>
            <div className="max-h-80 overflow-y-auto rounded-lg border border-border bg-muted/30 p-3">
              <ModelsList models={models} modelRules={data.modelRules} />
            </div>
            <p className="text-xs text-muted-foreground">
              {mode === "create"
                ? "使用当前连接配置测试。所选模型随连接一起保存。"
                : "使用已保存的地址与 API 密钥拉取模型。"}
            </p>
            <ProviderModelsField
              id="models-raw"
              value={data.models}
              onChange={(event) => set("models", event.target.value)}
              placeholder="gpt-6-sol, gpt-image-2"
            />
            <details>
              <summary className="cursor-pointer text-xs text-muted-foreground">
                模型规则与别名
              </summary>
              <p className="my-2 text-xs text-muted-foreground">
                参考模型决定参数能力，请求仍发送原始模型 ID。留空使用自动识别。
              </p>
              <div className="space-y-3">
                {models.map((id) => (
                  <div
                    key={id}
                    className="space-y-1 rounded-lg border border-border p-2"
                  >
                    <p className="break-all font-mono text-xs">{id}</p>
                    <div className="grid gap-2">
                      <SegmentedPlatePicker
                        aria-label={`${id} 模型类别`}
                        value={data.modelRules?.[id]?.category ?? ""}
                        options={[
                          { value: "", label: "自动分类" },
                          { value: "chat", label: "聊天" },
                          { value: "image", label: "图片" },
                          { value: "video", label: "视频" },
                        ]}
                        size="sm"
                        onChange={(category) =>
                          set("modelRules", {
                            ...data.modelRules,
                            [id]: {
                              ...data.modelRules?.[id],
                              category: category || undefined,
                            },
                          })
                        }
                      />
                      <Input
                        aria-label={`${id} 参考模型`}
                        value={data.modelRules?.[id]?.baseModel ?? ""}
                        placeholder="如 gpt-image-2.6-flare、seedream-v5.5"
                        list={baseModelListId}
                        onChange={(event) =>
                          set("modelRules", {
                            ...data.modelRules,
                            [id]: {
                              ...data.modelRules?.[id],
                              baseModel: event.target.value || undefined,
                            },
                          })
                        }
                        className="h-8 min-w-0 flex-1 font-mono text-xs"
                      />
                    </div>
                    {[
                      "gemini",
                      "responses",
                      "chat-completions",
                      "openai-image",
                    ].includes(data.protocol) && (
                      <fieldset>
                        <legend className="mb-1 text-xs">思考能力</legend>
                        <SegmentedPlatePicker
                          aria-label={`${id} 思考能力`}
                          value={
                            data.modelRules?.[id]?.supportsThinking ===
                            undefined
                              ? ""
                              : String(data.modelRules[id]?.supportsThinking)
                          }
                          size="sm"
                          options={[
                            { value: "", label: "自动识别" },
                            { value: "true", label: "支持" },
                            { value: "false", label: "不支持" },
                          ]}
                          onChange={(choice) =>
                            set("modelRules", {
                              ...data.modelRules,
                              [id]: {
                                ...data.modelRules?.[id],
                                supportsThinking:
                                  choice === "" ? undefined : choice === "true",
                              },
                            })
                          }
                        />
                      </fieldset>
                    )}
                  </div>
                ))}
              </div>
            </details>
            <datalist id={baseModelListId}>
              {[
                "gpt-image-2.6-flare",
                "gpt-image-2",
                "gpt-image-1.5",
                "seedream-v5.5",
                "doubao-seedream-5-5",
                "nano-banana-pro",
              ].map((template) => (
                <option key={template} value={template} />
              ))}
            </datalist>
            {fetchedModels?.metadata?.length ? (
              <details>
                <summary className="cursor-pointer text-xs text-muted-foreground">
                  供应商返回的模型信息
                </summary>
                <ul className="mt-2 space-y-2 text-xs text-muted-foreground">
                  {fetchedModels.metadata.map((item) => (
                    <li key={`${item.connectionId}:${item.id}`}>
                      <span className="font-mono">{item.id}</span>
                      {item.inputTokenLimit
                        ? ` · 输入 ${item.inputTokenLimit.toLocaleString()} tokens`
                        : ""}
                      {item.outputTokenLimit
                        ? ` · 输出 ${item.outputTokenLimit.toLocaleString()} tokens`
                        : ""}
                      {item.thinking !== undefined
                        ? ` · ${item.thinking ? "支持思考" : "不支持思考"}`
                        : ""}
                      {item.supportedGenerationMethods?.length
                        ? ` · ${item.supportedGenerationMethods.join(", ")}`
                        : ""}
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
            {fetchError && (
              <p role="alert" className="text-sm text-destructive">
                {fetchError}
              </p>
            )}
          </section>
        </>
      )}
      {data.protocol === "image-search" && (
        <ImageSearchSettings
          value={data.imageSearchConfig}
          baseUrl={data.baseUrl}
          onChange={(imageSearchConfig, baseUrl) =>
            onChange({ ...data, imageSearchConfig, baseUrl })
          }
        />
      )}
      {data.protocol === "midjourney-proxy" && (
        <MidjourneySettings
          value={data.midjourneyConfig}
          onChange={(value) => set("midjourneyConfig", value)}
        />
      )}
      <ProviderProxyFields
        isNewConnection={mode === "create"}
        connection={{
          connectionId: data.connectionId,
          providerId: data.providerId,
          protocol: data.protocol,
          baseUrl: data.baseUrl,
          proxy: data.proxy,
          midjourneyConfig: data.midjourneyConfig,
          imageSearchConfig: data.imageSearchConfig,
          apiKey: data.apiKey,
        }}
        onChange={(proxy) => set("proxy", proxy)}
      />
      <div className="space-y-2">
        <Label htmlFor="base-url">基础 URL</Label>
        <Input
          id="base-url"
          type="url"
          required
          value={data.baseUrl}
          onChange={(event) => set("baseUrl", event.target.value)}
          placeholder="https://api.example.com/v1"
        />
      </div>
      <ProviderApiKeyField
        id="api-key"
        value={data.apiKey}
        keyPreview={keyPreview}
        clearPending={data.clearApiKey}
        replaceOnFocus
        onChange={(apiKey) => onChange({ ...data, apiKey, clearApiKey: false })}
        onClear={() => onChange({ ...data, apiKey: "", clearApiKey: true })}
        help={
          keyPreview
            ? "点击输入框可替换密钥，留空将保留已保存的密钥。"
            : "输入供应商 API 密钥。"
        }
      />
      <label
        htmlFor="connection-enabled"
        className="flex items-center gap-2 text-sm"
      >
        <Switch
          id="connection-enabled"
          aria-label="启用此连接"
          checked={data.enabled}
          onCheckedChange={(checked) => set("enabled", checked)}
        />
        启用此连接
      </label>
      {(error || saved) &&
        (error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : (
          <output className="text-sm text-emerald-700 dark:text-emerald-400">
            供应商设置 saved.
          </output>
        ))}
      <div className="flex gap-2">
        <Button
          type="submit"
          size="sm"
          disabled={
            saving ||
            fetchingModels ||
            (mode === "create" &&
              (!data.providerId.trim() || Boolean(providerIdError)))
          }
        >
          {saving ? "保存中…" : "保存"}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={saving}
          onClick={onCancel}
        >
          取消
        </Button>
      </div>
      {fetchedModels && (
        <ModelPicker
          models={fetchedModels.models}
          failures={fetchedModels.failures}
          existingModels={models}
          connectionId={data.connectionId}
          saveToForm={mode === "create"}
          onClose={() => setFetchedModels(null)}
          onSave={importModels}
        />
      )}
    </form>
  );
}

function protocolDescription(protocol: Protocol) {
  if (protocol === "image-search")
    return "为 Agent 搜索参考图片，支持多连接优先级与故障自动降级。";
  if (protocol === "midjourney-proxy")
    return "Midjourney Proxy 使用独立异步任务，支持默认及 Fast / Relax / Turbo 路径。";
  if (protocol === "responses") return "兼容 OpenAI Responses 的流式对话接口。";
  if (protocol === "chat-completions")
    return "兼容 OpenAI Chat Completions 的流式对话接口。";
  if (protocol === "openai-image") return "使用 OpenAI 格式的图片生成接口。";
  return "用于对话或图片生成的 Gemini 接口。";
}
