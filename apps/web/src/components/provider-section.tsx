"use client";
import { IMAGE_SEARCH_ENGINE_LABELS } from "./providers/image-search-settings";

import { parseModelListText } from "@/components/providers/parse-model-list";

import { Check, Copy, Pencil, Plus, Trash2, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { SettingsBadge } from "@/components/settings/settings-primitives";
import { Button } from "@/components/ui/button";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { ProviderLogo } from "@/components/ui/motif/provider-logo";
import { useAuth } from "@/lib/auth-context";
import {
  type ProviderSettingsConnection,
  createProviderConnection,
  deleteProviderConnection,
  fetchProviderSettings,
  updateProviderSettings,
} from "@/lib/provider-settings-api";
import { providerAddons } from "@/providers/addons";
import {
  BUILTIN_PROVIDERS,
  DEEPSEEK_BUILTIN_KEY,
  customProviderKey,
} from "@/providers/builtin-providers";
import { DeepSeekSettingsForm } from "@/providers/deepseek/deepseek-settings-form";
import {
  ConnectionForm,
  type ProviderFormData,
} from "./providers/connection-form";
import { ProviderProxyFields } from "./providers/provider-proxy-fields";

type Protocol = ProviderSettingsConnection["protocol"];
type ViewMode = "list" | "edit" | "create";

const emptyForm: ProviderFormData = {
  connectionId: "",
  providerId: "",
  newProvider: true,
  protocol: "responses",
  baseUrl: "https://api.example.com/v1",
  apiKey: "",
  clearApiKey: false,
  capabilities: ["chat"],
  models: "",
  enabled: true,
};

export function ProviderSection({
  onGlobalProxyChange,
}: { onGlobalProxyChange?: (enabled: boolean) => void } = {}) {
  const [query, setQuery] = useState("");
  const searchInput = useRef<HTMLInputElement>(null);
  const normalizedQuery = query.trim().toLowerCase();
  const matchesQuery = (summary: { providerId: string; displayName: string }) =>
    [summary.providerId, summary.displayName].some((name) =>
      name.toLowerCase().includes(normalizedQuery),
    );
  const { confirm, dialog: confirmDialog } = useConfirmDialog();
  const { session } = useAuth();
  const token = session?.access_token;
  const [connections, setConnections] = useState<ProviderSettingsConnection[]>(
    [],
  );
  const [builtinProviderIds, setBuiltinProviderIds] = useState<string[]>([]);
  const [selectedProviderId, setSelectedProviderId] =
    useState<string>(DEEPSEEK_BUILTIN_KEY);
  const [viewMode, setViewMode] = useState<ViewMode>("list");
  const [editingConnectionId, setEditingConnectionId] = useState<string | null>(
    null,
  );
  const [formData, setFormData] = useState<ProviderFormData>(emptyForm);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const savingConnection = useRef(false);
  const deletingConnection = useRef(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const { builtinSummaries, customSummaries } = useMemo(() => {
    const builtins = BUILTIN_PROVIDERS.filter((definition) =>
      builtinProviderIds.includes(definition.providerId),
    ).map((definition) => {
      const items = connections.filter(
        (item) => item.isBuiltin && item.providerId === definition.providerId,
      );
      return {
        key: definition.key,
        providerId: definition.providerId,
        displayName: definition.displayName,
        connectionCount: items.length,
        hasAllKeys: items.some((connection) => connection.hasKey),
        enabled: items.some((connection) => connection.enabled),
        configured: items.length > 0,
      };
    });
    const grouped = new Map<string, ProviderSettingsConnection[]>();
    for (const connection of connections) {
      if (connection.isBuiltin) continue;
      const group = grouped.get(connection.providerId) ?? [];
      group.push(connection);
      grouped.set(connection.providerId, group);
    }
    const custom = [...grouped.entries()]
      .map(([providerId, items]) => ({
        key: customProviderKey(providerId),
        providerId,
        displayName: providerId,
        connectionCount: items.length,
        hasAllKeys: items.every((item) => item.hasKey),
      }))
      .sort((a, b) => a.providerId.localeCompare(b.providerId));
    return { builtinSummaries: builtins, customSummaries: custom };
  }, [connections, builtinProviderIds]);

  const visibleBuiltins = builtinSummaries.filter(matchesQuery);
  const visibleCustom = customSummaries.filter(matchesQuery);
  const noMatches =
    !loading &&
    !error &&
    normalizedQuery !== "" &&
    visibleBuiltins.length === 0 &&
    visibleCustom.length === 0;

  const selectedAddon = providerAddons.find(
    (addon) =>
      addon.builtin.key === selectedProviderId &&
      builtinProviderIds.includes(addon.builtin.providerId),
  );
  const selectedConnections = useMemo(() => {
    const builtin = BUILTIN_PROVIDERS.find(
      (provider) => provider.key === selectedProviderId,
    );
    if (builtin) {
      return connections.filter(
        (connection) =>
          connection.isBuiltin && connection.providerId === builtin.providerId,
      );
    }
    const providerId = selectedProviderId.replace(/^custom:/, "");
    return connections
      .filter(
        (connection) =>
          !connection.isBuiltin && connection.providerId === providerId,
      )
      .sort((a, b) => a.connectionId.localeCompare(b.connectionId));
  }, [connections, selectedProviderId]);

  useEffect(() => {
    if (!token) return;
    let current = true;
    fetchProviderSettings(token)
      .then(({ providers, builtinProviderIds, globalProxy }) => {
        if (!current) return;
        setConnections(providers);
        setBuiltinProviderIds(builtinProviderIds);
        onGlobalProxyChange?.(globalProxy?.enabled ?? false);
        const first = providers[0];
        setSelectedProviderId(
          first?.isBuiltin
            ? (BUILTIN_PROVIDERS.find(
                (provider) => provider.providerId === first.providerId,
              )?.key ?? DEEPSEEK_BUILTIN_KEY)
            : first
              ? customProviderKey(first.providerId)
              : DEEPSEEK_BUILTIN_KEY,
        );
        setError(null);
      })
      .catch((loadError) => {
        if (current)
          setError(
            loadError instanceof Error
              ? loadError.message
              : "无法加载供应商设置。",
          );
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
    };
  }, [token, onGlobalProxyChange]);

  function selectProvider(providerId: string) {
    setSelectedProviderId(providerId);
    setViewMode("list");
    setEditingConnectionId(null);
    setError(null);
    setSaved(false);
  }

  function startCreate(providerId?: string) {
    const first = connections.find(
      (connection) => connection.providerId === providerId,
    );
    setFormData({
      ...emptyForm,
      providerId: providerId ?? "",
      newProvider: providerId === undefined,
      connectionId: `conn-${crypto.randomUUID()}`,
      baseUrl: first?.baseUrl ?? emptyForm.baseUrl,
      capabilities: first?.capabilities ?? emptyForm.capabilities,
    });
    setEditingConnectionId(null);
    setViewMode("create");
    setError(null);
    setSaved(false);
  }

  function startEdit(connection: ProviderSettingsConnection) {
    setFormData({
      connectionId: connection.connectionId,
      providerId: connection.providerId,
      newProvider: false,
      protocol: connection.protocol,
      midjourneyConfig: connection.midjourneyConfig,
      imageSearchConfig: connection.imageSearchConfig,
      proxy: connection.proxy,
      baseUrl: connection.baseUrl,
      apiKey: "",
      clearApiKey: false,
      capabilities: connection.capabilities,
      models: connection.models.join(", "),
      modelRules: connection.modelRules ?? {},
      modelContexts: connection.modelContexts ?? {},
      enabled: connection.enabled,
    });
    setEditingConnectionId(connection.connectionId);
    setViewMode("edit");
    setError(null);
    setSaved(false);
  }

  async function saveForm(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!token || !formData.connectionId || savingConnection.current) return;
    if (viewMode === "create" && !formData.providerId.trim()) return;
    savingConnection.current = true;
    setSaving(true);
    setError(null);
    setSaved(false);
    const models =
      formData.protocol === "image-search"
        ? []
        : parseModelListText(formData.models);
    const patch = {
      connectionId: formData.connectionId,
      baseUrl: formData.baseUrl.trim(),
      protocol: formData.protocol,
      ...(formData.proxy ? { proxy: formData.proxy } : {}),
      ...(formData.protocol === "midjourney-proxy"
        ? {
            midjourneyConfig: formData.midjourneyConfig ?? {
              authMode: "bearer" as const,
              defaultSpeedMode: "default" as const,
            },
          }
        : {}),
      ...(formData.protocol === "image-search"
        ? {
            imageSearchConfig: formData.imageSearchConfig ?? {
              engine: "serper" as const,
              priority: 100,
              safeSearch: "moderate" as const,
            },
          }
        : {}),
      capabilities:
        formData.protocol === "image-search"
          ? ["search" as const]
          : formData.capabilities,
      models,
      modelRules: formData.modelRules ?? {},
      ...(formData.modelContexts
        ? { modelContexts: formData.modelContexts }
        : {}),
      enabled: formData.enabled,
      ...(formData.apiKey.trim() ? { apiKey: formData.apiKey.trim() } : {}),
    };
    try {
      const result =
        viewMode === "edit"
          ? await updateProviderSettings(token, [
              {
                ...patch,
                ...(formData.clearApiKey ? { clearApiKey: true } : {}),
              },
            ])
          : await createProviderConnection(token, {
              ...patch,
              providerId: formData.providerId.trim(),
              newProvider: formData.newProvider,
            });
      setConnections(result.providers);
      const savedConnection = result.providers.find(
        (item) => item.connectionId === patch.connectionId,
      );
      if (savedConnection)
        setSelectedProviderId(customProviderKey(savedConnection.providerId));
      setViewMode("list");
      setEditingConnectionId(null);
      setSaved(true);
    } catch (saveError) {
      setError(
        saveError instanceof Error ? saveError.message : "无法保存供应商设置。",
      );
    } finally {
      savingConnection.current = false;
      setSaving(false);
    }
  }

  async function removeConnection(connectionId: string) {
    if (!token || deletingConnection.current) return;
    deletingConnection.current = true;
    try {
      if (
        !(await confirm({
          title: "删除供应商连接",
          description: `确定删除「${connectionId}」吗？删除后该连接的本地配置将被移除。`,
          confirmLabel: "删除",
          destructive: true,
        }))
      )
        return;
      setDeleting(true);
      setError(null);
      const result = await deleteProviderConnection(token, connectionId);
      setConnections(result.providers);
      const stillSelected = result.providers.some(
        (item) =>
          !item.isBuiltin &&
          customProviderKey(item.providerId) === selectedProviderId,
      );
      if (!stillSelected) {
        const nextProvider = result.providers.find((item) => !item.isBuiltin);
        setSelectedProviderId(
          nextProvider
            ? customProviderKey(nextProvider.providerId)
            : DEEPSEEK_BUILTIN_KEY,
        );
      }
      setViewMode("list");
      setSaved(true);
    } catch (deleteError) {
      setError(
        deleteError instanceof Error ? deleteError.message : "无法删除连接。",
      );
    } finally {
      deletingConnection.current = false;
      setDeleting(false);
    }
  }

  return (
    <div className="min-h-[460px] overflow-hidden rounded-xl border border-border/80 bg-card shadow-subtle md:grid md:grid-cols-[228px_minmax(0,1fr)]">
      {confirmDialog}
      <aside className="min-w-0 border-b border-border/80 bg-sidebar p-3 md:border-r md:border-b-0">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-semibold">供应商</h2>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="添加供应商"
            title="添加供应商"
            onClick={() => startCreate()}
          >
            <Plus aria-hidden="true" />
          </Button>
        </div>
        <div className="relative mb-4">
          <Input
            ref={searchInput}
            type="search"
            autoComplete="off"
            name="provider-search"
            spellCheck={false}
            data-1p-ignore
            data-lpignore="true"
            aria-label="搜索供应商"
            placeholder="搜索供应商…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="pr-9 [&::-webkit-search-cancel-button]:appearance-none"
          />
          {query && (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="清空搜索"
              className="absolute top-1/2 right-0.5 -translate-y-1/2"
              onClick={() => {
                setQuery("");
                searchInput.current?.focus();
              }}
            >
              <X aria-hidden="true" />
            </Button>
          )}
        </div>
        {noMatches ? (
          <output className="block text-xs text-muted-foreground">
            未找到匹配的供应商
          </output>
        ) : (
          <>
            <div className="mb-4">
              <h3 className="mb-2 text-xs uppercase tracking-[0.16em] text-muted-foreground">
                内置供应商
              </h3>
              <div className="grid grid-cols-2 gap-1 md:grid-cols-1">
                {visibleBuiltins.map((summary) => (
                  <ProviderSidebarButton
                    key={summary.key}
                    summary={summary}
                    selected={selectedProviderId === summary.key}
                    onClick={() => selectProvider(summary.key)}
                  />
                ))}
              </div>
            </div>
            {customSummaries.length > 0 && (
              <div>
                <h3 className="mb-2 text-xs uppercase tracking-[0.16em] text-muted-foreground">
                  自定义供应商
                </h3>
                <div className="space-y-1">
                  {visibleCustom.map((summary) => (
                    <ProviderSidebarButton
                      key={summary.key}
                      summary={summary}
                      selected={selectedProviderId === summary.key}
                      onClick={() => selectProvider(summary.key)}
                    />
                  ))}
                </div>
              </div>
            )}
            {customSummaries.length === 0 && (
              <p className="text-xs text-muted-foreground">
                暂无自定义供应商。
              </p>
            )}
          </>
        )}
      </aside>

      <div className="@container min-w-0">
        {loading ? (
          <p className="p-5 text-sm text-muted-foreground">正在加载供应商…</p>
        ) : null}
        {error && (
          <p role="alert" className="px-5 py-2 text-sm text-destructive">
            {error}
          </p>
        )}
        {saved && viewMode === "list" && (
          <output className="block px-5 py-2 text-sm text-emerald-700 dark:text-emerald-400">
            供应商设置已保存。
          </output>
        )}
        {!loading &&
        viewMode === "list" &&
        selectedProviderId === DEEPSEEK_BUILTIN_KEY ? (
          <div className="p-5">
            <DeepSeekSettingsForm
              key={selectedConnections[0]?.connectionId ?? "deepseek-new"}
              connection={selectedConnections[0]}
              token={token}
              ProxyFields={ProviderProxyFields}
              onSave={async (values) => {
                if (!token) throw new Error("请先登录。");
                const result = await updateProviderSettings(token, [
                  {
                    providerId: "deepseek",
                    connectionId: "deepseek-official",
                    protocol: values.protocol,
                    baseUrl: "https://api.deepseek.com",
                    capabilities: ["chat"],
                    models: values.models,
                    enabled: values.enabled,
                    ...(values.proxy &&
                    (values.proxy.mode !== "inherit" ||
                      selectedConnections[0]?.proxy)
                      ? { proxy: values.proxy }
                      : {}),
                    webToolsEnabled: values.webToolsEnabled,
                    ...(values.apiKey ? { apiKey: values.apiKey } : {}),
                    ...(values.clearApiKey ? { clearApiKey: true } : {}),
                  },
                ]);
                setConnections(result.providers);
                setSaved(true);
                setError(null);
              }}
            />
          </div>
        ) : !loading && viewMode === "list" && selectedAddon ? (
          <div className="p-5">
            <selectedAddon.SettingsForm
              key={selectedAddon.manifest.id}
              connections={selectedConnections}
              token={token}
              onSave={async (values) => {
                if (!token) throw new Error("请先登录。");
                const result = await updateProviderSettings(token, values);
                setConnections(result.providers);
                setSaved(true);
                setError(null);
              }}
            />
          </div>
        ) : !loading && viewMode === "list" && selectedProviderId ? (
          <ConnectionList
            providerName={selectedProviderId.replace(/^custom:/, "")}
            connections={selectedConnections}
            onAdd={() =>
              startCreate(selectedProviderId.replace(/^custom:/, ""))
            }
            onEdit={startEdit}
            onDelete={removeConnection}
            deleting={deleting}
          />
        ) : !loading && viewMode === "list" ? (
          <EmptyPanel onAdd={() => startCreate()} />
        ) : !loading ? (
          <div className="p-5">
            <ConnectionForm
              key={formData.connectionId}
              mode={viewMode === "create" ? "create" : "edit"}
              token={token}
              data={formData}
              existingProviderIds={[
                ...customSummaries.map((summary) => summary.providerId),
              ]}
              reservedProviderIds={builtinProviderIds}
              editingConnectionId={editingConnectionId}
              keyPreview={
                connections.find(
                  (connection) =>
                    connection.connectionId === editingConnectionId,
                )?.keyPreview ?? ""
              }
              saving={saving}
              error={error}
              saved={saved}
              onChange={setFormData}
              onModelsSaved={setConnections}
              onSubmit={saveForm}
              onCancel={() => {
                setViewMode("list");
                setError(null);
              }}
            />
          </div>
        ) : null}
      </div>
    </div>
  );
}

function ConnectionList({
  providerName,
  connections,
  onAdd,
  onEdit,
  onDelete,
  deleting,
}: {
  providerName: string;
  connections: ProviderSettingsConnection[];
  onAdd: () => void;
  onEdit: (connection: ProviderSettingsConnection) => void;
  onDelete: (connectionId: string) => void;
  deleting: boolean;
}) {
  return (
    <section aria-label="连接">
      <div className="flex items-center justify-between gap-3 border-b border-border/70 px-5 py-3.5">
        <div className="min-w-0">
          <h2 className="truncate text-sm font-semibold">{providerName}</h2>
          <p className="text-xs text-muted-foreground">
            {connections.length} 个连接
          </p>
        </div>
        <Button type="button" size="sm" className="shrink-0" onClick={onAdd}>
          <Plus aria-hidden="true" />
          添加连接
        </Button>
      </div>
      <div className="divide-y divide-border/70">
        {connections.map((connection) => (
          <ConnectionRow
            key={connection.connectionId}
            connection={connection}
            onEdit={onEdit}
            onDelete={onDelete}
            deleting={deleting}
          />
        ))}
      </div>
    </section>
  );
}

function ConnectionRow({
  connection,
  onEdit,
  onDelete,
  deleting,
}: {
  connection: ProviderSettingsConnection;
  onEdit: (connection: ProviderSettingsConnection) => void;
  onDelete: (connectionId: string) => void;
  deleting: boolean;
}) {
  const { connectionId, models } = connection;
  const [expanded, setExpanded] = useState(false);
  const [copyFeedback, setCopyFeedback] = useState("");
  useEffect(() => {
    if (!copyFeedback) return;
    const timer = window.setTimeout(() => setCopyFeedback(""), 1600);
    return () => window.clearTimeout(timer);
  }, [copyFeedback]);

  async function copyId() {
    try {
      await navigator.clipboard.writeText(connectionId);
      setCopyFeedback("已复制");
    } catch {
      setCopyFeedback("复制失败");
    }
  }

  return (
    <article
      aria-label={`连接 ${connectionId}`}
      className="min-w-0 px-5 py-4 transition-colors hover:bg-muted/25"
    >
      <div className="flex flex-col gap-2 @2xl:flex-row @2xl:items-center @2xl:justify-between">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {connection.protocol === "image-search" && (
            <ProviderLogo
              provider={connection.imageSearchConfig?.engine}
              protocol={connection.protocol}
              inferFromProtocol
            />
          )}
          <h3
            aria-label={connectionId}
            className="min-w-0 truncate text-sm font-semibold"
          >
            {protocolDisplayTitle(connection.protocol)}
            {connection.protocol === "image-search"
              ? ` · ${
                  IMAGE_SEARCH_ENGINE_LABELS[
                    connection.imageSearchConfig?.engine ?? "serper"
                  ]
                }`
              : ""}
          </h3>
          <SettingsBadge variant="mono">{connection.protocol}</SettingsBadge>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            aria-label={`复制连接 ID ${connectionId}`}
            title={connectionId}
            className="font-mono text-muted-foreground"
            onClick={copyId}
          >
            {`#${connectionId.replace(/^conn-/, "").slice(0, 8)}`}
            <Copy aria-hidden="true" />
          </Button>
          <span
            aria-live="polite"
            className="text-xs text-muted-foreground empty:hidden"
          >
            {copyFeedback}
          </span>
        </div>
        <div className="flex min-w-0 shrink-0 items-center justify-end gap-1.5">
          <SettingsBadge variant={connection.hasKey ? "success" : "neutral"}>
            <span className="inline-flex items-center gap-1 font-mono">
              {connection.hasKey && (
                <Check aria-hidden="true" className="size-3" />
              )}
              {connection.hasKey ? connection.keyPreview : "未配置 API 密钥"}
            </span>
          </SettingsBadge>
          <Button
            type="button"
            size="xs"
            variant="outline"
            aria-label={`编辑连接 ${connectionId}`}
            onClick={() => onEdit(connection)}
          >
            <Pencil aria-hidden="true" /> 编辑
          </Button>
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            className="hover:bg-destructive/10 hover:text-destructive"
            aria-label={`删除连接 ${connectionId}`}
            title="删除"
            disabled={deleting}
            onClick={() => onDelete(connectionId)}
          >
            <Trash2 aria-hidden="true" />
          </Button>
        </div>
      </div>
      <dl className="mt-3 space-y-2 text-xs">
        <div className="flex min-w-0 items-baseline gap-3">
          <dt className="w-16 shrink-0 whitespace-nowrap text-muted-foreground">
            Base URL
          </dt>
          <dd className="min-w-0 truncate font-mono" title={connection.baseUrl}>
            {connection.baseUrl}
          </dd>
        </div>
        <div className="flex min-w-0 gap-3">
          <dt className="w-16 shrink-0 whitespace-nowrap py-0.5 text-muted-foreground">
            {connection.protocol === "image-search" ? "引擎与策略" : "模型"}
          </dt>
          <dd className="flex min-w-0 flex-wrap items-center gap-1.5">
            {connection.protocol === "image-search" ? (
              <>
                <SettingsBadge>
                  {
                    IMAGE_SEARCH_ENGINE_LABELS[
                      connection.imageSearchConfig?.engine ?? "serper"
                    ]
                  }
                </SettingsBadge>
                <SettingsBadge>
                  优先级 {connection.imageSearchConfig?.priority ?? 100}
                </SettingsBadge>
                <SettingsBadge>
                  SafeSearch ·{" "}
                  {connection.imageSearchConfig?.safeSearch ?? "moderate"}
                </SettingsBadge>
              </>
            ) : models.length ? (
              models.slice(0, expanded ? undefined : 5).map((model) => (
                <span
                  key={model}
                  className="max-w-full break-all rounded-md border border-border/70 bg-muted/40 px-2 py-0.5 font-mono text-[11px]"
                >
                  {model}
                </span>
              ))
            ) : (
              <span className="text-muted-foreground">暂未配置模型</span>
            )}
            {models.length > 5 && (
              <Button
                type="button"
                size="xs"
                variant="outline"
                className="border-dashed text-muted-foreground"
                aria-expanded={expanded}
                onClick={() => setExpanded(!expanded)}
              >
                {expanded ? "收起" : `+${models.length - 5} 个模型`}
              </Button>
            )}
          </dd>
        </div>
      </dl>
    </article>
  );
}

function ProviderSidebarButton({
  summary,
  selected,
  onClick,
}: {
  summary: {
    key: string;
    providerId: string;
    displayName: string;
    connectionCount: number;
    hasAllKeys: boolean;
    enabled?: boolean;
    configured?: boolean;
  };
  selected: boolean;
  onClick: () => void;
}) {
  const builtin = summary.configured !== undefined;
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onClick}
      className={`relative flex min-h-14 w-full items-center gap-2 rounded-lg border px-3 py-2 text-left transition-colors ${selected ? "border-transparent bg-foreground/[0.06] text-foreground dark:bg-white/[0.08]" : "border-transparent text-muted-foreground hover:border-border hover:bg-muted hover:text-foreground"}`}
    >
      {selected && (
        <span
          aria-hidden="true"
          className="absolute inset-y-2 left-0 w-[2.5px] rounded-full bg-primary"
        />
      )}
      <ProviderLogo provider={summary.providerId} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">
          {summary.displayName}
        </span>
        {builtin ? (
          <span className="block text-xs">
            {!summary.configured || !summary.hasAllKeys
              ? "未配置"
              : summary.enabled
                ? "已启用"
                : "已停用"}
          </span>
        ) : (
          <>
            <span className="block text-xs">
              {summary.connectionCount} 个连接
            </span>
          </>
        )}
      </span>
      <span
        aria-hidden="true"
        className={
          summary.hasAllKeys && summary.enabled !== false
            ? "size-1.5 shrink-0 rounded-full bg-emerald-500"
            : "size-1.5 shrink-0 rounded-full bg-muted-foreground/40"
        }
      />
    </button>
  );
}

function EmptyPanel({ onAdd }: { onAdd: () => void }) {
  return (
    <div className="flex min-h-56 flex-col items-center justify-center rounded-xl border border-dashed border-border p-8 text-center">
      <p className="font-medium">尚未选择供应商</p>
      <p className="mt-1 text-sm text-muted-foreground">
        创建第一个连接后即可开始路由模型请求。
      </p>
      <Button type="button" className="mt-4" size="sm" onClick={onAdd}>
        <Plus aria-hidden="true" />
        添加供应商
      </Button>
    </div>
  );
}

function protocolDisplayTitle(protocol: Protocol | undefined) {
  if (protocol === "image-search") return "图片搜索";
  if (protocol === "midjourney-proxy") return "Midjourney 代理";
  if (protocol === "openai-image") return "OpenAI 图像接口";
  if (protocol === "openai-video") return "OpenAI 视频接口";
  if (protocol === "gemini") return "Gemini 接口";
  if (protocol === "responses") return "对话接口（Responses）";
  if (protocol === "chat-completions") return "对话接口（Chat Completions）";
  return "自定义连接";
}
