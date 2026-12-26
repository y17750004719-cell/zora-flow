"use client";

import { parseModelListText } from "@/components/providers/parse-model-list";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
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
import { useEffect, useMemo, useRef, useState } from "react";
import type { ProviderFormData } from "./connection-form";

export type Protocol = ProviderSettingsConnection["protocol"];
export type ViewMode = "list" | "edit" | "create";
export const emptyForm: ProviderFormData = {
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

export function useProviderSettings({
  initialSelectedProviderId,
  onGlobalProxyChange,
}: {
  initialSelectedProviderId?: string;
  onGlobalProxyChange?: (enabled: boolean) => void;
} = {}) {
  const { confirm, dialog: confirmDialog } = useConfirmDialog();
  const { session } = useAuth();
  const token = session?.access_token;
  const [query, setQuery] = useState("");
  const searchInput = useRef<HTMLInputElement>(null);
  const normalizedQuery = query.trim().toLowerCase();
  const matchesQuery = (summary: { providerId: string; displayName: string }) =>
    [summary.providerId, summary.displayName].some((name) =>
      name.toLowerCase().includes(normalizedQuery),
    );
  const [allConnections, setConnections] = useState<
    ProviderSettingsConnection[]
  >([]);
  const connections = useMemo(
    () =>
      allConnections.filter(
        (connection) => connection.protocol !== "image-search",
      ),
    [allConnections],
  );
  const [builtinProviderIds, setBuiltinProviderIds] = useState<string[]>([]);
  const [selectedProviderId, setSelectedProviderId] = useState<string>(
    initialSelectedProviderId ?? DEEPSEEK_BUILTIN_KEY,
  );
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
        const first = providers.find(
          (connection) => connection.protocol !== "image-search",
        );
        setSelectedProviderId(
          initialSelectedProviderId ??
            (first?.isBuiltin
              ? (BUILTIN_PROVIDERS.find(
                  (provider) => provider.providerId === first.providerId,
                )?.key ?? DEEPSEEK_BUILTIN_KEY)
              : first
                ? customProviderKey(first.providerId)
                : DEEPSEEK_BUILTIN_KEY),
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
  }, [token, onGlobalProxyChange, initialSelectedProviderId]);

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
    const models = parseModelListText(formData.models);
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
      capabilities: formData.capabilities,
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
      const remainingCustomProviders = result.providers.filter(
        (item) => !item.isBuiltin && item.protocol !== "image-search",
      );
      const stillSelected = remainingCustomProviders.some(
        (item) => customProviderKey(item.providerId) === selectedProviderId,
      );
      if (!stillSelected) {
        const nextProvider = remainingCustomProviders[0];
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
  return {
    token,
    confirmDialog,
    query,
    setQuery,
    searchInput,
    normalizedQuery,
    visibleBuiltins,
    visibleCustom,
    noMatches,
    selectedProviderId,
    selectedAddon,
    selectedConnections,
    viewMode,
    formData,
    editingConnectionId,
    loading,
    saving,
    deleting,
    error,
    saved,
    customSummaries,
    builtinProviderIds,
    connections,
    setError,
    setSaved,
    setViewMode,
    selectProvider,
    startCreate,
    startEdit,
    saveForm,
    removeConnection,
    setFormData,
    setConnections,
  };
}
