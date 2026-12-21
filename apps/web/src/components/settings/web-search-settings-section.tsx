"use client";

import {
  IMAGE_SEARCH_PRIORITIES,
  IMAGE_SEARCH_SAFE_SEARCH,
  IMAGE_SEARCH_SOURCES,
} from "@/components/providers/image-search-settings";
import { Button, buttonVariants } from "@/components/ui/button";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SegmentedPlatePicker } from "@/components/ui/motif/resolution-picker";
import { Switch } from "@/components/ui/switch";
import { useAuth } from "@/lib/auth-context";
import {
  type ProviderSettingsConnection,
  createProviderConnection,
  deleteProviderConnection,
  fetchProviderSettings,
  testProviderConnection,
  updateProviderSettings,
} from "@/lib/provider-settings-api";
import { cn } from "@/lib/utils";
import {
  IMAGE_SEARCH_DEFAULT_BASE_URLS,
  IMAGE_SEARCH_ENGINES,
  type ImageSearchConnectionConfig,
  type ImageSearchEngine,
  type ProviderProxyConfig,
} from "@zora/shared";
import { ArrowUpRight, Eye, EyeOff } from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import {
  SettingsBadge,
  SettingsCard,
  SettingsRow,
} from "./settings-primitives";

export function WebSearchSettingsSection({
  onOpenDeepSeek,
  onGlobalProxyChange,
}: {
  onOpenDeepSeek: () => void;
  onGlobalProxyChange?: (enabled: boolean) => void;
}) {
  const { session } = useAuth();
  const token = session?.access_token;
  const [providers, setProviders] = useState<ProviderSettingsConnection[]>();
  const [error, setError] = useState("");
  const [engine, setEngine] = useState<ImageSearchEngine>("serper");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!token) return;
    let current = true;
    fetchProviderSettings(token)
      .then(({ providers, globalProxy }) => {
        if (!current) return;
        setProviders(providers);
        onGlobalProxyChange?.(globalProxy?.enabled ?? false);
      })
      .catch(() => {
        if (current) setError("无法加载联网搜索设置，请刷新重试。");
      });
    return () => {
      current = false;
    };
  }, [token, onGlobalProxyChange]);

  const imageConnections = (providers ?? [])
    .filter(({ protocol }) => protocol === "image-search")
    .sort(
      (a, b) =>
        Number(b.enabled) - Number(a.enabled) ||
        (a.imageSearchConfig?.priority ?? 100) -
          (b.imageSearchConfig?.priority ?? 100),
    );
  const connectionFor = (id: ImageSearchEngine) =>
    imageConnections.find(
      ({ imageSearchConfig }) => imageSearchConfig?.engine === id,
    );
  const connection = connectionFor(engine);
  const enabledCount = IMAGE_SEARCH_ENGINES.filter(
    (id) => connectionFor(id)?.enabled,
  ).length;
  const deepSeek = providers?.find(
    ({ providerId, isBuiltin }) => providerId === "deepseek" && isBuiltin,
  );
  const deepSeekStatus = !providers
    ? "状态暂不可用"
    : deepSeek?.hasKey && deepSeek.webToolsEnabled
      ? "已开启网页搜索"
      : deepSeek?.hasKey
        ? "已配置密钥未开启搜索"
        : "未配置";

  return (
    <div className="space-y-5">
      <SettingsCard
        title="图片搜索源"
        headerAction={
          <SettingsBadge>
            {enabledCount} / {IMAGE_SEARCH_ENGINES.length} 已启用
          </SettingsBadge>
        }
      >
        <div className="grid md:grid-cols-[15rem_minmax(0,1fr)]">
          <fieldset
            aria-label="图片搜索源"
            className="space-y-1 border-b border-border/70 bg-muted/25 p-3 md:border-r md:border-b-0"
          >
            {IMAGE_SEARCH_ENGINES.map((id) => {
              const source = IMAGE_SEARCH_SOURCES[id];
              const enabled = connectionFor(id)?.enabled ?? false;
              return (
                <button
                  key={id}
                  type="button"
                  disabled={busy}
                  aria-pressed={engine === id}
                  onClick={() => setEngine(id)}
                  className={cn(
                    "flex w-full items-center gap-2.5 rounded-lg border border-transparent px-2.5 py-3 text-left focus-visible:outline-2 focus-visible:outline-ring",
                    engine === id
                      ? "border-border/80 bg-card shadow-subtle"
                      : "hover:bg-muted",
                  )}
                >
                  <span
                    aria-hidden="true"
                    className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted text-xs font-semibold"
                  >
                    {source.mark}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-1 text-sm font-medium">
                      {source.name}
                      {id === "serper" && (
                        <SettingsBadge variant="success">推荐</SettingsBadge>
                      )}
                    </span>
                    <span className="block text-xs text-muted-foreground">
                      {source.quota}
                    </span>
                  </span>
                  <span
                    role="img"
                    aria-label={enabled ? "已启用" : "未启用"}
                    className={cn(
                      "size-2 shrink-0 rounded-full",
                      enabled ? "bg-emerald-500" : "bg-muted-foreground/40",
                    )}
                  />
                </button>
              );
            })}
          </fieldset>
          {providers && token ? (
            <ImageSearchSourceForm
              key={`${engine}:${connection?.connectionId ?? ""}`}
              token={token}
              engine={engine}
              connection={connection}
              onProvidersChange={setProviders}
              onBusyChange={setBusy}
            />
          ) : (
            <p
              role={error ? "alert" : "status"}
              className="p-5 text-sm text-muted-foreground"
            >
              {error || "正在加载联网搜索设置…"}
            </p>
          )}
        </div>
      </SettingsCard>
      <SettingsCard
        title="网页搜索与链接抓图"
        className="divide-y divide-border/70"
      >
        <SettingsRow
          title="网页链接抓图（link_preview）"
          description="在聊天中粘贴链接可自动抓图预览，并将图片加入画布。"
        >
          <SettingsBadge variant="success">免密钥 · 已默认启用</SettingsBadge>
        </SettingsRow>
        <SettingsRow
          title="DeepSeek 网页搜索（web_search / web_fetch）"
          description="让 Agent 检索网页并读取网页内容。"
        >
          <div className="flex flex-wrap items-center gap-2">
            <SettingsBadge
              variant={
                deepSeekStatus === "已开启网页搜索" ? "success" : "neutral"
              }
            >
              {deepSeekStatus}
            </SettingsBadge>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={onOpenDeepSeek}
            >
              前往 DeepSeek 配置 <span aria-hidden="true">→</span>
            </Button>
          </div>
        </SettingsRow>
      </SettingsCard>
    </div>
  );
}

