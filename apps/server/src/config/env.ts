import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { type ModelRules, classifyConnectionModel } from "@zora/shared";
import type { ModelContext } from "@zora/shared";
import { classifyProviderModel } from "../addons/registry.js";
import {
  DEFAULT_DATA_ROOT,
  PROJECT_ROOT,
  resolveDataRoot,
} from "./data-root.js";
import { readEnvWithFallback } from "./env-fallback.js";

const envValue = (source: NodeJS.ProcessEnv, key: string) =>
  readEnvWithFallback(source, key.replace(/^LOOMIC_/, "ZORA_"), key);

export const DEFAULT_AGENT_BACKEND_MODE = "state";
export const DEFAULT_AGENT_MODEL = "change2pro/responses:gpt-6-sol";
export const DEFAULT_SERVER_PORT = 3001;
export const DEFAULT_WEB_ORIGIN = "http://localhost:3000";
export const DEFAULT_LOCAL_STORAGE_ROOT = join(DEFAULT_DATA_ROOT, "storage");

/**
 * Resolve the default agent model based on available chat provider configuration.
 * Use the first enabled connection offering a chat model.
 */
export function resolveDefaultAgentModel(env: {
  providerConnections?: ProviderConnection[] | undefined;
}): string {
  for (const connection of env.providerConnections ?? []) {
    if (!connection.enabled || !connection.apiKey) continue;
    const model = connection.models.find(
      (id) => classifyProviderModel(connection, id) === "chat",
    );
    if (model)
      return `${connection.providerId}/${providerConnectionRoute(connection)}:${model}`;
  }
  return DEFAULT_AGENT_MODEL;
}

/** Keep legacy model IDs stable while allowing multiple connections per protocol. */
export function providerConnectionRoute(
  connection: Pick<ProviderConnection, "connectionId" | "protocol">,
) {
  if (connection.connectionId === "chat-responses") return connection.protocol;
  if (connection.connectionId === "chat-gemini") return connection.protocol;
  return connection.connectionId;
}

function chatConnectionRoute(connection: ProviderConnection) {
  return `${connection.providerId}/${providerConnectionRoute(connection)}`;
}

function matchesChatModel(connection: ProviderConnection, model: string) {
  return (
    connection.enabled &&
    connection.models.includes(model) &&
    classifyProviderModel(connection, model) === "chat"
  );
}

export function resolveChatConnection(
  route: string,
  model: string,
  connections: ProviderConnection[],
) {
  const candidates = connections.filter((connection) =>
    matchesChatModel(connection, model),
  );
  const exact = candidates.find(
    (connection) =>
      route === `${connection.providerId}/${connection.connectionId}`,
  );
  if (exact) return exact;
  const aliases = candidates.filter(
    (connection) => chatConnectionRoute(connection) === route,
  );
  return aliases.length === 1 ? aliases[0] : undefined;
}

type AgentModelEnv = Pick<ServerEnv, "agentModel"> &
  Partial<Pick<ServerEnv, "providerConnections">>;

export function resolveAgentModelSpecifier(env: AgentModelEnv) {
  const model = env.agentModel;
  if (model.includes(":")) return model;
  const matches = (env.providerConnections ?? []).filter(
    (connection) =>
      connection.apiKey?.trim() && matchesChatModel(connection, model),
  );
  if (matches.length > 1) {
    throw new Error(
      "Ambiguous chat model. Select an explicit provider connection.",
    );
  }
  if (matches[0]) return `${chatConnectionRoute(matches[0])}:${model}`;
  if (env.providerConnections === undefined) {
    return `${DEFAULT_AGENT_MODEL.split(":", 1)[0]}:${model}`;
  }
  throw new Error("No configured chat connection offers this model.");
}

export type AgentBackendMode = "filesystem" | "state";
export type AuthMode = "local";

export type ProviderProtocol = string;
export type ProviderCapability =
  | "chat"
  | "image"
  | "video"
  | "workflow"
  | "search";

