import type { ModelContext } from "./context.js";
import type { MidjourneyConnectionConfig } from "./midjourney/types.js";
import type { ModelRules } from "./providers/model-rules.js";
import type {
  GlobalOutboundProxyConfig,
  ProviderProxyConfig,
} from "./providers/proxy.js";
import type { ImageSearchConnectionConfig } from "./web-image-tools.js";

export type {
  ProviderProxyConfig,
  GlobalOutboundProxyConfig,
  ProviderConnectionTestResult,
} from "./providers/proxy.js";

export type ProviderSettingsConnection = {
  /** Retained for reading older responses; never used as a provider label. */
  midjourneyConfig?: MidjourneyConnectionConfig | undefined;
  imageSearchConfig?: ImageSearchConnectionConfig | undefined;
  proxy?: Omit<ProviderProxyConfig, "clearAuth"> | undefined;
  displayName?: string | undefined;
  modelRules?: ModelRules | undefined;
  modelContexts?: Record<string, ModelContext> | undefined;
  providerId: string;
  connectionId: string;
  protocol: string;
  baseUrl: string;
  /** API capabilities; model categories are inferred separately. */
  capabilities: Array<"chat" | "image" | "video" | "workflow" | "search">;
  models: string[];
  enabled: boolean;
  webToolsEnabled?: boolean | undefined;
  hasKey: boolean;
  keyPreview: string;
  isBuiltin?: boolean;
};

export type ProviderSettingsResponse = {
  providers: ProviderSettingsConnection[];
  builtinProviderIds: string[];
  globalProxy?: GlobalOutboundProxyConfig;
  envProxyConfigured?: boolean;
  envProxyLabel?: string;
};

export type ProviderSettingsPatch = {
  midjourneyConfig?: MidjourneyConnectionConfig | undefined;
  imageSearchConfig?: ImageSearchConnectionConfig | undefined;
  proxy?: ProviderProxyConfig | undefined;
  displayName?: string | undefined;
  modelRules?: ModelRules | undefined;
  modelContexts?: Record<string, ModelContext> | undefined;
  connectionId: string;
  baseUrl: string;
  providerId?: string;
  protocol?: ProviderSettingsConnection["protocol"];
  capabilities?: ProviderSettingsConnection["capabilities"];
  models?: string[];
  enabled?: boolean;
  webToolsEnabled?: boolean | undefined;
  apiKey?: string;
  clearApiKey?: boolean;
};

export type NewProviderConnection = Omit<
  ProviderSettingsPatch,
  "clearApiKey" | "providerId"
> &
  Required<Pick<ProviderSettingsPatch, "protocol" | "providerId">> & {
    newProvider?: boolean;
  };

export type FetchModelsResponse = {
  metadata?: DiscoveredModelMetadata[];
  total: number;
  models: Record<"chat" | "image" | "video", string[]>;
  raw: string[];
  failures: Array<{ connectionId: string; message: string }>;
};

export type DiscoveredModelMetadata = {
  id: string;
  connectionId: string;
  midjourneyConfig?: MidjourneyConnectionConfig | undefined;
  displayName?: string | undefined;
  inputTokenLimit?: number | undefined;
  outputTokenLimit?: number | undefined;
  supportedGenerationMethods?: string[] | undefined;
  thinking?: boolean | undefined;
};

export type TemporaryConnectionParams = {
  providerId?: string;
  protocol: ProviderSettingsConnection["protocol"];
  baseUrl: string;
  apiKey: string;
};

export function normalizeGeminiBaseUrl(baseUrl: string): string {
  return baseUrl
    .trim()
    .replace(/\/+$/, "")
    .replace(/\/v1(?:beta)?$/i, "")
    .replace(/\/+$/, "");
}
