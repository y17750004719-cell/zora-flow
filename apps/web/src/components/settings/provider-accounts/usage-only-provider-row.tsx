// Adapted from stablyai/orca (src/renderer/src/components/settings/accounts/usage/DeepSeekAccountsSection.tsx @ d79403de), MIT License, Copyright (c) 2026 Lovecast Inc.
"use client";
import { DropdownSelect } from "@/components/ui/dropdown-select";
import {
  configureUsageProvider,
  refreshUsageProvider,
} from "@/lib/provider-accounts-api";
import type { UsageProviderSnapshot } from "@zora/shared";
import { ChevronDown, ChevronUp } from "lucide-react";
import { useEffect, useState } from "react";
import { UsageBar } from "./account-usage-bars";
import { ProviderIcon } from "./provider-icon";

export function UsageOnlyProviderRow({
  item,
  token,
  onRefresh,
}: { item: UsageProviderSnapshot; token: string; onRefresh: () => void }) {
  const [open, setOpen] = useState(false);
  const [secret, setSecret] = useState("");
  const [region, setRegion] = useState<"cn" | "overseas">(item.region ?? "cn");
  useEffect(() => setRegion(item.region ?? "cn"), [item.region]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const perform = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError("");
    try {
      await action();
      setSecret("");
      onRefresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "操作失败。");
    } finally {
      setBusy(false);
    }
  };
  const configurable = !["copilot"].includes(item.providerId);
  return (
    <div className="border-b">
      <button
        type="button"
        className="flex min-h-16 w-full items-center justify-between gap-3 px-5 text-left"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <span className="flex items-center gap-2 font-medium">
          <ProviderIcon id={item.providerId} />
          {item.displayName}
        </span>
        <span className="flex items-center gap-2 text-muted-foreground">
          {item.balances
            ?.map((balance) => `${balance.currency} ${balance.totalBalance}`)
            .join(" · ") ||
            item.message ||
            (item.status === "available" ? "已连接" : "未配置")}{" "}
          {open ? (
            <ChevronUp className="size-4" />
          ) : (
            <ChevronDown className="size-4" />
          )}
        </span>
      </button>
      {open && (
        <div className="space-y-3 px-5 pb-4 text-xs">
          {Object.entries(item.windows ?? {}).map(
            ([name, window]) =>
              window && <UsageBar key={name} label={name} window={window} />,
          )}
          {item.buckets?.map((window) => (
            <UsageBar key={window.name} label={window.name} window={window} />
          ))}
          <button
            type="button"
            className="rounded border px-2 py-1"
            disabled={busy}
            onClick={() =>
              void perform(() => refreshUsageProvider(token, item.providerId))
            }
          >
            刷新用量
          </button>
          {configurable && (
            <form
              className="flex flex-wrap gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                if (!secret) return;
                void perform(() =>
                  configureUsageProvider(token, item.providerId, {
                    enabled: true,
                    connectionMode: "dedicated-key",
                    secret,
                    ...(["zcode", "minimax"].includes(item.providerId)
                      ? { region }
                      : {}),
                  }),
                );
              }}
            >
              {["zcode", "minimax"].includes(item.providerId) && (
                <DropdownSelect
                  label="地区"
                  value={region}
                  options={[
                    { value: "cn", label: "国内" },
                    { value: "overseas", label: "国际" },
                  ]}
                  onValueChange={(next) => {
                    setRegion(next);
                    if (item.status !== "not-configured")
                      void perform(() =>
                        configureUsageProvider(token, item.providerId, {
                          enabled: true,
                          connectionMode: "dedicated-key",
                          region: next,
                        }),
                      );
                  }}
                />
              )}
              <input
                type="password"
                aria-label={`${item.displayName} 凭据`}
                autoComplete="off"
                className="min-w-0 flex-1 rounded border bg-background px-2 py-1"
                value={secret}
                onChange={(event) => setSecret(event.target.value)}
                placeholder={
                  item.providerId === "minimax" ? "Cookie" : "API Key"
                }
              />
              <button
                type="submit"
                disabled={busy || !secret}
                className="rounded border px-2 py-1"
              >
                保存凭据
              </button>
              <button
                type="button"
                disabled={busy}
                className="rounded border px-2 py-1"
                onClick={() =>
                  void perform(() =>
                    configureUsageProvider(token, item.providerId, {
                      enabled: false,
                      connectionMode: "dedicated-key",
                      secret: null,
                    }),
                  )
                }
              >
                清除凭据
              </button>
              {item.providerId === "deepseek" && (
                <button
                  type="button"
                  disabled={busy}
                  className="rounded border px-2 py-1"
                  onClick={() =>
                    void perform(() =>
                      configureUsageProvider(token, "deepseek", {
                        enabled: true,
                        connectionMode: "reuse-provider",
                      }),
                    )
                  }
                >
                  复用已有连接
                </button>
              )}
            </form>
          )}
          {error && (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
