import type { UsageProviderSnapshot } from "@zora/shared";
import { usageProviderSnapshotSchema } from "@zora/shared";
import type { RuntimeAgentRunnerConfigStore } from "../../../config/runtime-agent-runner-config.js";
import { resolveConnectionFetch } from "../../../net/outbound-proxy.js";
import { parseCursorToken } from "./auth-readers.js";
import { fetchCopilotUsage } from "./copilot.js";
import type { createUsageCredentialStore } from "./credential-store.js";
import { fetchCursorUsage } from "./cursor.js";
import { fetchDeepSeekUsage } from "./deepseek.js";
import { fetchGrokUsage } from "./grok.js";
import { parseUsageRetryAfterMs } from "./http-helpers.js";
import { fetchMiniMaxUsage } from "./minimax.js";
import { fetchOpenCodeConsoleUsage } from "./opencode-go-console.js";
import { fetchOpenCodeGoUsage } from "./opencode-go.js";
import { fetchZcodeUsage } from "./zcode.js";

type Provider =
  | "deepseek"
  | "zcode"
  | "opencode-go"
  | "copilot"
  | "minimax"
  | "cursor"
  | "grok";
const names: Record<Provider, string> = {
  deepseek: "DeepSeek API",
  zcode: "GLM Coding Plan",
  "opencode-go": "OpenCode Go",
  copilot: "GitHub Copilot",
  minimax: "MiniMax",
  cursor: "Cursor",
  grok: "Grok (xAI)",
};
export function createUsageRegistry(options: {
  store: RuntimeAgentRunnerConfigStore;
  secrets: ReturnType<typeof createUsageCredentialStore>;
  deepseekConnectionKey?: () => string | undefined;
  fetcher?: typeof fetch;
  copilot?: typeof fetchCopilotUsage;
  now?: () => number;
}) {
  const now = options.now ?? Date.now;
  const cache = new Map<
    Provider,
    { expires: number; value: UsageProviderSnapshot }
  >();
  const pending = new Map<Provider, Promise<UsageProviderSnapshot>>();
  const retryAfter = new Map<Provider, number>();
  const generations = new Map<Provider, number>();
  async function load(id: Provider): Promise<UsageProviderSnapshot> {
    const generation = generations.get(id) ?? 0;
    const base = {
      providerId: id,
      displayName: names[id],
      category:
        id === "cursor" || id === "grok"
          ? ("more" as const)
          : ("usage-only" as const),
      checkedAt: new Date(now()).toISOString(),
    };
    const fetcher: typeof fetch = async (input, init) => {
      const response = await (
        options.fetcher ?? resolveConnectionFetch(undefined)
      )(input, init);
      if (response.status === 429 || response.status === 503) {
        const delay = parseUsageRetryAfterMs(
          response.headers.get("retry-after"),
          now(),
        );
        if (delay !== null && (generations.get(id) ?? 0) === generation)
          retryAfter.set(id, now() + delay);
      }
      return response;
    };
    try {
      if (id === "cursor") {
        const config = options.store.getState().usageProviders?.cursor;
        if (!config?.enabled) return { ...base, status: "not-configured" };
        const session = parseCursorToken(
          (await options.secrets.get("cursor")) ?? null,
        );
        if (!session) return { ...base, status: "not-configured" };
        const result = await fetchCursorUsage(session, fetcher);
        return usageProviderSnapshotSchema.parse({
          ...base,
          status: result.status === "available" ? "available" : "error",
          ...(result.status === "available"
            ? { windows: { monthly: result.monthly } }
            : {}),
        });
      }
      if (id === "grok") {
        const config = options.store.getState().usageProviders?.grok;
        const secret = config?.enabled
          ? await options.secrets.get("grok")
          : undefined;
        if (!secret) return { ...base, status: "not-configured" };
        const result = await fetchGrokUsage(secret, undefined, fetcher);
        return usageProviderSnapshotSchema.parse({
          ...base,
          status: result.status === "available" ? "available" : "error",
          ...(result.status === "available" ? { windows: result.windows } : {}),
        });
      }
      if (id === "copilot") {
        const result = await (options.copilot ?? fetchCopilotUsage)();
        return usageProviderSnapshotSchema.parse({
          ...base,
          status:
            result.status === "available" ? "available" : "not-configured",
          ...(result.status === "available"
            ? {
                buckets: result.buckets,
                ...(result.cachedAt
                  ? {
                      message: `显示 Copilot CLI 缓存，采集于 ${new Date(result.cachedAt).toISOString()}`,
                    }
                  : {}),
              }
            : {}),
        });
      }
      const config = options.store.getState().usageProviders?.[id];
      if (!config && id === "deepseek") {
        const key = options.deepseekConnectionKey?.();
        return key
          ? usageProviderSnapshotSchema.parse(
              await fetchDeepSeekUsage(key, fetcher),
            )
          : { ...base, status: "not-configured" };
      }
      if (!config?.enabled) return { ...base, status: "not-configured" };
      const secret =
        id === "deepseek" && config.connectionMode === "reuse-provider"
          ? options.deepseekConnectionKey?.()
          : await options.secrets.get(id);
      if (!secret) return { ...base, status: "not-configured" };
      if (id === "deepseek")
        return usageProviderSnapshotSchema.parse(
          await fetchDeepSeekUsage(secret, fetcher),
        );
      if (id === "zcode") {
        const result = await fetchZcodeUsage(
          secret,
          config.region === "overseas" ? "zai" : "bigmodel",
          fetcher,
        );
        return usageProviderSnapshotSchema.parse({
          ...base,
          status: result.status,
          ...(result.status === "available" ? { windows: result.windows } : {}),
        });
      }
      if (id === "opencode-go") {
        const result =
          config.credentialKind === "cookie"
            ? await fetchOpenCodeConsoleUsage(
                secret,
                config.workspaceId ?? "",
                fetcher,
              )
            : await fetchOpenCodeGoUsage(secret, fetcher);
        return usageProviderSnapshotSchema.parse({
          ...base,
          status: result.status === "available" ? "available" : "error",
          ...(result.status === "available" &&
          "windows" in result &&
          result.windows
            ? { windows: result.windows }
            : {}),
          ...(result.status === "available" &&
          "balance" in result &&
          typeof result.balance === "number"
            ? { balances: [{ currency: "USD", totalBalance: result.balance }] }
            : {}),
        });
      }
      const result = await fetchMiniMaxUsage(
        secret,
        config.region ?? "overseas",
        fetcher,
        config.model ? [config.model] : undefined,
      );
      return usageProviderSnapshotSchema.parse({
        ...base,
        status: result.status === "available" ? "available" : "error",
        ...(result.status === "available"
          ? { windows: { session: result.session, weekly: result.weekly } }
          : {}),
      });
    } catch {
      return { ...base, status: "error", message: "用量查询失败" };
    }
  }
  async function get(id: Provider, refresh = false) {
    const cached = cache.get(id);
    if ((retryAfter.get(id) ?? 0) > now() && cached)
      return structuredClone(cached.value);
    if (!refresh && cached && cached.expires > now())
      return structuredClone(cached.value);
    let task = pending.get(id);
    if (!task) {
      const generation = generations.get(id) ?? 0;
      const next = load(id)
        .then((value) => {
          if ((generations.get(id) ?? 0) === generation)
            cache.set(id, { value, expires: now() + 10_000 });
          return value;
        })
        .finally(() => {
          if (pending.get(id) === next) pending.delete(id);
        });
      task = next;
      pending.set(id, task);
    }
    return structuredClone(await task);
  }
  return {
    get,
    all: async (refresh = false) =>
      Promise.all(
        (Object.keys(names) as Provider[]).map((id) => get(id, refresh)),
      ),
    invalidate(id: Provider) {
      cache.delete(id);
      retryAfter.delete(id);
      pending.delete(id);
      generations.set(id, (generations.get(id) ?? 0) + 1);
    },
  };
}
