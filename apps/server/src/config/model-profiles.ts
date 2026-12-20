import type { ContextStatus, ModelContext } from "@zora/shared";
import {
  type ProviderConnection,
  type ServerEnv,
  providerConnectionRoute,
} from "./env.js";

// Exact IDs only: aliases and compatible gateways need connection-level overrides.
export const MODEL_PROFILES: Record<string, ModelContext> = {
  "gpt-4": { contextWindow: 8192, maxOutputTokens: 4096 },
  "gpt-4-32k": { contextWindow: 32768, maxOutputTokens: 4096 },
  "gpt-4-turbo": {
    contextWindow: 128000,
    maxOutputTokens: 4096,
    imageTokenCalculation: "openai-tiles",
  },
  "gpt-4o": {
    contextWindow: 128000,
    maxOutputTokens: 16384,
    imageTokenCalculation: "openai-tiles",
  },
  "gpt-4o-2024-08-06": {
    contextWindow: 128000,
    maxOutputTokens: 16384,
    imageTokenCalculation: "openai-tiles",
  },
  "gpt-4.1": { contextWindow: 1047576, maxOutputTokens: 32768 },
  "gpt-4.1-mini": { contextWindow: 1047576, maxOutputTokens: 32768 },
  "gpt-4.1-nano": { contextWindow: 1047576, maxOutputTokens: 32768 },
  "gemini-2.5-pro": {
    maxInputTokens: 1048576,
    maxOutputTokens: 65536,
    imageTokenCalculation: "gemini-tiles",
  },
  "gemini-2.5-flash": {
    maxInputTokens: 1048576,
    maxOutputTokens: 65536,
    imageTokenCalculation: "gemini-tiles",
  },
  "gemini-2.5-flash-lite": {
    maxInputTokens: 1048576,
    maxOutputTokens: 65536,
    imageTokenCalculation: "gemini-tiles",
  },
};

export type ResolvedContext = {
  route: string;
  profile: ModelContext;
  source: ContextStatus["capacitySource"];
};

export function getModelProfile(modelId: string) {
  return Object.hasOwn(MODEL_PROFILES, modelId)
    ? { ...MODEL_PROFILES[modelId] }
    : undefined;
}

export function resolveConnection(
  specifier: string,
  env: Pick<ServerEnv, "providerConnections">,
): ProviderConnection | undefined {
  const colon = specifier.indexOf(":");
  const route = specifier.slice(0, colon);
  const model = specifier.slice(colon + 1);
  return env.providerConnections.find(
    (connection) =>
      connection.enabled &&
      connection.models.includes(model) &&
      (route === `${connection.providerId}/${connection.connectionId}` ||
        route ===
          `${connection.providerId}/${providerConnectionRoute(connection)}`),
  );
}

export function resolveModelContext(
  route: string,
  env: Pick<ServerEnv, "providerConnections">,
  sdkProfile?: Pick<ModelContext, "maxInputTokens" | "maxOutputTokens">,
): ResolvedContext {
  const modelId = route.slice(route.indexOf(":") + 1);
  const connection = resolveConnection(route, env);
  const overrides = connection?.modelContexts;
  const configured =
    overrides && Object.hasOwn(overrides, modelId)
      ? overrides[modelId]
      : undefined;
  if (configured)
    return { route, profile: { ...configured }, source: "configuration" };
  // A gateway's model name is not evidence of its actual capacity.
  const official =
    route.startsWith("google:") || (connection && isOfficial(connection));
  const catalog = official ? getModelProfile(modelId) : undefined;
  if (catalog) return { route, profile: catalog, source: "catalog" };
  if (official && sdkProfile?.maxInputTokens)
    return {
      route,
      profile: {
        maxInputTokens: sdkProfile.maxInputTokens,
        ...(sdkProfile.maxOutputTokens
          ? { maxOutputTokens: sdkProfile.maxOutputTokens }
          : {}),
      },
      source: "sdk",
    };
  return { route, profile: {}, source: "unknown" };
}

function isOfficial(connection: ProviderConnection) {
  const host = new URL(connection.baseUrl).hostname;
  return (
    (connection.providerId === "openai" && host === "api.openai.com") ||
    (connection.providerId === "google" &&
      host === "generativelanguage.googleapis.com")
  );
}
