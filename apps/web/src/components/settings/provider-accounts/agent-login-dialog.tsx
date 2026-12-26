// Adapted from stablyai/orca (src/renderer/src/components/settings/accounts/codex/CodexLoginLinkNotice.tsx @ 77cb0af3), MIT License, Copyright (c) 2026 Lovecast Inc.
"use client";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { DropdownSelect } from "@/components/ui/dropdown-select";
import {
  cancelAccountLogin,
  fetchAccountLogin,
  startAccountLogin,
} from "@/lib/provider-accounts-api";
import type { AgentLoginSession } from "@zora/shared";
import { useEffect, useState } from "react";
import {
  AccountSignInRow,
  type AddAccountProvider,
} from "./account-sign-in-row";

type Method = "chatgpt" | "chatgptDeviceCode" | "apiKey" | "claude";

/**
 * Supports both existing-account re-login (when `account` is provided) and
 * staged new-account addition (when `account` is omitted, e.g. from the bottom
 * status bar "+ 添加账号" action, never pre-creating ghost rows).
 */
export function AgentLoginDialog({
  token,
  provider,
  account,
  onClose,
  onComplete,
}: {
  token: string;
  provider: string;
  account?: string | undefined;
  onClose: () => void;
  onComplete: (session?: AgentLoginSession) => void;
}) {
  const [method, setMethod] = useState<Method>(
    provider === "claude" ? "claude" : "chatgpt",
  );
  const [key, setKey] = useState("");
  const [session, setSession] = useState<AgentLoginSession>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!account || !session || session.status !== "pending") return;
    const timer = window.setInterval(() => {
      void fetchAccountLogin(token, session.id)
        .then((next) => {
          setSession(next);
          if (next.status === "completed") onComplete(next);
        })
        .catch((cause) =>
          setError(
            cause instanceof Error ? cause.message : "登录状态读取失败。",
          ),
        );
    }, 1500);
    return () => window.clearInterval(timer);
  }, [account, token, session, onComplete]);

  // Staged new-account addition mode (used from status bar quick-switch popover).
  if (!account && (provider === "codex" || provider === "claude")) {
    return (
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogTitle>
            添加 {provider === "codex" ? "Codex" : "Claude"} 账户
          </DialogTitle>
          <AccountSignInRow
            token={token}
            provider={provider as AddAccountProvider}
            onCompleted={(completed) => {
              onComplete(completed);
              onClose();
            }}
            onCancel={onClose}
            onError={(message) => setError(message)}
          />
          {error && (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          )}
        </DialogContent>
      </Dialog>
    );
  }

  const close = () => {
    if (session?.status === "pending")
      void cancelAccountLogin(token, session.id).catch(() => {});
    onClose();
  };
  const begin = async () => {
    if (!account) return;
    setBusy(true);
    setError("");
    try {
      const next = await startAccountLogin(
        token,
        provider,
        account,
        method,
        method === "apiKey" ? key : undefined,
      );
      setKey("");
      setSession(next);
      if (next.status === "completed") onComplete(next);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "无法开始登录。");
    } finally {
      setBusy(false);
    }
  };
  const link = session?.authUrl ?? session?.verificationUrl;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent>
        <DialogTitle>登录 {provider}</DialogTitle>
        {!session && (
          <>
            <label htmlFor="agent-login-dialog.tsx0">
              登录方式
              <DropdownSelect
                id="agent-login-dialog.tsx0"
                label="登录方式"
                value={method}
                onValueChange={setMethod}
                className="mt-2 w-full"
                options={[
                  ...(provider === "codex"
                    ? ([
                        { value: "chatgpt", label: "浏览器授权" },
                        { value: "chatgptDeviceCode", label: "设备代码" },
                      ] as const)
                    : ([{ value: "claude", label: "Claude 登录" }] as const)),
                  { value: "apiKey", label: "API Key" },
                ]}
              />
            </label>
            {method === "apiKey" && (
              <label>
                API Key
                <input
                  type="password"
                  autoComplete="off"
                  value={key}
                  onChange={(event) => setKey(event.target.value)}
                  className="mt-2 w-full rounded-md border bg-background p-2"
                />
              </label>
            )}
            <button
              type="button"
              disabled={busy || (method === "apiKey" && !key)}
              onClick={() => void begin()}
              className="rounded-md bg-primary p-2 text-primary-foreground"
            >
              开始登录
            </button>
          </>
        )}
        {session && (
          <div className="space-y-3">
            <p>
              {session.status === "pending"
                ? "等待登录完成…"
                : session.status === "completed"
                  ? "登录成功"
                  : "登录未完成"}
            </p>
            {session.userCode && (
              <p>
                设备代码：<code>{session.userCode}</code>
              </p>
            )}
            {link && (
              <div className="flex gap-3">
                <a
                  href={link}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="text-primary underline"
                >
                  打开授权链接
                </a>
                <button
                  type="button"
                  onClick={() => void navigator.clipboard.writeText(link)}
                >
                  复制链接
                </button>
              </div>
            )}
            <button type="button" onClick={close}>
              关闭
            </button>
          </div>
        )}
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}
