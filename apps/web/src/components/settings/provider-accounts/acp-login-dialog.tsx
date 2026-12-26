"use client";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import {
  type AcpAuthSession,
  closeAcpAuth,
  getAcpAuth,
  openAcpAuth,
  startAcpAuth,
} from "@/lib/agent-center-api";
import { useEffect, useState } from "react";
export function AcpLoginDialog({
  token,
  provider,
  onClose,
  onComplete,
}: {
  token: string;
  provider: string;
  onClose: () => void;
  onComplete: () => void;
}) {
  const [session, setSession] = useState<AcpAuthSession>();
  const [status, setStatus] = useState("opening");
  const [error, setError] = useState("");
  const [terminalCommand, setTerminalCommand] = useState("");
  useEffect(() => {
    let alive = true;
    let id: string | undefined;
    void openAcpAuth(token, provider)
      .then((value) => {
        id = value.id;
        if (alive) {
          setSession(value);
          setStatus("ready");
        } else void closeAcpAuth(token, value.id);
      })
      .catch((cause) => {
        if (alive)
          setError(cause instanceof Error ? cause.message : "无法启动登录。");
      });
    return () => {
      alive = false;
      if (id) void closeAcpAuth(token, id);
    };
  }, [token, provider]);
  useEffect(() => {
    if (!session || status !== "pending") return;
    const timer = window.setInterval(() => {
      void getAcpAuth(token, session.id)
        .then((value) => {
          setStatus(value.status);
          if (value.status === "completed") onComplete();
        })
        .catch(() => setError("无法读取登录状态。"));
    }, 1500);
    return () => window.clearInterval(timer);
  }, [session, status, token, onComplete]);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent>
        <DialogTitle>登录 {provider}</DialogTitle>
        {status === "opening" && <p>正在获取登录方式…</p>}
        {status === "ready" && session?.methods.length === 0 && (
          <p>
            此智能体未提供可在应用内使用的登录方式，请按其文档在外部完成登录。
          </p>
        )}
        {status === "ready" &&
          session?.methods.map((method) => (
            <button
              type="button"
              key={method.id}
              className="rounded border p-2 text-left"
              onClick={() => {
                if (method.terminalCommand) {
                  setTerminalCommand(method.terminalCommand);
                  setStatus("terminal");
                  return;
                }
                setStatus("pending");
                void startAcpAuth(token, session.id, method.id).catch(
                  (cause) => {
                    setStatus("ready");
                    setError(
                      cause instanceof Error ? cause.message : "登录失败。",
                    );
                  },
                );
              }}
            >
              {method.name}
              {method.description && (
                <span className="block text-xs text-muted-foreground">
                  {method.description}
                </span>
              )}
            </button>
          ))}
        {status === "terminal" && (
          <div className="space-y-3">
            <p>
              请在本机终端运行以下命令。系统默认账户使用智能体原生配置目录；如需隔离账户，请设置智能体支持的配置目录环境变量。
            </p>
            <pre className="overflow-x-auto rounded border bg-muted p-2">
              {terminalCommand}
            </pre>
            <button
              type="button"
              onClick={() =>
                void navigator.clipboard
                  .writeText(terminalCommand)
                  .catch(() => setError("复制失败，请手动复制命令。"))
              }
            >
              复制命令
            </button>
            <button
              type="button"
              className="ml-3"
              onClick={() => {
                onComplete();
                onClose();
              }}
            >
              我已完成登录 · 重新检测
            </button>
          </div>
        )}
        {status === "pending" && <p>等待智能体完成登录…</p>}
        {status === "completed" && <p>登录完成。</p>}
        {status === "failed" && <p role="alert">登录失败。</p>}
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        <button type="button" onClick={onClose}>
          关闭
        </button>
      </DialogContent>
    </Dialog>
  );
}
