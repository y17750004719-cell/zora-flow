import {
  type ModelContext,
  type ModelRules,
  hasProxyUrlCredentials,
  imageSearchConnectionConfigSchema,
  midjourneyConnectionConfigSchema,
  modelContextSchema,
  modelRulesSchema,
  stripProxyUrlCredentials,
  validateProxyUrl,
} from "@zora/shared";
import { z } from "zod";
import { isKnownProviderProtocol } from "../addons/registry.js";
import type { ProviderConnection } from "./env.js";

export const modelContextSettingSchema = z.custom<ModelContext>(
  (value) => modelContextSchema.safeParse(value).success,
);

export const modelRulesSettingSchema = z
  .custom<ModelRules>((value) => modelRulesSchema.safeParse(value).success)
  .transform((value) => modelRulesSchema.parse(value));

export const providerConnectionSchema = z.object({
  proxy: z
    .object({
      mode: z.enum(["inherit", "direct", "custom"]),
      url: z.string().optional(),
      hasAuth: z.boolean().optional(),
    })
    .optional(),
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
  displayName: z.string().max(120).optional(),
  modelRules: modelRulesSettingSchema.optional(),
  modelContexts: z.record(z.string(), modelContextSettingSchema).optional(),
  providerId: z
    .string()
    .min(1)
    .regex(/^[a-z0-9]+(?:[-_][a-z0-9]+)*$/i),
  connectionId: z
    .string()
    .min(1)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  protocol: z.string().min(1).max(64),
  baseUrl: z.string().url().refine(isHttpUrl),
  capabilities: z
    .array(z.enum(["chat", "image", "video", "workflow", "search"]))
    .describe("API capabilities, not the category of each configured model"),
  models: z.array(z.string().min(1)),
  enabled: z.boolean(),
  webToolsEnabled: z.boolean().optional(),
});

export const storedConnectionsSchema = z.array(providerConnectionSchema);
export const storedImageSearchEngineSchema = z.object({
  protocol: z.literal("image-search"),
  imageSearchConfig: z.object({ engine: z.string().min(1) }),
});

export type ProviderSettingsPatch = {
  midjourneyConfig?: ProviderConnection["midjourneyConfig"];
  imageSearchConfig?: ProviderConnection["imageSearchConfig"];
  proxy?: import("@zora/shared").ProviderProxyConfig | undefined;
  displayName?: string | undefined;
  modelRules?: ProviderConnection["modelRules"];
  modelContexts?: ProviderConnection["modelContexts"];
  connectionId: string;
  baseUrl: string;
  providerId?: string | undefined;
  protocol?: ProviderConnection["protocol"] | undefined;
  capabilities?: ProviderConnection["capabilities"] | undefined;
  models?: string[] | undefined;
  enabled?: boolean | undefined;
  webToolsEnabled?: boolean | undefined;
  apiKey?: string | undefined;
  clearApiKey?: boolean | undefined;
};

export type NewProviderConnection = Omit<
  ProviderSettingsPatch,
  "connectionId" | "clearApiKey"
> &
  Pick<ProviderConnection, "protocol"> & {
    connectionId?: string | undefined;
    providerId: string;
    newProvider?: boolean | undefined;
  };

export function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash
    );
  } catch {
    return false;
  }
}

export function apiKeyEnvName(
  connection: Pick<ProviderConnection, "providerId" | "connectionId">,
) {
  const provider = connection.providerId
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_");
  const id = connection.connectionId.toUpperCase().replace(/[^A-Z0-9]+/g, "_");
  return `ZORA_PROVIDER_${provider}_${id}_API_KEY`;
}

export function legacyApiKeyEnvName(
  connection: Pick<ProviderConnection, "providerId" | "connectionId">,
) {
  return apiKeyEnvName(connection).replace(/^ZORA_/, "LOOMIC_");
}

export function proxyEnvName(
  connection: Pick<ProviderConnection, "providerId" | "connectionId">,
) {
  const provider = connection.providerId
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_");
  const id = connection.connectionId.toUpperCase().replace(/[^A-Z0-9]+/g, "_");
  return `ZORA_PROVIDER_${provider}_${id}_PROXY_URL`;
}

export function legacyProxyEnvName(
  connection: Pick<ProviderConnection, "providerId" | "connectionId">,
) {
  return proxyEnvName(connection).replace(/^ZORA_/, "LOOMIC_");
}

