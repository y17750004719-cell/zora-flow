"use client";

import { updateProviderSettings } from "@/lib/provider-settings-api";
import { DEEPSEEK_BUILTIN_KEY } from "@/providers/builtin-providers";
import { DeepSeekSettingsForm } from "@/providers/deepseek/deepseek-settings-form";
import { ConnectionForm } from "./providers/connection-form";
import { ConnectionList, EmptyPanel } from "./providers/connection-list";
import { ProviderProxyFields } from "./providers/provider-proxy-fields";
import { ProviderSidebar } from "./providers/provider-sidebar";
import { useProviderSettings } from "./providers/use-provider-settings";

export function ProviderSection({
  initialSelectedProviderId,
  onGlobalProxyChange,
}: {
  initialSelectedProviderId?: string;
  onGlobalProxyChange?: (enabled: boolean) => void;
} = {}) {
  const state = useProviderSettings({
    ...(initialSelectedProviderId !== undefined
      ? { initialSelectedProviderId }
      : {}),
    ...(onGlobalProxyChange ? { onGlobalProxyChange } : {}),
  });
  const {
    token,
    confirmDialog,
    selectedProviderId,
    selectedConnections,
    selectedAddon,
    viewMode,
    formData,
    editingConnectionId,
    customSummaries,
    builtinProviderIds,
    saving,
    deleting,
    error,
    saved,
    loading,
    setConnections,
    setFormData,
    saveForm,
    startCreate,
    startEdit,
    removeConnection,
    setError,
    setSaved,
    setViewMode,
  } = state;
  return (
    <div className="min-h-[460px] overflow-hidden rounded-xl border border-border/80 bg-card shadow-subtle md:grid md:grid-cols-[228px_minmax(0,1fr)]">
      {confirmDialog}
      <ProviderSidebar state={state} onAdd={() => startCreate()} />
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
              existingProviderIds={customSummaries.map(
                (summary) => summary.providerId,
              )}
              reservedProviderIds={builtinProviderIds}
              editingConnectionId={editingConnectionId}
              keyPreview={
                state.connections.find(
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