export type ProviderConnection = {
  midjourneyConfig?:
    | import("@zora/shared").MidjourneyConnectionConfig
    | undefined;
  imageSearchConfig?:
    | import("@zora/shared").ImageSearchConnectionConfig
    | undefined;
  proxy?: import("@zora/shared").ProviderProxyConfig | undefined;
  displayName?: string | undefined;
  modelRules?: ModelRules | undefined;
  modelContexts?: Record<string, ModelContext> | undefined;
  providerId: string;
  connectionId: string;
  protocol: ProviderProtocol;
  apiKey?: string;
  baseUrl: string;
  /** API capabilities; each configured model is categorized by its own ID. */
  capabilities: ProviderCapability[];
  models: string[];
  enabled: boolean;
  webToolsEnabled?: boolean | undefined;
};

export type ServerEnv = {
  dataRoot: string;
  adminCleanupToken?: string;
  authMode: AuthMode;
  agentBackendMode: AgentBackendMode;
  agentFilesRoot?: string;
  agentModel: string;
  providerConnections: ProviderConnection[];
  localStorageRoot: string;
  openPencilRoot?: string;
  openPencilPort?: number;
  photoCraftRoot?: string;
  photoCraftPort?: number | string;
  port: number;
  version: string;
  skillsRoot?: string;
  webOrigin: string;
  workerImageConcurrency?: number;
  workerMidjourneyConcurrency?: number | undefined;
  workerVideoConcurrency?: number;
  workerId?: string;
  workerPollIntervalMs?: number;
};

function positiveWorkerInteger(value?: number | string) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

export function loadServerEnv(
  overrides: Partial<ServerEnv> = {},
  source: NodeJS.ProcessEnv = process.env,
): ServerEnv &
  Required<
    Pick<ServerEnv, "openPencilRoot" | "openPencilPort" | "photoCraftRoot">
  > {
  const dataRoot = resolveDataRoot(
    overrides.dataRoot ?? envValue(source, "LOOMIC_DATA_ROOT"),
  );
  const adminCleanupToken =
    overrides.adminCleanupToken ??
    normalizeOptionalString(envValue(source, "LOOMIC_ADMIN_CLEANUP_TOKEN"));
  const localStorageRoot =
    overrides.localStorageRoot ??
    resolveDataRoot(
      expandHome(
        normalizeOptionalString(envValue(source, "LOOMIC_STORAGE_ROOT")),
      ) ?? join(dataRoot, "storage"),
    );
  const agentFilesRoot =
    overrides.agentFilesRoot ??
    resolveDataRoot(
      parseAgentFilesRoot(envValue(source, "LOOMIC_AGENT_FILES_ROOT")) ??
        join(dataRoot, "workspace"),
    );
  const providerConnections =
    overrides.providerConnections ?? parseProviderConnections(source);
  const skillsRoot =
    overrides.skillsRoot ??
    resolveDataRoot(
      normalizeOptionalString(envValue(source, "LOOMIC_SKILLS_ROOT")) ??
        join(PROJECT_ROOT, "skills"),
    );
  const workerImageConcurrency = positiveWorkerInteger(
    overrides.workerImageConcurrency ?? source.WORKER_IMAGE_CONCURRENCY,
  );
  const workerVideoConcurrency = positiveWorkerInteger(
    overrides.workerVideoConcurrency ?? source.WORKER_VIDEO_CONCURRENCY,
  );
  const workerId =
    overrides.workerId ?? normalizeOptionalString(source.WORKER_ID);
  const workerPollIntervalMs = positiveWorkerInteger(
    overrides.workerPollIntervalMs ?? source.WORKER_POLL_INTERVAL_MS,
  );

  // Explicit ZORA_AGENT_MODEL (or its legacy fallback) takes precedence. Otherwise use an
  // enabled chat connection or the configured Responses default.
  const explicitModel =
    overrides.agentModel ??
    parseAgentModel(envValue(source, "LOOMIC_AGENT_MODEL"));
  const resolvedAgentModel =
    explicitModel ??
    resolveDefaultAgentModel({
      providerConnections,
    });

  return {
    dataRoot,
    photoCraftRoot:
      overrides.photoCraftRoot ??
      normalizeOptionalString(source.ZORA_PHOTOCRAFT_DIR) ??
      join(PROJECT_ROOT, "integrations", "photocraft"),
    photoCraftPort:
      overrides.photoCraftPort ?? source.ZORA_PHOTOCRAFT_PORT ?? 3003,
    openPencilRoot:
      overrides.openPencilRoot ??
      normalizeOptionalString(source.ZORA_OPEN_PENCIL_DIR) ??
      join(PROJECT_ROOT, "integrations", "open-pencil"),
    openPencilPort:
      overrides.openPencilPort ??
      (normalizeOptionalString(source.ZORA_OPEN_PENCIL_PORT) === undefined
        ? 3002
        : Number(source.ZORA_OPEN_PENCIL_PORT)),
    ...(adminCleanupToken ? { adminCleanupToken } : {}),
    authMode: "local",
    agentBackendMode:
      overrides.agentBackendMode ??
      parseAgentBackendMode(envValue(source, "LOOMIC_AGENT_BACKEND_MODE")),
    agentModel: resolvedAgentModel,
    providerConnections,
    port:
      overrides.port ??
      parsePort(envValue(source, "LOOMIC_SERVER_PORT") ?? source.PORT),
    version: overrides.version ?? readServerVersion(),
    webOrigin:
      overrides.webOrigin ??
      envValue(source, "LOOMIC_WEB_ORIGIN") ??
      DEFAULT_WEB_ORIGIN,
    ...(agentFilesRoot ? { agentFilesRoot } : {}),
    localStorageRoot,
    ...(skillsRoot ? { skillsRoot } : {}),
    ...(workerImageConcurrency ? { workerImageConcurrency } : {}),
    ...(positiveWorkerInteger(
      overrides.workerMidjourneyConcurrency ??
        source.WORKER_MIDJOURNEY_CONCURRENCY,
    )
      ? {
          workerMidjourneyConcurrency: positiveWorkerInteger(
            overrides.workerMidjourneyConcurrency ??
              source.WORKER_MIDJOURNEY_CONCURRENCY,
          ),
        }
      : {}),
    ...(workerVideoConcurrency ? { workerVideoConcurrency } : {}),
    ...(workerId ? { workerId } : {}),
    ...(workerPollIntervalMs ? { workerPollIntervalMs } : {}),
  };
}

