"use client";
import {
  SettingsBadge,
  SettingsCard,
  SettingsRow,
} from "@/components/settings/settings-primitives";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useAuth } from "@/lib/auth-context";
import {
  fetchProviderSettings,
  updateGlobalProxy,
} from "@/lib/provider-settings-api";
import { useCallback, useEffect, useState } from "react";

type ProxyValue = {
  managed?: boolean;
  enabled: boolean;
  url?: string;
  hasAuth?: boolean;
  displayUrl?: string;
  envProxyLabel?: string;
};
export function ProxySection({
  onNavigateTab,
  onGlobalProxyChange,
}: {
  onNavigateTab?: (tab: "providers") => void;
  onGlobalProxyChange?: (enabled: boolean) => void;
} = {}) {
  const { session } = useAuth();
  const [value, setValue] = useState<ProxyValue>({ enabled: false });
  const [enabled, setEnabled] = useState(false);
  const [url, setUrl] = useState("");
  const [clearAuth, setClearAuth] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const load = useCallback(async () => {
    if (!session?.access_token) return;
    setLoading(true);
    setLoadFailed(false);
    setError(null);
    try {
      const result = await fetchProviderSettings(session.access_token);
      const next = {
        ...(result.globalProxy ?? { enabled: false }),
        envProxyLabel: result.envProxyLabel,
      } as ProxyValue;
      setValue(next);
      setEnabled(next.enabled);
      onGlobalProxyChange?.(next.enabled);
      setUrl(next.hasAuth ? "" : (next.url ?? ""));
      setClearAuth(false);
    } catch (err) {
      setLoadFailed(true);
      setError(err instanceof Error ? err.message : "网络代理设置加载失败。");
    } finally {
      setLoading(false);
    }
  }, [session?.access_token, onGlobalProxyChange]);
  useEffect(() => {
    load();
  }, [load]);
  async function save() {
    if (!session?.access_token) return;
    if (loading || loadFailed || busy) return;
    const address = url.trim();
    if (address) {
      try {
        const parsed = new URL(address);
        if (
          !["http:", "https:"].includes(parsed.protocol) ||
          parsed.pathname !== "/" ||
          parsed.search ||
          parsed.hash
        )
          throw new Error();
      } catch {
        setSaved(false);
        setError(
          "请输入有效的 HTTP 或 HTTPS 代理地址，地址不能包含路径、查询参数或片段。",
        );
        return;
      }
    }
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const result = await updateGlobalProxy(session.access_token, {
        enabled,
        ...(address ? { url: address } : {}),
        ...(clearAuth ? { clearAuth: true } : {}),
      });
      const next = result.globalProxy;
      setValue(next as ProxyValue);
      setEnabled(next.enabled);
      onGlobalProxyChange?.(next.enabled);
      setUrl(next.hasAuth ? "" : (next.url ?? ""));
      setSaved(true);
      setClearAuth(false);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "全局代理设置保存失败，请重试。",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="min-w-0">
      <div className="space-y-6">
        <SettingsCard
          className="divide-y divide-border/70"
          title="全局出站代理"
          headerAction={
            <SettingsBadge variant={value.enabled ? "success" : "neutral"}>
              {value.enabled ? "已启用" : "未启用"}
            </SettingsBadge>
          }
          description="代理策略为「跟随全局」的供应商连接将通过下方代理服务器转发请求。"
        >
          <SettingsRow
            title="启用全局代理"
            description="开启后，符合全局策略的供应商连接将使用代理。"
          >
            <Switch
              aria-label="启用全局代理"
              checked={enabled}
              onCheckedChange={setEnabled}
            />
          </SettingsRow>
          <SettingsRow
            title="全局代理地址"
            description="支持 http:// 与 https:// 协议，不含路径或查询参数。"
          >
            <Input
              aria-label="全局代理地址"
              className="w-full font-mono sm:w-80"
              value={url}
              onChange={(event) => setUrl(event.target.value)}
              placeholder={
                value.displayUrl ??
                (value.hasAuth
                  ? "http://***@127.0.0.1:7897"
                  : "http://127.0.0.1:7897")
              }
            />
          </SettingsRow>
          {value.hasAuth && (
            <SettingsRow
              title="清除已保存代理凭据"
              description="保存后移除当前代理中的鉴权凭据。"
            >
              <Switch
                aria-label="清除已保存代理凭据"
                checked={clearAuth}
                onCheckedChange={setClearAuth}
              />
            </SettingsRow>
          )}
          {value.envProxyLabel && !value.managed && (
            <p className="mx-5 mb-4 rounded-lg bg-info/10 px-3 py-2 text-xs text-info">
              检测到进程环境变量代理 {value.envProxyLabel}，保存后由此设置接管。
            </p>
          )}
          <div className="border-t border-border/70 bg-muted/20 px-5 py-3">
            <p className="mb-3 text-xs text-muted-foreground">
              访问 Zora 本地服务与素材始终强制直连。
            </p>
            <div className="flex items-center justify-between gap-3">
              <div>
                {error ? (
                  <p role="alert" className="text-xs text-destructive">
                    {error}
                  </p>
                ) : saved ? (
                  <output className="text-xs text-emerald-600">
                    全局代理设置已保存。
                  </output>
                ) : null}
              </div>
              {loadFailed && (
                <Button type="button" variant="outline" onClick={load}>
                  重试
                </Button>
              )}
              <Button
                type="button"
                disabled={loading || busy || loadFailed}
                onClick={save}
              >
                {busy ? "保存中…" : "保存代理设置"}
              </Button>
            </div>
          </div>
        </SettingsCard>
        <SettingsCard title="路由优先级与直连豁免">
          <SettingsRow
            title="本地服务与素材强制直连"
            description="访问 Zora 本地服务与本地素材始终强制直连，不受全局代理影响。"
          >
            <SettingsBadge>固定规则</SettingsBadge>
          </SettingsRow>
          <SettingsRow
            title="单连接独立覆盖"
            description="在供应商连接中为任意连接设置跟随全局、强制直连或单独代理。"
          >
            <Button
              variant="outline"
              size="sm"
              onClick={() => onNavigateTab?.("providers")}
            >
              前往供应商连接
            </Button>
          </SettingsRow>
        </SettingsCard>
        {loading && (
          <p className="text-xs text-muted-foreground">正在加载网络代理设置…</p>
        )}
      </div>
    </div>
  );
}
