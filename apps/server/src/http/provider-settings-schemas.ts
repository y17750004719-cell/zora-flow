import {
  type ProviderSettingsConnection,
  imageSearchConnectionConfigSchema,
  midjourneyConnectionConfigSchema,
  providerProxyConfigSchema,
  redactProxyUrl,
  stripProxyUrlCredentials,
  validateProxyUrl,
} from "@zora/shared";
import { z } from "zod";

import { isKnownProviderProtocol, providerAddons } from "../addons/registry.js";
import type { ProviderConnection } from "../config/env.js";
import {
  type RuntimeProviderConfigStore,
  isHttpUrl,
  modelContextSettingSchema,
  modelRulesSettingSchema,
} from "../config/runtime-provider-config.js";
import type { RequestAuthenticator } from "../database/user.js";
import { isBuiltinConnection } from "../providers/builtin-registry.js";
import { DEEPSEEK_CONFIG } from "../providers/deepseek/deepseek-config.js";

export type ProviderRouteOptions = {
  auth: RequestAuthenticator;
  store: RuntimeProviderConfigStore;
  onChange: (connections: ProviderConnection[]) => void;
  localPort?: number;
};
export function sameEffectiveProxy(
  saved: ProviderConnection["proxy"],
  next: ProviderConnection["proxy"],
) {
  const savedMode = saved?.mode ?? "inherit";
  const nextMode = next?.mode ?? "inherit";
  if (savedMode !== nextMode) return false;
  if (savedMode !== "custom") return true;
  if (!saved?.url || !next?.url) return false;
  try {
    return validateProxyUrl(saved.url) === validateProxyUrl(next.url);
  } catch {
    return false;
  }
}

export const connectionSettingsSchema = z
  .object({
    midjourneyConfig: z
      .custom<import("@zora/shared").MidjourneyConnectionConfig>(
        (value) => midjourneyConnectionConfigSchema.safeParse(value).success,
      )
      .transform((value) => midjourneyConnectionConfigSchema.parse(value))
      .optional(),
    imageSearchConfig: z
      .custom<import("@zora/shared").ImageSearchConnectionConfig>(
        (value) => imageSearchConnectionConfigSchema.safeParse(value).success,
      )
      .transform((value) => imageSearchConnectionConfigSchema.parse(value))
      .optional(),
    proxy: z
      .custom<import("@zora/shared").ProviderProxyConfig>(
        (value) => providerProxyConfigSchema.strict().safeParse(value).success,
      )
      .optional(),
    displayName: z.string().trim().max(120).optional(),
    modelContexts: z.record(z.string(), modelContextSettingSchema).optional(),
    connectionId: z
      .string()
      .min(1)
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
    baseUrl: z.string().url().refine(isHttpUrl),
    providerId: z
      .string()
      .min(1)
      .regex(/^[a-z0-9]+(?:[-_][a-z0-9]+)*$/i)
      .optional(),
    newProvider: z.boolean().optional(),
    protocol: z.string().min(1).max(64).optional(),
    capabilities: z
      .array(z.enum(["chat", "image", "video", "workflow", "search"]))
      .optional(),
    models: z.array(z.string().trim().min(1)).optional(),
    modelRules: modelRulesSettingSchema.optional(),
    enabled: z.boolean().optional(),
    webToolsEnabled: z.boolean().optional(),
    apiKey: z.string().trim().min(1).max(4096).optional(),
    clearApiKey: z.boolean().optional(),
  })
  .strict();

export const createSchema = connectionSettingsSchema
  .omit({ clearApiKey: true })
  .partial({ connectionId: true })
  .required({ protocol: true, providerId: true });

export const updateSchema = z.object({
  providers: z.array(
    connectionSettingsSchema.refine(
      (provider) => !(provider.clearApiKey && provider.apiKey !== undefined),
    ),
  ),
});

export const importModelsSchema = z
  .object({
    models: z.array(z.string().trim().min(1)).min(1),
    modelRules: modelRulesSettingSchema.optional(),
    modelContexts: z.record(z.string(), modelContextSettingSchema).optional(),
  })
  .strict();

export const fetchModelsQuerySchema = z
  .object({ connectionId: z.string().trim().min(1).optional() })
  .strict();

export const temporaryConnectionSchema = z
  .object({
    providerId: z
      .string()
      .min(1)
      .regex(/^[a-z0-9]+(?:[-_][a-z0-9]+)*$/i)
      .optional(),
    protocol: z.enum([
      "responses",
      "chat-completions",
      "openai-image",
      "openai-video",
      "gemini",
    ]),
    baseUrl: z.string().url().refine(isHttpUrl),
    apiKey: z
      .string()
      .trim()
      .min(1)
      .max(4096)
      .regex(/^[^\r\n]+$/),
  })
  .extend({ proxy: connectionSettingsSchema.shape.proxy })
  .strict();

export function publicProvider(
  provider: ProviderConnection,
): ProviderSettingsConnection {
  const { apiKey, proxy, ...settings } = provider;
  return {
    ...settings,
    ...(proxy
      ? {
          proxy: {
            mode: proxy.mode,
            ...(proxy.url
              ? {
                  url: stripProxyUrlCredentials(proxy.url),
                  displayUrl: redactProxyUrl(proxy.url),
                }
              : {}),
            hasAuth: proxy.hasAuth,
          },
        }
      : {}),
    hasKey: Boolean(apiKey),
    keyPreview: maskSecret(apiKey),
    isBuiltin: isBuiltinConnection(provider),
  };
}

export function publicGlobalProxy(
  proxy: import("@zora/shared").GlobalOutboundProxyConfig,
) {
  return {
    managed: proxy.managed,
    enabled: proxy.enabled,
    ...(proxy.url
      ? {
          url: stripProxyUrlCredentials(proxy.url),
          displayUrl: redactProxyUrl(proxy.url),
        }
      : {}),
    hasAuth: proxy.hasAuth,
  };
}

export function isValidBuiltinPatch(
  patch: z.infer<typeof updateSchema>["providers"][number],
) {
  if (
    (providerAddons.find((addon) =>
      addon.connections.some(
        (connection) => connection.connectionId === patch.connectionId,
      ),
    ) ||
      patch.connectionId === DEEPSEEK_CONFIG.connectionId) &&
    Object.keys(patch.modelRules ?? {}).length
  )
    return false;
  const addon = providerAddons.find((addon) =>
    addon.connections.some(
      (connection) => connection.connectionId === patch.connectionId,
    ),
  );
  if (addon) return addon.isValidSettingsPatch(patch);
  if (patch.protocol && !isKnownProviderProtocol(patch.protocol)) return false;
  if (patch.connectionId !== DEEPSEEK_CONFIG.connectionId) return true;
  return (
    patch.providerId === DEEPSEEK_CONFIG.providerId &&
    (patch.protocol === "responses" || patch.protocol === "chat-completions") &&
    patch.baseUrl === DEEPSEEK_CONFIG.baseUrl &&
    patch.capabilities?.length === DEEPSEEK_CONFIG.capabilities.length &&
    patch.capabilities[0] === DEEPSEEK_CONFIG.capabilities[0]
  );
}

export function maskSecret(secret: string | undefined) {
  if (!secret) return "";

  // Short keys must stay fully masked so the visible ends never reveal the whole key.
  if (secret.length <= 12) return "********";
  return `${secret.slice(0, 8)}********${secret.slice(-4)}`;
}