export function resolveProxyPatch(
  previous: ProviderConnection["proxy"],
  patch: NonNullable<ProviderSettingsPatch["proxy"]>,
): ProviderConnection["proxy"] {
  if (patch.mode !== "custom") return { mode: patch.mode };
  const url = mergeProxyUrl(previous?.url, patch.url, patch.clearAuth);
  if (!url)
    throw new Error("Invalid provider settings: 单独代理需要有效的代理地址。");
  return { mode: "custom", url, hasAuth: hasProxyUrlCredentials(url) };
}

export function mergeProxyUrl(
  previous: string | undefined,
  input: string | undefined,
  clearAuth?: boolean,
) {
  const next =
    input === undefined
      ? previous
      : input.trim()
        ? validateProxyUrl(input)
        : undefined;
  if (!next) return undefined;
  if (clearAuth) return stripProxyUrlCredentials(next);
  if (
    previous &&
    !hasProxyUrlCredentials(next) &&
    stripProxyUrlCredentials(previous) === stripProxyUrlCredentials(next)
  )
    return previous;
  return next;
}

export function defaultCapabilities(
  protocol: ProviderSettingsPatch["protocol"],
): ProviderConnection["capabilities"] {
  if (protocol === "image-search") return ["search"];
  return protocol === "openai-image"
    ? ["image"]
    : protocol === "openai-video"
      ? ["video"]
      : ["chat"];
}

export function newConnection(
  patch: NewProviderConnection &
    Pick<ProviderConnection, "connectionId" | "providerId">,
): ProviderConnection {
  const { apiKey, displayName, modelRules, ...settings } = patch;
  return {
    providerId: settings.providerId,
    connectionId: settings.connectionId,
    protocol: settings.protocol,
    ...(settings.midjourneyConfig
      ? { midjourneyConfig: settings.midjourneyConfig }
      : {}),
    ...(settings.imageSearchConfig
      ? { imageSearchConfig: settings.imageSearchConfig }
      : {}),
    ...(settings.proxy
      ? { proxy: resolveProxyPatch(undefined, settings.proxy) }
      : {}),
    baseUrl: settings.baseUrl,
    capabilities:
      settings.capabilities ?? defaultCapabilities(settings.protocol),
    models: settings.models ?? [],
    enabled: settings.enabled ?? true,
    ...(displayName?.trim() ? { displayName: displayName.trim() } : {}),
    ...(modelRules ? { modelRules: modelRulesSchema.parse(modelRules) } : {}),
    ...(settings.modelContexts
      ? { modelContexts: settings.modelContexts }
      : {}),
    ...(settings.webToolsEnabled !== undefined
      ? { webToolsEnabled: settings.webToolsEnabled }
      : {}),
    ...(apiKey ? { apiKey: apiKey.trim() } : {}),
  };
}

export function validatePatch(patch: ProviderSettingsPatch) {
  if (
    patch.imageSearchConfig &&
    patch.protocol &&
    patch.protocol !== "image-search"
  )
    throw new Error(
      "Invalid provider settings: imageSearchConfig requires image-search.",
    );
  if (
    patch.midjourneyConfig &&
    patch.protocol &&
    patch.protocol !== "midjourney-proxy"
  )
    throw new Error(
      "Invalid provider settings: Midjourney config requires midjourney-proxy.",
    );
  if (
    !providerConnectionSchema.shape.modelRules.safeParse(patch.modelRules)
      .success
  )
    throw new Error("Invalid provider settings: model rules.");
  if (
    !providerConnectionSchema.shape.modelContexts.safeParse(patch.modelContexts)
      .success
  )
    throw new Error("Invalid provider settings: model contexts.");
  if (!providerPatchSchema.safeParse(patch).success)
    throw new Error("Invalid provider settings.");
}

const providerPatchSchema = providerConnectionSchema
  .pick({
    connectionId: true,
    displayName: true,
    midjourneyConfig: true,
    imageSearchConfig: true,
    proxy: true,
    providerId: true,
    capabilities: true,
    models: true,
    webToolsEnabled: true,
  })
  .partial()
  .extend({
    connectionId: providerConnectionSchema.shape.connectionId,
    providerId: providerConnectionSchema.shape.providerId
      .or(z.literal(""))
      .optional(),
    baseUrl: z.string().refine(isHttpUrl),
    protocol: z
      .string()
      .refine((protocol) => !protocol || isKnownProviderProtocol(protocol))
      .optional(),
    capabilities: providerConnectionSchema.shape.capabilities.min(1).optional(),
    models: z
      .array(z.string().refine((model) => model.trim().length > 0))
      .optional(),
    apiKey: z
      .string()
      .refine((key) => key.trim().length > 0 && !/[\r\n]/.test(key))
      .optional(),
    clearApiKey: z.unknown().optional(),
  })
  .refine((patch) => !(patch.clearApiKey && patch.apiKey !== undefined));
