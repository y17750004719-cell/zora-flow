// Adapted from stablyai/orca (src/main/codex-accounts/login/codex-login-session.ts @ 77cb0af3), MIT License, Copyright (c) 2026 Lovecast Inc.
import { randomUUID } from "node:crypto";
import {
  type AgentLoginSession,
  agentAccountIdSchema,
  agentEngineIdSchema,
  agentLoginSessionSchema,
} from "@zora/shared";

export type LoginMethod = "chatgpt" | "chatgptDeviceCode" | "apiKey" | "claude";

export type LoginCommitResult = {
  committedAccountId?: string | undefined;
  committedLabel?: string | undefined;
  deduplicated?: boolean | undefined;
};

export type LoginTransport = {
  start(
    input: { method: LoginMethod; apiKey?: string },
    notify: (ok: boolean) => void,
  ): Promise<{ authUrl?: string; verificationUrl?: string; userCode?: string }>;
  cancel(): Promise<void>;
  close(): Promise<void>;
  commit?: (method: LoginMethod) => Promise<LoginCommitResult | undefined>;
  cleanup?: () => Promise<void>;
};

export type LoginOpenFn = (
  agentId: string,
  accountId?: string,
) => Promise<LoginTransport>;

type SessionEntry = {
  state: AgentLoginSession;
  method: LoginMethod;
  targetAccountId: string | undefined;
  transport: LoginTransport | undefined;
  timer: ReturnType<typeof setTimeout>;
  settling: boolean;
  settlePromise: Promise<void> | undefined;
};

function validateLoginMethod(
  agentId: string,
  method: LoginMethod,
  apiKey?: string,
) {
  if (
    !["chatgpt", "chatgptDeviceCode", "apiKey", "claude"].includes(method) ||
    (method === "apiKey" && !apiKey)
  )
    throw new Error("Invalid login method");
  if (agentId === "codex" && method === "claude")
    throw new Error("Invalid login method");
  if (agentId === "claude" && method !== "claude" && method !== "apiKey")
    throw new Error("Invalid login method");
}

