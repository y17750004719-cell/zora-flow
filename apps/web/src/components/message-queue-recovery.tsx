"use client";

export type QueueRecovery = {
  paused: boolean;
  codexFailure?: string;
  continueWithBuiltin?: () => void;
  continueWithAccount?: () => void;
  alternateAccountLabel?: string;
  hasBuiltinModel?: boolean;
  retry: () => void;
  skip: () => void;
  clear: () => void;
};

export function MessageQueueRecovery({
  recovery,
  busy,
}: { recovery: QueueRecovery; busy: boolean }) {
  if (!recovery.paused) return null;
  return (
    <div
      role="alert"
      className="mx-2 mb-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs"
    >
      <p className="text-destructive">
        {recovery.codexFailure ?? "Message failed. Queue paused."}
      </p>
      {recovery.codexFailure && !recovery.hasBuiltinModel && (
        <p>
          没有可用的 Zora 内置模型。
          <a className="underline" href="/settings?tab=providers">
            前往设置
          </a>
        </p>
      )}
      <div className="mt-2 flex flex-wrap gap-2">
        {recovery.codexFailure && recovery.continueWithAccount && (
          <button
            type="button"
            disabled={busy}
            onClick={recovery.continueWithAccount}
            className="rounded border border-border px-2 py-1 hover:bg-muted disabled:opacity-40"
          >
            切换至 {recovery.alternateAccountLabel} 继续
          </button>
        )}
        {recovery.codexFailure && (
          <button
            type="button"
            disabled={busy || !recovery.hasBuiltinModel}
            onClick={recovery.continueWithBuiltin}
            className="rounded border border-border px-2 py-1 hover:bg-muted disabled:opacity-40"
          >
            切回 Zora 内置继续
          </button>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={recovery.retry}
          className="rounded border border-border px-2 py-1 hover:bg-muted disabled:opacity-40"
        >
          Retry
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={recovery.skip}
          className="rounded border border-border px-2 py-1 hover:bg-muted disabled:opacity-40"
        >
          Skip
        </button>
        <button
          type="button"
          onClick={recovery.clear}
          className="rounded px-2 py-1 text-muted-foreground hover:text-foreground"
        >
          Clear Queue
        </button>
      </div>
    </div>
  );
}