const CHANGE2PRO_CONNECTIONS = [
  {
    connectionId: "chat-responses",
    protocol: "responses" as const,
    protocolKey: "LOOMIC_PROVIDER_CHANGE2PRO_CHAT_RESPONSES_PROTOCOL",
    capabilities: ["chat"] as ProviderCapability[],
    key: "LOOMIC_PROVIDER_CHANGE2PRO_CHAT_RESPONSES_API_KEY",
    base: "LOOMIC_PROVIDER_CHANGE2PRO_CHAT_RESPONSES_BASE_URL",
    models: "LOOMIC_PROVIDER_CHANGE2PRO_CHAT_RESPONSES_MODELS",
    enabled: "LOOMIC_PROVIDER_CHANGE2PRO_CHAT_RESPONSES_ENABLED",
  },
  {
    connectionId: "image-openai",
    protocol: "openai-image" as const,
    protocolKey: "LOOMIC_PROVIDER_CHANGE2PRO_IMAGE_OPENAI_PROTOCOL",
    capabilities: ["image"] as ProviderCapability[],
    key: "LOOMIC_PROVIDER_CHANGE2PRO_IMAGE_OPENAI_API_KEY",
    base: "LOOMIC_PROVIDER_CHANGE2PRO_IMAGE_OPENAI_BASE_URL",
    models: "LOOMIC_PROVIDER_CHANGE2PRO_IMAGE_OPENAI_MODELS",
    enabled: "LOOMIC_PROVIDER_CHANGE2PRO_IMAGE_OPENAI_ENABLED",
  },
  {
    connectionId: "chat-gemini",
    protocol: "gemini" as const,
    protocolKey: "LOOMIC_PROVIDER_CHANGE2PRO_CHAT_GEMINI_PROTOCOL",
    capabilities: ["chat"] as ProviderCapability[],
    key: "LOOMIC_PROVIDER_CHANGE2PRO_CHAT_GEMINI_API_KEY",
    base: "LOOMIC_PROVIDER_CHANGE2PRO_CHAT_GEMINI_BASE_URL",
    models: "LOOMIC_PROVIDER_CHANGE2PRO_CHAT_GEMINI_MODELS",
    enabled: "LOOMIC_PROVIDER_CHANGE2PRO_CHAT_GEMINI_ENABLED",
  },
  {
    connectionId: "image-gemini",
    protocol: "gemini" as const,
    protocolKey: "LOOMIC_PROVIDER_CHANGE2PRO_IMAGE_GEMINI_PROTOCOL",
    capabilities: ["image"] as ProviderCapability[],
    key: "LOOMIC_PROVIDER_CHANGE2PRO_IMAGE_GEMINI_API_KEY",
    base: "LOOMIC_PROVIDER_CHANGE2PRO_IMAGE_GEMINI_BASE_URL",
    models: "LOOMIC_PROVIDER_CHANGE2PRO_IMAGE_GEMINI_MODELS",
    enabled: "LOOMIC_PROVIDER_CHANGE2PRO_IMAGE_GEMINI_ENABLED",
  },
] as const;

