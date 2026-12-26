// Adapted from stablyai/orca (src/renderer/src/components/settings/accounts/sign-in/AccountSignInRow.tsx @ 77cb0af3), MIT License, Copyright (c) 2026 Lovecast Inc.
// Adapted from stablyai/orca (src/renderer/src/components/settings/accounts/codex/CodexLoginLinkNotice.tsx @ 77cb0af3), MIT License, Copyright (c) 2026 Lovecast Inc.
"use client";

import {
  cancelAccountLogin,
  fetchAccountLogin,
  startAddAccountSession,
} from "@/lib/provider-accounts-api";
import type { AgentLoginSession } from "@zora/shared";
import {
  Check,
  Copy,
  ExternalLink,
  Loader2,
  UserRoundPlus,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

export type AddAccountProvider = "codex" | "claude";
export type AddAccountMethod =
  | "chatgpt"
  | "chatgptDeviceCode"
  | "apiKey"
  | "claude";

const PROVIDER_LABELS: Record<AddAccountProvider, string> = {
  codex: "Codex",
  claude: "Claude",
};

function defaultMethodFor(provider: AddAccountProvider): AddAccountMethod {
  return provider === "claude" ? "claude" : "chatgpt";
}

function openAuthUrlInBrowser(url: string) {
  if (typeof window === "undefined") return;
  try {
    window.open(url, "_blank", "noopener,noreferrer");
  } catch {
    // Popup blockers or headless environments can block window.open; inline link remains available.
  }
}

export function AccountSignInRow({
  token,
  provider,
  initialMethod,
  onCompleted,
  onCancel,
  onError,
}: {
  token: string;
  provider: AddAccountProvider;
  initialMethod?: AddAccountMethod | undefined;
  onCompleted: (session: AgentLoginSession) => void;
  onCancel: () => void;
  onError?: ((message: string) => void) | undefined;
}) {
  const [method, setMethod] = useState<AddAccountMethod>(
    initialMethod ?? defaultMethodFor(provider),
  );
  const [session, setSession] = useState<AgentLoginSession | null>(null);
  const [starting, setStarting] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [copiedKey, setCopiedKey] = useState<"url" | "code" | null>(null);
  const [localError, setLocalError] = useState("");

  const activeSessionRef = useRef<AgentLoginSession | null>(null);
  const autoOpenedRef = useRef<string | null>(null);
  const settledRef = useRef(false);
  const startSeqRef = useRef(0);
  const callbacksRef = useRef({ onCompleted, onCancel, onError });
  callbacksRef.current = { onCompleted, onCancel, onError };

  const cancelPendingSession = useCallback(
    async (target: AgentLoginSession | null) => {
      if (!target || target.status !== "pending") return;
      activeSessionRef.current = null;
      await cancelAccountLogin(token, target.id).catch(() => undefined);
    },
    [token],
  );

  const launchSession = useCallback(
    async (nextMethod: AddAccountMethod, key?: string) => {
      const seq = ++startSeqRef.current;
      settledRef.current = false;
      setLocalError("");
      setStarting(true);
      await cancelPendingSession(activeSessionRef.current);
      setSession(null);

      try {
        const started = await startAddAccountSession(
          token,
          provider,
          nextMethod,
          nextMethod === "apiKey" ? key : undefined,
        );
        if (seq !== startSeqRef.current) {
          if (started.status === "pending") {
            void cancelAccountLogin(token, started.id).catch(() => undefined);
          }
          return;
        }
        if (nextMethod === "apiKey") setApiKey("");
        activeSessionRef.current = started;
        setSession(started);

        const url = started.authUrl ?? started.verificationUrl;
        if (
          started.status === "pending" &&
          url &&
          autoOpenedRef.current !== started.id
        ) {
          autoOpenedRef.current = started.id;
          openAuthUrlInBrowser(url);
        }

        if (started.status === "completed") {
          settledRef.current = true;
          activeSessionRef.current = null;
          callbacksRef.current.onCompleted(started);
          return;
        }
        if (started.status === "failed" || started.status === "canceled") {
          settledRef.current = true;
          activeSessionRef.current = null;
          const message = started.message || "登录未完成，请重试。";
          callbacksRef.current.onError?.(message);
          callbacksRef.current.onCancel();
        }
      } catch (cause) {
        if (seq !== startSeqRef.current) return;
        settledRef.current = true;
        activeSessionRef.current = null;
        const message =
          cause instanceof Error ? cause.message : "无法发起添加账户登录。";
        callbacksRef.current.onError?.(message);
        callbacksRef.current.onCancel();
      } finally {
        if (seq === startSeqRef.current) {
          setStarting(false);
        }
      }
    },
    [cancelPendingSession, provider, token],
  );

  // Auto-start OAuth / device-code session on mount or method switch.
  useEffect(() => {
    if (method === "apiKey") {
      startSeqRef.current++;
      void cancelPendingSession(activeSessionRef.current);
      setSession(null);
      setStarting(false);
      setLocalError("");
      return;
    }
    void launchSession(method);
  }, [cancelPendingSession, launchSession, method]);

  // Poll pending staged session until completed, failed, or canceled.
  useEffect(() => {
    if (!session || session.status !== "pending") return;
    let active = true;
    const timer = window.setInterval(() => {
      void fetchAccountLogin(token, session.id)
        .then((next) => {
          if (!active) return;
          activeSessionRef.current = next;
          setSession(next);
          const url = next.authUrl ?? next.verificationUrl;
          if (
            next.status === "pending" &&
            url &&
            autoOpenedRef.current !== next.id
          ) {
            autoOpenedRef.current = next.id;
            openAuthUrlInBrowser(url);
          }
          if (next.status === "completed") {
            settledRef.current = true;
            activeSessionRef.current = null;
            callbacksRef.current.onCompleted(next);
          } else if (next.status === "failed" || next.status === "canceled") {
            settledRef.current = true;
            activeSessionRef.current = null;
            if (next.status === "failed") {
              callbacksRef.current.onError?.(
                next.message || "登录未完成，请重试。",
              );
            }
            callbacksRef.current.onCancel();
          }
        })
        .catch((cause) => {
          if (!active) return;
          setLocalError(
            cause instanceof Error ? cause.message : "登录状态读取失败。",
          );
        });
    }, 1500);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [session, token]);

  // Clean up any unfinished pending staged session on unmount.
  useEffect(() => {
    return () => {
      if (
        !settledRef.current &&
        activeSessionRef.current?.status === "pending"
      ) {
        void cancelAccountLogin(token, activeSessionRef.current.id).catch(
          () => undefined,
        );
        activeSessionRef.current = null;
      }
    };
  }, [token]);

  const handleCancel = () => {
    settledRef.current = true;
    startSeqRef.current++;
    void cancelPendingSession(activeSessionRef.current);
    onCancel();
  };

  const handleCopy = (value: string, kind: "url" | "code") => {
    void navigator.clipboard?.writeText(value).catch(() => undefined);
    setCopiedKey(kind);
    window.setTimeout(() => {
      setCopiedKey((current) => (current === kind ? null : current));
    }, 1500);
  };

  const link = session?.authUrl ?? session?.verificationUrl;
  const providerName = PROVIDER_LABELS[provider];
  const methodOptions: { value: AddAccountMethod; label: string }[] =
    provider === "codex"
      ? [
          { value: "chatgpt", label: "浏览器授权" },
          { value: "chatgptDeviceCode", label: "设备码" },
          { value: "apiKey", label: "API Key" },
        ]
      : [
          { value: "claude", label: "Claude 登录" },
          { value: "apiKey", label: "API Key" },
        ];

  return (
    <div
      data-account-sign-in=""
      className="mb-3 space-y-2.5 rounded-lg border border-border bg-muted/30 px-3 py-2.5 text-sm"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 space-y-0.5">
          <div className="flex items-center gap-2 font-medium text-foreground">
            {starting ? (
              <Loader2 className="size-4 shrink-0 animate-spin text-muted-foreground" />
            ) : (
              <UserRoundPlus className="size-4 shrink-0 text-muted-foreground" />
            )}
            <span>添加 {providerName} 账户</span>
          </div>
          <p className="text-xs text-muted-foreground">
            {method === "apiKey"
              ? "输入有效的 API Key，验证保存后将自动添加账户。"
              : "授权完成后将自动添加账户"}
          </p>
        </div>
        <button
          type="button"
          aria-label="取消"
          onClick={handleCancel}
          className="inline-flex shrink-0 items-center gap-1 rounded-md border border-border/80 bg-background px-2 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <X className="size-3.5" />
          取消
        </button>
      </div>

      {method === "apiKey" ? (
        <form
          className="flex items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (!apiKey.trim() || starting) return;
            void launchSession("apiKey", apiKey.trim());
          }}
        >
          <input
            type="password"
            aria-label={`${providerName} API Key`}
            autoComplete="off"
            placeholder="输入 API Key"
            value={apiKey}
            onChange={(event) => setApiKey(event.target.value)}
            className="h-8 min-w-0 flex-1 rounded-md border border-border bg-background px-2.5 text-xs"
          />
          <button
            type="submit"
            disabled={starting || !apiKey.trim()}
            className="h-8 shrink-0 rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground disabled:opacity-50"
          >
            {starting ? "添加中…" : "确认添加"}
          </button>
        </form>
      ) : (
        <div className="space-y-2">
          {session?.userCode && (
            <div className="flex items-center gap-2 rounded-md border border-border/70 bg-background/80 px-2.5 py-1.5 text-xs">
              <span className="text-muted-foreground">设备代码：</span>
              <code className="font-mono font-semibold tracking-wider text-foreground">
                {session.userCode}
              </code>
              <button
                type="button"
                onClick={() => handleCopy(session.userCode ?? "", "code")}
                className="ml-auto inline-flex items-center gap-1 rounded border border-border/70 px-1.5 py-0.5 text-[11px] hover:bg-muted"
              >
                {copiedKey === "code" ? (
                  <Check className="size-3" />
                ) : (
                  <Copy className="size-3" />
                )}
                {copiedKey === "code" ? "已复制" : "复制代码"}
              </button>
            </div>
          )}

          {link ? (
            <div className="flex items-center gap-2">
              <span
                title={link}
                className="min-w-0 flex-1 truncate rounded bg-muted px-2 py-1 font-mono text-[11px] text-foreground/80"
              >
                {link}
              </span>
              <button
                type="button"
                onClick={() => openAuthUrlInBrowser(link)}
                className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-border bg-background px-2 text-xs font-medium hover:bg-muted"
              >
                <ExternalLink className="size-3.5" />
                打开链接
              </button>
              <button
                type="button"
                onClick={() => handleCopy(link, "url")}
                className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-border bg-background px-2 text-xs hover:bg-muted"
              >
                {copiedKey === "url" ? (
                  <Check className="size-3.5" />
                ) : (
                  <Copy className="size-3.5" />
                )}
                {copiedKey === "url" ? "已复制" : "复制链接"}
              </button>
            </div>
          ) : (
            <output className="block text-xs text-muted-foreground">
              {starting ? "正在准备授权链接…" : "等待浏览器授权完成…"}
            </output>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-1.5 border-t border-border/60 pt-2">
        <span className="text-[11px] text-muted-foreground">登录方式：</span>
        {methodOptions.map((option) => {
          const active = method === option.value;
          return (
            <button
              key={option.value}
              type="button"
              aria-pressed={active}
              onClick={() => {
                if (option.value !== method) setMethod(option.value);
              }}
              className={
                active
                  ? "rounded-md bg-accent px-2 py-0.5 text-[11px] font-medium text-accent-foreground"
                  : "rounded-md px-2 py-0.5 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
              }
            >
              {option.label}
            </button>
          );
        })}
      </div>

      {localError && (
        <p role="alert" className="text-xs text-destructive">
          {localError}
        </p>
      )}
    </div>
  );
}
