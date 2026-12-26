"use client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ProviderLogo } from "@/components/ui/motif/provider-logo";
import { Plus, X } from "lucide-react";
import type { useProviderSettings } from "./use-provider-settings";
type ProviderSummary = {
  key: string;
  providerId: string;
  displayName: string;
  connectionCount: number;
  hasAllKeys: boolean;
  enabled?: boolean;
  configured?: boolean;
};
type ProviderSettingsState = ReturnType<typeof useProviderSettings>;

export function ProviderSidebar({
  state,
  onAdd,
}: { state: ProviderSettingsState; onAdd: () => void }) {
  const {
    query,
    setQuery,
    searchInput,
    noMatches,
    visibleBuiltins,
    visibleCustom,
    customSummaries,
    selectedProviderId,
    selectProvider,
  } = state;
  return (
    <aside className="min-w-0 border-b border-border/80 bg-sidebar p-3 md:border-r md:border-b-0">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-sm font-semibold">供应商</h2>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="添加供应商"
          title="添加供应商"
          onClick={onAdd}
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
              {visibleBuiltins.map((summary: ProviderSummary) => (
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
                {visibleCustom.map((summary: ProviderSummary) => (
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
            <p className="text-xs text-muted-foreground">暂无自定义供应商。</p>
          )}
        </>
      )}
    </aside>
  );
}
function ProviderSidebarButton({
  summary,
  selected,
  onClick,
}: { summary: ProviderSummary; selected: boolean; onClick: () => void }) {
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
        <span className="block text-xs">
          {builtin
            ? !summary.configured || !summary.hasAllKeys
              ? "未配置"
              : summary.enabled
                ? "已启用"
                : "已停用"
            : `${summary.connectionCount} 个连接`}
        </span>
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