function parseProviderConnections(
  source: NodeJS.ProcessEnv,
): ProviderConnection[] {
  if (envValue(source, "LOOMIC_PROVIDER_CHANGE2PRO_ENABLED") !== "true")
    return [];
  const providerIds = normalizeOptionalString(
    envValue(source, "LOOMIC_PROVIDER_IDS"),
  );
  if (
    providerIds &&
    !providerIds
      .split(",")
      .map((id) => id.trim())
      .includes("change2pro")
  ) {
    return [];
  }
  const providerId = "change2pro";
  const defaultBaseUrl = normalizeOptionalString(
    envValue(source, "LOOMIC_PROVIDER_CHANGE2PRO_BASE_URL"),
  );
  if (!defaultBaseUrl) return [];

  return CHANGE2PRO_CONNECTIONS.flatMap((definition) => {
    const configuredProtocol = normalizeOptionalString(
      envValue(source, definition.protocolKey),
    );
    if (configuredProtocol && configuredProtocol !== definition.protocol)
      return [];
    const enabled = envValue(source, definition.enabled) !== "false";
    const baseUrl =
      normalizeOptionalString(envValue(source, definition.base)) ??
      defaultBaseUrl;
    const models = (envValue(source, definition.models) ?? "")
      .split(",")
      .map((model) => model.trim())
      .filter(Boolean);
    const apiKey = normalizeOptionalString(envValue(source, definition.key));
    // A connection is active only when it has a model list and its own key.
    // Keeping incomplete entries out of the parsed config prevents a route
    // with an empty key from being selected as the default model.
    if (!enabled || models.length === 0 || !apiKey) return [];
    return [
      {
        providerId,
        connectionId: definition.connectionId,
        protocol: definition.protocol,
        ...(apiKey ? { apiKey } : {}),
        baseUrl,
        capabilities: definition.capabilities,
        models,
        enabled,
      },
    ];
  });
}

function parseAgentBackendMode(rawMode: string | undefined): AgentBackendMode {
  if (!rawMode) {
    return DEFAULT_AGENT_BACKEND_MODE;
  }

  if (rawMode === "state" || rawMode === "filesystem") {
    return rawMode;
  }

  throw new Error(`Invalid ZORA_AGENT_BACKEND_MODE value: ${rawMode}`);
}

function parseAgentFilesRoot(rawRoot: string | undefined) {
  return normalizeOptionalString(rawRoot);
}

function parseAgentModel(rawModel: string | undefined) {
  return normalizeOptionalString(rawModel);
}

function normalizeOptionalString(value: string | undefined) {
  const normalizedValue = value?.trim();
  return normalizedValue || undefined;
}

function expandHome(value: string | undefined) {
  return value?.startsWith("~/") ? join(homedir(), value.slice(2)) : value;
}

function parsePort(rawPort: string | undefined) {
  if (!rawPort) {
    return DEFAULT_SERVER_PORT;
  }

  const port = Number.parseInt(rawPort, 10);
  if (!Number.isInteger(port) || port <= 0) {
    throw new Error(`Invalid ZORA_SERVER_PORT value: ${rawPort}`);
  }

  return port;
}

function readServerVersion() {
  const packageJson = readFileSync(
    new URL("../../package.json", import.meta.url),
    "utf8",
  );

  const parsed = JSON.parse(packageJson) as { version?: string };
  return parsed.version ?? "0.0.0";
}
