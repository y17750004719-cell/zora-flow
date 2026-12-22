import { AsyncLocalStorage } from "node:async_hooks";
import type {
  GlobalOutboundProxyConfig,
  ProviderProxyConfig,
  ProxyResolutionSource,
} from "@zora/shared";
import { redactProxyUrl, validateProxyUrl } from "@zora/shared";
import { Agent, Dispatcher, ProxyAgent, setGlobalDispatcher } from "undici";
import { readEnvWithFallback } from "../config/env-fallback.js";

export type ProxyResolution = {
  source: ProxyResolutionSource;
  url?: string;
  label: string;
};

const directAgent = new Agent({ connectTimeout: 30_000 });
const proxyAgents = new Map<string, ProxyAgent>();
const requestProxy = new AsyncLocalStorage<ProviderProxyConfig | undefined>();
let globalConfig: GlobalOutboundProxyConfig = {
  managed: false,
  enabled: false,
};
let localOrigins = new Set<string>();

export function setRuntimeGlobalOutboundProxy(
  config: GlobalOutboundProxyConfig,
  localPort = Number(
    readEnvWithFallback(
      process.env,
      "ZORA_SERVER_PORT",
      "LOOMIC_SERVER_PORT",
    ) ??
      process.env.PORT ??
      3001,
  ),
) {
  globalConfig = { ...config };
  localOrigins = new Set(
    [
      `http://127.0.0.1:${localPort}`,
      `http://localhost:${localPort}`,
      `http://[::1]:${localPort}`,
      readEnvWithFallback(process.env, "ZORA_WEB_ORIGIN", "LOOMIC_WEB_ORIGIN"),
    ].filter((value): value is string => Boolean(value)),
  );
}

export function getRuntimeGlobalOutboundProxy() {
  return { ...globalConfig };
}

export function isLocalZoraTarget(target: string | URL) {
  try {
    const url = new URL(target);
    return localOrigins.has(url.origin);
  } catch {
    return false;
  }
}

export function environmentProxyLabel() {
  const url = process.env.GLOBAL_AGENT_HTTP_PROXY;
  try {
    return url ? redactProxyUrl(url) : undefined;
  } catch {
    return undefined;
  }
}

export function resolveOutboundProxy(
  connectionProxy: ProviderProxyConfig | undefined,
  target?: string | URL,
): ProxyResolution {
  if (target && isLocalZoraTarget(target))
    return { source: "local_direct_exempt", label: "本地服务强制直连" };
  if (connectionProxy?.mode === "custom" && connectionProxy.url) {
    const url = validateProxyUrl(connectionProxy.url);
    return {
      source: "connection_custom",
      url,
      label: `单连接指定代理 (${redactProxyUrl(url)})`,
    };
  }
  if (connectionProxy?.mode === "direct")
    return { source: "connection_direct", label: "强制直连" };
  if (globalConfig.managed) {
    if (globalConfig.enabled && globalConfig.url) {
      const url = validateProxyUrl(globalConfig.url);
      return {
        source: "global_setting",
        url,
        label: `全局代理 (${redactProxyUrl(url)})`,
      };
    }
    return { source: "global_disabled_direct", label: "全局关闭直连" };
  }
  const envProxy = process.env.GLOBAL_AGENT_HTTP_PROXY;
  if (envProxy) {
    const url = validateProxyUrl(envProxy);
    return {
      source: "env_proxy",
      url,
      label: `环境变量代理 (${redactProxyUrl(url)})`,
    };
  }
  return { source: "global_disabled_direct", label: "全局关闭直连" };
}

function dispatcherFor(proxy: ProxyResolution) {
  if (!proxy.url) return directAgent;
  let dispatcher = proxyAgents.get(proxy.url);
  if (!dispatcher) {
    dispatcher = createProxyAgent(proxy.url);
    proxyAgents.set(proxy.url, dispatcher);
    if (proxyAgents.size > 32) {
      const oldest = proxyAgents.keys().next().value;
      if (oldest) {
        const evicted = proxyAgents.get(oldest);
        proxyAgents.delete(oldest);
        void evicted?.close().catch(() => undefined);
      }
    }
  } else {
    proxyAgents.delete(proxy.url);
    proxyAgents.set(proxy.url, dispatcher);
  }
  return dispatcher;
}

export function resolveConnectionFetch(
  proxy: ProviderProxyConfig | undefined,
): typeof fetch {
  return ((input: string | URL | Request, init?: RequestInit) => {
    const target = input instanceof Request ? input.url : input.toString();
    const resolution = resolveOutboundProxy(proxy, target);
    return fetch(input, {
      ...init,
      redirect: "error",
      dispatcher: dispatcherFor(resolution),
    } as unknown as RequestInit);
  }) as typeof fetch;
}

export function runWithOutboundProxy<T>(
  proxy: ProviderProxyConfig | undefined,
  callback: () => T,
): T {
  return requestProxy.run(proxy, callback);
}

class RoutingDispatcher extends Dispatcher {
  dispatch(
    options: Dispatcher.DispatchOptions,
    handler: Dispatcher.DispatchHandler,
  ) {
    const origin =
      options.origin instanceof URL
        ? options.origin
        : new URL(String(options.origin));
    const resolution = resolveOutboundProxy(requestProxy.getStore(), origin);
    return dispatcherFor(resolution).dispatch(options, handler);
  }
}

export function installOutboundProxyDispatcher() {
  setGlobalDispatcher(new RoutingDispatcher());
}

export function createProxyAgent(uri: string, servername?: string) {
  const endpoint = new URL(uri);
  const token =
    endpoint.username || endpoint.password
      ? `Basic ${Buffer.from(`${decodeURIComponent(endpoint.username)}:${decodeURIComponent(endpoint.password)}`).toString("base64")}`
      : undefined;
  return new ProxyAgent({
    uri: endpoint.origin,
    connectTimeout: 30_000,
    ...(token ? { token } : {}),
    ...(servername ? { requestTls: { servername } } : {}),
  });
}

export function currentConnectionProxy() {
  return requestProxy.getStore();
}

export function clearOutboundProxyAgents() {
  for (const agent of proxyAgents.values())
    void agent.close().catch(() => undefined);
  proxyAgents.clear();
}
