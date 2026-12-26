import { homedir } from "node:os";
import { join } from "node:path";
import type { AgentAccountMeta, AgentAccountRuntimeStatus } from "@zora/shared";
import { resolveConnectionFetch } from "../../net/outbound-proxy.js";
import { structuredLogger } from "../../utils/structured-logger.js";
import { getManagedAccountDirectory } from "./account-dirs.js";
import {
  credentialWatchPaths,
  readCredentialPathsFingerprint,
} from "./account-fingerprint.js";
import { readClaudeAuthStatus } from "./claude-auth.js";
import { fetchAntigravityUsage } from "./usage-providers/antigravity.js";
import {
  readClaudeOAuthToken,
  readCodexUsageAuth,
} from "./usage-providers/auth-readers.js";
import { fetchClaudeOAuthUsage } from "./usage-providers/claude-oauth.js";
import { readClaudeAccountProxy } from "./usage-providers/claude-settings-proxy.js";
import { fetchCodexBackendUsage } from "./usage-providers/codex-backend.js";

type Dependencies = {
  dataRoot: string;
  now?: () => number;
  fingerprint?: typeof readCredentialPathsFingerprint;
  claudeStatus?: typeof readClaudeAuthStatus;
  claudeToken?: typeof readClaudeOAuthToken;
  codexAuth?: typeof readCodexUsageAuth;
  claudeUsage?: typeof fetchClaudeOAuthUsage;
  claudeProxy?: typeof readClaudeAccountProxy;
  codexUsage?: typeof fetchCodexBackendUsage;
  antigravityUsage?: typeof fetchAntigravityUsage;
  codexIdentity?: (home?: string) => Promise<{
    loggedIn: boolean;
    email?: string;
    planType?: string;
    probeFailed?: boolean;
  }>;
};
export function createAccountStatusReader(options: Dependencies) {
  const now = options.now ?? Date.now;
  const cache = new Map<
    string,
    { fingerprint: string; expires: number; status: AgentAccountRuntimeStatus }
  >();
  async function read(
    agentId: string,
    account: AgentAccountMeta,
    refresh = false,
  ): Promise<AgentAccountRuntimeStatus> {
    const key = `${agentId}:${account.id}`;
    const provider =
      agentId === "claude-acp"
        ? "claude"
        : agentId === "antigravity-acp"
          ? "antigravity"
          : agentId;
    const timestamp = () => new Date(now()).toISOString();
    const unavailable = (): AgentAccountRuntimeStatus => ({
      loggedIn: false,
      usageStatus: "unavailable",
      liveCheckedAt: timestamp(),
    });
    if (provider === "antigravity") {
      if (account.kind !== "system") return unavailable();
      const previous = cache.get(key);
      if (!refresh && previous && previous.expires > now())
        return structuredClone(previous.status);
      try {
        const usage = await (
          options.antigravityUsage ?? fetchAntigravityUsage
        )();
        type Window = {
          usedPercent: number;
          windowDurationMins: number | null;
          resetsAt: number | null;
        };
        let primary: Window | null = null;
        let secondary: Window | null = null;
        if (usage.status === "available") {
          primary =
            usage.buckets
              .filter((bucket) => bucket.windowDurationMins === 300)
              .sort((a, b) => b.usedPercent - a.usedPercent)[0] ?? null;
          secondary =
            usage.buckets
              .filter((bucket) => bucket.windowDurationMins === 10080)
              .sort((a, b) => b.usedPercent - a.usedPercent)[0] ?? null;
        }
        const toWindow = (window: Window | null) =>
          window
            ? {
                ...window,
                resetsAt:
                  window.resetsAt === null
                    ? null
                    : Math.floor(window.resetsAt / 1000),
              }
            : null;
        const buckets =
          usage.status === "available"
            ? usage.buckets.map((bucket) => ({
                ...(typeof bucket.id === "string" && bucket.id
                  ? { id: bucket.id }
                  : {}),
                ...(typeof bucket.group === "string" && bucket.group
                  ? { group: bucket.group }
                  : {}),
                usedPercent: bucket.usedPercent,
                windowDurationMins: bucket.windowDurationMins,
                resetsAt:
                  bucket.resetsAt === null
                    ? null
                    : Math.floor(bucket.resetsAt / 1000),
              }))
            : undefined;
        const status: AgentAccountRuntimeStatus = {
          loggedIn: usage.status === "available",
          usageStatus:
            usage.status === "available" ? "available" : "unavailable",
          liveCheckedAt: timestamp(),
          ...(usage.status === "available"
            ? {
                rateLimits: {
                  ordinaryUsageAllowed: null,
                  planType: null,
                  primary: toWindow(primary),
                  secondary: toWindow(secondary),
                  ...(buckets ? { buckets } : {}),
                  spendControlReached: null,
                  rateLimitReachedType: null,
                  updatedAt: timestamp(),
                },
              }
            : {}),
        };
        cache.set(key, { fingerprint: "", expires: now() + 10_000, status });
        return structuredClone(status);
      } catch {
        return unavailable();
      }
    }
    if (provider !== "codex" && provider !== "claude") return unavailable();
    try {
      const home =
        account.kind === "managed"
          ? await getManagedAccountDirectory(
              options.dataRoot,
              provider,
              account.id,
            )
          : undefined;
      const fingerprint = await (
        options.fingerprint ?? readCredentialPathsFingerprint
      )(credentialWatchPaths(provider, home));
      const previous = cache.get(key);
      if (
        !refresh &&
        fingerprint !== "unreadable" &&
        previous?.fingerprint === fingerprint &&
        previous.expires > now()
      )
        return structuredClone(previous.status);
      let status: AgentAccountRuntimeStatus;
      if (provider === "codex") {
        const auth = await (options.codexAuth ?? readCodexUsageAuth)(home);
        const rawIdentity: {
          loggedIn: boolean;
          email?: string;
          planType?: string;
          probeFailed?: boolean;
        } = options.codexIdentity
          ? await options.codexIdentity(home).catch((error) => {
              structuredLogger.warn("codex_account_identity_call_failed", {
                managed: Boolean(home),
                error: error instanceof Error ? error.message : String(error),
              });
              return { loggedIn: false, probeFailed: true };
            })
          : {
              loggedIn: Boolean(auth?.loggedIn),
              ...(auth?.email ? { email: auth.email } : {}),
              ...(auth?.planType ? { planType: auth.planType } : {}),
            };
        const usage = await (options.codexUsage ?? fetchCodexBackendUsage)(
          auth?.token ?? null,
          auth?.accountId,
        );
        // Do not misreport an account as logged out when codex-backend already
        // confirmed live usage/planType or when codex app-server transiently
        // failed while auth.json holds a valid credential.
        const fallbackLoggedIn =
          !rawIdentity.loggedIn &&
          (usage.status === "available" ||
            (rawIdentity.probeFailed === true && Boolean(auth?.loggedIn)));
        const loggedIn = rawIdentity.loggedIn || fallbackLoggedIn;
        const email = rawIdentity.email ?? (loggedIn ? auth?.email : undefined);
        const planType =
          (usage.status === "available" ? usage.planType : undefined) ??
          rawIdentity.planType ??
          (loggedIn ? auth?.planType : undefined);
        const toWindow = (
          window: {
            usedPercent: number;
            windowDurationMins: number | null;
            resetsAt: number | null;
          } | null,
        ) =>
          window
            ? {
                ...window,
                resetsAt:
                  window.resetsAt === null
                    ? null
                    : Math.floor(window.resetsAt / 1000),
              }
            : null;
        status = {
          loggedIn,
          ...(email ? { email } : {}),
          ...(planType !== undefined ? { planType } : {}),
          usageStatus:
            usage.status === "available"
              ? "available"
              : usage.status === "error"
                ? "error"
                : "unavailable",
          liveCheckedAt: timestamp(),
          ...(usage.status === "available"
            ? {
                rateLimits: {
                  ordinaryUsageAllowed: null,
                  planType: usage.planType,
                  primary: toWindow(usage.primary),
                  secondary: toWindow(usage.secondary),
                  spendControlReached: null,
                  rateLimitReachedType: null,
                  ...(usage.credits ? { credits: usage.credits } : {}),
                  updatedAt: timestamp(),
                },
              }
            : {}),
        };
      } else {
        const identity = await (options.claudeStatus ?? readClaudeAuthStatus)(
          home,
        );
        const token =
          identity.authMode === "apiKey"
            ? null
            : await (options.claudeToken ?? readClaudeOAuthToken)(home);
        let usage: Awaited<ReturnType<typeof fetchClaudeOAuthUsage>>;
        try {
          const proxy = token
            ? await (options.claudeProxy ?? readClaudeAccountProxy)(
                home ?? join(homedir(), ".claude"),
              )
            : undefined;
          usage = await (options.claudeUsage ?? fetchClaudeOAuthUsage)(
            token,
            proxy ? resolveConnectionFetch(proxy) : undefined,
          );
        } catch {
          // Do not send OAuth credentials when the account proxy cannot be resolved.
          usage = { status: "unavailable" };
        }
        const toWindow = (
          window: {
            usedPercent: number;
            windowDurationMins: number | null;
            resetsAt: number | null;
          } | null,
        ) =>
          window
            ? {
                ...window,
                resetsAt:
                  window.resetsAt === null
                    ? null
                    : Math.floor(window.resetsAt / 1000),
              }
            : null;
        status = {
          ...identity,
          usageStatus:
            usage.status === "available"
              ? "available"
              : usage.status === "error"
                ? "error"
                : "unavailable",
          liveCheckedAt: timestamp(),
          ...(usage.status === "available"
            ? {
                rateLimits: {
                  ordinaryUsageAllowed: null,
                  planType: identity.planType ?? null,
                  primary: toWindow(usage.session),
                  secondary: toWindow(usage.weekly),
                  spendControlReached: null,
                  rateLimitReachedType: null,
                  updatedAt: timestamp(),
                },
              }
            : {}),
        };
      }
      if (fingerprint !== "unreadable")
        cache.set(key, { fingerprint, expires: now() + 10_000, status });
      return structuredClone(status);
    } catch {
      return unavailable();
    }
  }
  return {
    read,
    invalidate(agentId: string, accountId: string) {
      cache.delete(`${agentId}:${accountId}`);
    },
  };
}