function ImageSearchSourceForm({
  token,
  engine,
  connection,
  onProvidersChange,
  onBusyChange,
}: {
  token: string;
  engine: ImageSearchEngine;
  connection: ProviderSettingsConnection | undefined;
  onProvidersChange: (providers: ProviderSettingsConnection[]) => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const source = IMAGE_SEARCH_SOURCES[engine];
  const defaultBaseUrl = IMAGE_SEARCH_DEFAULT_BASE_URLS[engine];
  const [baseUrl, setBaseUrl] = useState(connection?.baseUrl ?? defaultBaseUrl);
  const [config, setConfig] = useState<ImageSearchConnectionConfig>(
    connection?.imageSearchConfig ?? {
      engine,
      priority: 100,
      safeSearch: "moderate",
    },
  );
  const [proxy, setProxy] = useState<ProviderProxyConfig>(
    connection?.proxy ?? { mode: "inherit" },
  );
  const [enabled, setEnabled] = useState(connection?.enabled ?? true);
  const [apiKey, setApiKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [busy, setBusy] = useState(false);
  const operation = useRef(false);
  const [feedback, setFeedback] = useState<{
    message: string;
    error?: boolean;
  }>();
  const { confirm, dialog } = useConfirmDialog();
  const { mode, url } = proxy;
  const priority = String(config.priority);
  const needsKey = !connection?.hasKey || baseUrl.trim() !== connection.baseUrl;
  const credentials = {
    connectionId: connection?.connectionId ?? engine,
    baseUrl: baseUrl.trim(),
    protocol: "image-search",
    imageSearchConfig: config,
    proxy: { mode, ...(mode === "custom" && url ? { url: url.trim() } : {}) },
    ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
  };
  const providerId = connection?.providerId ?? "image-search";

  async function run(action: () => Promise<void>, failure: string) {
    if (operation.current) return;
    operation.current = true;
    onBusyChange(true);
    setBusy(true);
    setFeedback(undefined);
    try {
      await action();
    } catch (error) {
      setFeedback({
        error: true,
        message: error instanceof Error ? error.message : failure,
      });
    } finally {
      operation.current = false;
      setBusy(false);
      onBusyChange(false);
    }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void run(async () => {
      const patch = { ...credentials, enabled };
      const result = connection
        ? await updateProviderSettings(token, [patch])
        : await createProviderConnection(token, {
            ...patch,
            providerId,
            capabilities: ["search"],
            models: [],
          });
      setApiKey("");
      setShowKey(false);
      setFeedback({ message: "配置已保存。" });
      onProvidersChange(result.providers);
    }, "无法保存配置。");
  }

  return (
    <form className="min-w-0" onSubmit={save}>
      <fieldset disabled={busy} className="min-w-0 divide-y divide-border/70">
        <div className="flex flex-wrap items-start justify-between gap-3 px-5 py-4">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-base font-semibold">{source.name}</h3>
              <a
                href={source.url}
                target="_blank"
                rel="noopener noreferrer"
                className={buttonVariants({ variant: "outline", size: "sm" })}
              >
                {source.signup}
                <ArrowUpRight aria-hidden="true" />
              </a>
            </div>
            <p className="mt-1.5 text-xs text-muted-foreground">
              {source.description}
            </p>
          </div>
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <Label htmlFor="image-search-enabled">启用</Label>
            <Switch
              id="image-search-enabled"
              size="sm"
              checked={Boolean(connection && enabled)}
              disabled={!connection}
              onCheckedChange={setEnabled}
            />
            {!connection ? (
              <span>首次保存后启用</span>
            ) : enabled !== connection.enabled ? (
              <span>保存后生效</span>
            ) : null}
          </div>
        </div>

        <div className="space-y-2 px-5 py-3">
          <div className="flex items-center gap-2">
            <Label htmlFor="image-search-api-key">API 密钥</Label>
            {connection?.hasKey && (
              <SettingsBadge variant="success">已保存</SettingsBadge>
            )}
          </div>
          <div className="flex gap-2">
            <Input
              id="image-search-api-key"
              type={showKey ? "text" : "password"}
              autoComplete="new-password"
              data-1p-ignore
              data-lpignore="true"
              spellCheck={false}
              value={apiKey}
              onChange={(event) => setApiKey(event.target.value)}
              placeholder={connection?.keyPreview || "输入 API 密钥"}
            />
            <Button
              type="button"
              variant="outline"
              size="icon"
              aria-label={showKey ? "隐藏 API 密钥" : "显示 API 密钥"}
              onClick={() => setShowKey(!showKey)}
            >
              {showKey ? <EyeOff /> : <Eye />}
            </Button>
          </div>
          {connection?.hasKey && needsKey && (
            <p className="text-xs text-muted-foreground">
              修改 Base URL 后，请重新输入 API 密钥。
            </p>
          )}
        </div>

        <div>
          <SettingsRow title="出站代理" className="py-2.5">
            <SegmentedPlatePicker
              aria-label="出站代理"
              size="sm"
              value={mode}
              options={[
                { value: "inherit", label: "跟随全局" },
                { value: "direct", label: "强制直连" },
                { value: "custom", label: "单独代理" },
              ]}
              onChange={(mode) => setProxy({ ...proxy, mode })}
            />
          </SettingsRow>
          {mode === "custom" && (
            <div className="px-5 pb-3">
              <Input
                aria-label="单独代理地址"
                placeholder="http://127.0.0.1:7897"
                value={url ?? ""}
                onChange={(event) =>
                  setProxy({ ...proxy, url: event.target.value })
                }
              />
            </div>
          )}
        </div>

        <SettingsRow
          title="调用优先级"
          description="多家启用时，遇到 402、429 或超时会自动切换下一家。"
          className="py-2.5"
        >
          <SegmentedPlatePicker
            aria-label="调用优先级"
            size="sm"
            value={priority}
            options={
              IMAGE_SEARCH_PRIORITIES.some(({ value }) => value === priority)
                ? IMAGE_SEARCH_PRIORITIES
                : [
                    ...IMAGE_SEARCH_PRIORITIES,
                    { value: priority, label: priority },
                  ]
            }
            onChange={(value) =>
              setConfig({ ...config, priority: Number(value) })
            }
          />
        </SettingsRow>

        <SettingsRow title="SafeSearch 过滤" className="py-2.5">
          <SegmentedPlatePicker
            aria-label="SafeSearch 过滤"
            size="sm"
            value={config.safeSearch}
            options={IMAGE_SEARCH_SAFE_SEARCH}
            onChange={(safeSearch) => setConfig({ ...config, safeSearch })}
          />
        </SettingsRow>

        <details className="px-5 py-3">
          <summary className="cursor-pointer text-sm font-medium focus-visible:outline-2 focus-visible:outline-ring">
            高级设置（自定义 Base URL）
          </summary>
          <div className="mt-3 flex gap-2">
            <Input
              aria-label="基础 URL"
              type="url"
              value={baseUrl}
              onChange={(event) => setBaseUrl(event.target.value)}
            />
            <Button
              type="button"
              variant="outline"
              onClick={() => setBaseUrl(defaultBaseUrl)}
            >
              恢复默认
            </Button>
          </div>
        </details>

        <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3">
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={
                (needsKey && !apiKey.trim()) ||
                (mode === "custom" && !url?.trim())
              }
              onClick={() =>
                void run(async () => {
                  const result = await testProviderConnection(token, {
                    ...credentials,
                    providerId,
                    newProvider: !connection,
                  });
                  setFeedback({
                    message: `${result.ok ? "连接成功" : "连接失败"} · ${result.latencyMs} ms · ${result.message}`,
                    error: !result.ok,
                  });
                }, "连接测试失败。")
              }
            >
              测试连接
            </Button>
            {connection && (
              <Button
                type="button"
                variant="ghost"
                className="text-destructive"
                onClick={() =>
                  void run(async () => {
                    if (
                      !(await confirm({
                        title: "清除搜索配置",
                        description: `确定清除 ${source.name} 的配置和已保存的密钥吗？`,
                        confirmLabel: "清除",
                        destructive: true,
                      }))
                    )
                      return;
                    const result = await deleteProviderConnection(
                      token,
                      connection.connectionId,
                    );
                    onProvidersChange(result.providers);
                  }, "无法清除配置。")
                }
              >
                清除配置
              </Button>
            )}
          </div>
          <Button
            type="submit"
            disabled={
              !baseUrl.trim() ||
              (needsKey && !apiKey.trim()) ||
              (mode === "custom" && !url?.trim())
            }
          >
            保存
          </Button>
          {feedback && (
            <p
              role={feedback.error ? "alert" : "status"}
              className={cn(
                "w-full break-words text-xs",
                feedback.error ? "text-destructive" : "text-muted-foreground",
              )}
            >
              {feedback.message}
            </p>
          )}
        </div>
      </fieldset>
      {dialog}
    </form>
  );
}
