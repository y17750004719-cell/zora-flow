"use client";
import { SettingsBadge } from "@/components/settings/settings-primitives";
import { Button } from "@/components/ui/button";
import type { ProviderSettingsConnection } from "@/lib/provider-settings-api";
import { Check, Copy, Pencil, Plus, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import type { Protocol } from "./use-provider-settings";
export function ConnectionList({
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
          <h3
            aria-label={connectionId}
            className="min-w-0 truncate text-sm font-semibold"
          >
            {protocolDisplayTitle(connection.protocol)}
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
            模型
          </dt>
          <dd className="flex min-w-0 flex-wrap items-center gap-1.5">
            {models.length ? (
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
export function EmptyPanel({ onAdd }: { onAdd: () => void }) {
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