export function createLoginManager(open: LoginOpenFn, ttlMs = 300_000) {
  const sessions = new Map<string, SessionEntry>();

  function finish(
    id: string,
    targetStatus: "completed" | "failed" | "canceled",
    message?: string,
  ): Promise<void> {
    const entry = sessions.get(id);
    if (!entry) return Promise.resolve();
    if (entry.settlePromise) return entry.settlePromise;
    if (entry.state.status !== "pending") return Promise.resolve();
    entry.settling = true;
    clearTimeout(entry.timer);

    const run = (async () => {
      const transport = entry.transport;
      if (transport) {
        await transport.close().catch(() => undefined);
      }

      if (targetStatus === "completed") {
        let committed: LoginCommitResult | undefined;
        try {
          committed = await transport?.commit?.(entry.method);
        } catch (error) {
          await transport?.cleanup?.().catch(() => undefined);
          entry.state = agentLoginSessionSchema.parse({
            id,
            agentId: entry.state.agentId,
            ...(entry.targetAccountId
              ? { accountId: entry.targetAccountId }
              : {}),
            status: "failed",
            message:
              error instanceof Error && error.message
                ? error.message
                : "登录落账失败，请重试。",
          });
          return;
        }
        const committedAccountId =
          committed?.committedAccountId ?? entry.targetAccountId;
        entry.state = agentLoginSessionSchema.parse({
          id,
          agentId: entry.state.agentId,
          ...(committedAccountId ? { accountId: committedAccountId } : {}),
          status: "completed",
          ...(committedAccountId ? { committedAccountId } : {}),
          ...(committed?.committedLabel
            ? { committedLabel: committed.committedLabel }
            : {}),
          ...(committed?.deduplicated !== undefined
            ? { deduplicated: committed.deduplicated }
            : {}),
        });
        return;
      }

      await transport?.cleanup?.().catch(() => undefined);
      entry.state = agentLoginSessionSchema.parse({
        id,
        agentId: entry.state.agentId,
        ...(entry.targetAccountId ? { accountId: entry.targetAccountId } : {}),
        status: targetStatus,
        ...(message ? { message } : {}),
      });
    })();

    entry.settlePromise = run;
    return run;
  }

  async function startSession(
    agentId: string,
    accountId: string | undefined,
    method: LoginMethod,
    apiKey?: string,
  ): Promise<AgentLoginSession> {
    agentEngineIdSchema.parse(agentId);
    if (accountId !== undefined) {
      agentAccountIdSchema.parse(accountId);
      if (accountId === "system")
        throw new Error("System account login is external");
    } else if (!["codex", "claude"].includes(agentId)) {
      throw new Error("Unsupported provider");
    }
    validateLoginMethod(agentId, method, apiKey);

    if (
      accountId !== undefined &&
      [...sessions.values()].some(
        (entry) =>
          entry.state.agentId === agentId &&
          entry.targetAccountId === accountId &&
          entry.state.status === "pending",
      )
    )
      throw new Error("Login is already active");

    if (
      [...sessions.values()].filter((entry) => entry.state.status === "pending")
        .length >= 4
    )
      throw new Error("Too many login sessions");

    const id = randomUUID();
    const timer = setTimeout(() => {
      const current = sessions.get(id);
      if (!current || current.settling || current.state.status !== "pending")
        return;
      void current.transport
        ?.cancel()
        .catch(() => undefined)
        .finally(() => {
          void finish(id, "failed", "登录已超时，请重试。");
        });
    }, ttlMs);
    timer.unref();

    const entry: SessionEntry = {
      state: agentLoginSessionSchema.parse({
        id,
        agentId,
        ...(accountId ? { accountId } : {}),
        status: "pending",
      }),
      method,
      targetAccountId: accountId,
      transport: undefined,
      timer,
      settling: false,
      settlePromise: undefined,
    };
    sessions.set(id, entry);

    try {
      entry.transport = await open(agentId, accountId);
      if (entry.settling || entry.state.status !== "pending") {
        await entry.transport.close().catch(() => undefined);
        await entry.transport.cleanup?.().catch(() => undefined);
        if (entry.settlePromise) await entry.settlePromise;
        return { ...entry.state };
      }
      const result = await entry.transport.start(
        { method, ...(method === "apiKey" && apiKey ? { apiKey } : {}) },
        (ok) => {
          void finish(id, ok ? "completed" : "failed");
        },
      );
      if (!entry.settling && entry.state.status === "pending") {
        entry.state = agentLoginSessionSchema.parse({
          ...entry.state,
          ...result,
        });
        if (method === "apiKey") {
          await finish(id, "completed");
        }
      } else if (entry.settlePromise) {
        await entry.settlePromise;
      }
      return { ...entry.state };
    } catch {
      await finish(id, "failed");
      return { ...entry.state };
    }
  }

  return {
    start(
      agentId: string,
      accountId: string,
      method: LoginMethod,
      apiKey?: string,
    ) {
      return startSession(agentId, accountId, method, apiKey);
    },
    startAdd(agentId: string, method: LoginMethod, apiKey?: string) {
      return startSession(agentId, undefined, method, apiKey);
    },
    get(id: string) {
      const entry = sessions.get(id);
      return entry ? { ...entry.state } : null;
    },
    hasPending(agentId: string, accountId: string) {
      return [...sessions.values()].some(
        (entry) =>
          entry.state.agentId === agentId &&
          entry.targetAccountId === accountId &&
          entry.state.status === "pending",
      );
    },
    async cancel(id: string) {
      const entry = sessions.get(id);
      if (!entry) return false;
      if (entry.state.status === "pending" && !entry.settling) {
        await entry.transport?.cancel().catch(() => undefined);
        await finish(id, "canceled");
      } else if (entry.settlePromise) {
        await entry.settlePromise;
      }
      return true;
    },
    async close() {
      await Promise.all(
        [...sessions.entries()].map(async ([id, entry]) => {
          if (entry.state.status === "pending" && !entry.settling) {
            await entry.transport?.cancel().catch(() => undefined);
            await finish(id, "canceled");
          } else if (entry.settlePromise) {
            await entry.settlePromise;
          }
        }),
      );
      sessions.clear();
    },
  };
}
