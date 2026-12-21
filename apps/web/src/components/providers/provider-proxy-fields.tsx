"use client";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SegmentedPlatePicker } from "@/components/ui/motif/resolution-picker";
import { Switch } from "@/components/ui/switch";
import { useAuth } from "@/lib/auth-context";
import {
  type ProviderConnectionTestResult,
  type ProviderSettingsConnection,
  testProviderConnection,
} from "@/lib/provider-settings-api";
import { useEffect, useState } from "react";

type ProxyValue = {
  mode: "inherit" | "direct" | "custom";
  url?: string | undefined;
  hasAuth?: boolean | undefined;
  displayUrl?: string | undefined;
  clearAuth?: boolean | undefined;
};
type ProxyConnection = {
  connectionId: string;
  providerId: string;
  protocol: string;
  baseUrl: string;
  imageSearchConfig?: ProviderSettingsConnection["imageSearchConfig"];
  midjourneyConfig?: ProviderSettingsConnection["midjourneyConfig"];
  proxy?: ProxyValue | undefined;
  apiKey?: string | undefined;
};

export function ProviderProxyFields({
  connection,
  onChange,
  isNewConnection = false,
}: {
  connection: ProxyConnection;
  isNewConnection?: boolean;
  onChange(proxy: ProxyValue): void;
}) {
  const { session } = useAuth();
  const [draft, setDraft] = useState(connection.proxy?.url ?? "");
  const [result, setResult] = useState<ProviderConnectionTestResult>();
  const [busy, setBusy] = useState(false);
  const mode = connection.proxy?.mode ?? "inherit";
  useEffect(
    () => setDraft(connection.proxy?.url ?? ""),
    [connection.proxy?.url],
  );
  return (
    <fieldset className="space-y-2 rounded-lg border p-3">
      <legend>出站代理</legend>
      <SegmentedPlatePicker
        aria-label="代理策略"
        size="sm"
        value={mode}
        options={[
          { value: "inherit", label: "跟随全局" },
          { value: "direct", label: "强制直连" },
          { value: "custom", label: "单独代理" },
        ]}
        onChange={(mode) => onChange({ ...connection.proxy, mode })}
      />
      {mode === "custom" && (
        <>
          <Input
            aria-label="单独代理地址"
            value={draft}
            placeholder={
              connection.proxy?.displayUrl ?? "http://127.0.0.1:7897"
            }
            onChange={(event) => {
              const url = event.target.value;
              setDraft(url);
              onChange({ mode: "custom", url });
            }}
          />
          {connection.proxy?.hasAuth && (
            <div>
              <Switch
                aria-label="清除已保存代理凭据"
                checked={connection.proxy.clearAuth ?? false}
                onCheckedChange={(checked) =>
                  onChange({
                    ...(connection.proxy ?? { mode: "custom" }),
                    clearAuth: checked,
                  })
                }
              />
              清除已保存代理凭据
            </div>
          )}
        </>
      )}
      <Button
        type="button"
        variant="outline"
        disabled={!session?.access_token || busy}
        onClick={async () => {
          if (!session?.access_token) return;
          setBusy(true);
          setResult(undefined);
          try {
            setResult(
              await testProviderConnection(session.access_token, {
                connectionId: connection.connectionId,
                providerId: connection.providerId,
                newProvider: isNewConnection,
                protocol: connection.protocol,
                baseUrl: connection.baseUrl,
                ...(connection.protocol === "image-search" &&
                connection.imageSearchConfig
                  ? { imageSearchConfig: connection.imageSearchConfig }
                  : {}),
                ...(connection.midjourneyConfig
                  ? { midjourneyConfig: connection.midjourneyConfig }
                  : {}),
                ...(connection.apiKey ? { apiKey: connection.apiKey } : {}),
                proxy: {
                  mode,
                  ...(draft ? { url: draft } : {}),
                  ...(connection.proxy?.clearAuth ? { clearAuth: true } : {}),
                },
              }),
            );
          } catch (error) {
            setResult({
              ok: false,
              category: "network_error",
              proxySource: "global_disabled_direct",
              effectiveProxyLabel: "",
              latencyMs: 0,
              message:
                error instanceof Error ? error.message : "连接诊断失败。",
            });
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? "测试中…" : "测试连接"}
      </Button>
      {result && (
        <output aria-live="polite" className="block text-sm">
          {result.message} {result.effectiveProxyLabel}{" "}
          <span translate="no" className="notranslate tabular-nums">
            {result.latencyMs} ms
          </span>
        </output>
      )}
    </fieldset>
  );
}
