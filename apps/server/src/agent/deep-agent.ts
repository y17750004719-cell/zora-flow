import type { BaseLanguageModel } from "@langchain/core/language_models/base";
import { ChatGoogleGenerativeAI } from "@langchain/google-genai";
import type {
  BaseCheckpointSaver,
  BaseStore,
} from "@langchain/langgraph-checkpoint";
import { ChatOpenAICompletions, ChatOpenAIResponses } from "@langchain/openai";
import {
  BUILTIN_THINKING_EFFORTS,
  type ThinkingEffort,
  classifyConnectionModel,
  getGeminiThinkingConfig,
  normalizeGeminiBaseUrl,
} from "@zora/shared";
import {
  createFilesystemMiddleware,
  createPatchToolCallsMiddleware,
  createSubAgentMiddleware,
} from "deepagents";
import {
  type AgentMiddleware,
  createAgent,
  todoListMiddleware,
} from "langchain";
import { resolveModelContext } from "../config/model-profiles.js";
import type { BotStorageService } from "../features/bot/bot-storage-service.js";
import type { OpenPencilSessionManager } from "../features/editors/open-pencil-session-manager.js";
import type { AgentMediaPreferences } from "./agent-config.js";
import { contextBudget, geminiOutputBudget } from "./context-budget.js";
import type { PendingQuestionRegistry } from "./pending-question-registry.js";

import { getProviderAddon } from "../addons/registry.js";
import {
  type ServerEnv,
  resolveAgentModelSpecifier,
  resolveChatConnection,
} from "../config/env.js";
import type { LocalClient } from "../database/user.js";
import { WebImageProxyRegistry } from "../features/web-images/proxy-token-registry.js";
import type { WebImagePersistService } from "../features/web-images/web-image-persist-service.js";
import {
  resolveConnectionFetch,
  runWithOutboundProxy,
} from "../net/outbound-proxy.js";
import { createDeepSeekChatModel } from "../providers/deepseek/deepseek-adapter.js";
import { isDeepSeekConnection } from "../providers/deepseek/deepseek-config.js";
import { isImageSearchConnection } from "../providers/image-search/router.js";
import { structuredLogger } from "../utils/structured-logger.js";
import {
  type AgentBackendResult,
  createAgentBackend,
  createReadOnlyBackendFactory,
} from "./backends/index.js";
import { createContextMiddleware } from "./compaction.js";
import { createImageHarness } from "./image-harness.js";
import { createImageVision } from "./image-vision.js";
import {
  openAIReasoningEffort,
  resolveAgentThinking,
} from "./model-thinking.js";
import { ZORA_SYSTEM_PROMPT } from "./prompts/zora-main.js";
import {
  createReadonlyToolsMiddleware,
  readonlyToolsMiddleware,
} from "./readonly-tools.js";
import { createResponsesFetch } from "./responses-fetch.js";
import { createVideoSubAgent } from "./sub-agents.js";
import type {
  PersistImageFn,
  SubmitImageJobFn,
} from "./tools/image-generate.js";
import { createMainAgentTools } from "./tools/index.js";
import { openPencilToolNames } from "./tools/open-pencil-tools.js";
import type { SubmitVideoJobFn } from "./tools/video-generate.js";
import type { WorkspaceSkillEntry } from "./workspace-skills.js";

export type ZoraAgent = Pick<
  ReturnType<typeof createAgent>,
  "stream" | "streamEvents"
> & { dispose?: () => void };

export type ZoraAgentFactory = (options: {
  botService?: BotStorageService | undefined;
  botContextBlock?: string | undefined;
  openPencilSessions?: OpenPencilSessionManager | undefined;
  webImageProxyRegistry?: WebImageProxyRegistry | undefined;
  webImagePersistService?: WebImagePersistService | undefined;

  backendResult?: AgentBackendResult;
  canvasId?: string;
  pendingQuestions?: PendingQuestionRegistry | undefined;
  checkpointer?: BaseCheckpointSaver;
  createUserClient?: (accessToken: string) => LocalClient;
  env: ServerEnv;
  model?: BaseLanguageModel | string;
  thinkingEffort?: ThinkingEffort | undefined;
  mediaPreferences?: AgentMediaPreferences;
  persistImage?: PersistImageFn;

  submitImageJob?: SubmitImageJobFn;
  submitVideoJob?: SubmitVideoJobFn;
  store?: BaseStore;
  workspaceSkills?: WorkspaceSkillEntry[];
}) => ZoraAgent;

export function createZoraDeepAgent(options: {
  botService?: BotStorageService | undefined;
  botContextBlock?: string | undefined;
  openPencilSessions?: OpenPencilSessionManager | undefined;
  webImageProxyRegistry?: WebImageProxyRegistry | undefined;
  webImagePersistService?: WebImagePersistService | undefined;

  backendResult?: AgentBackendResult;
  canvasId?: string;
  pendingQuestions?: PendingQuestionRegistry | undefined;
  checkpointer?: BaseCheckpointSaver;
  createUserClient?: (accessToken: string) => LocalClient;
  env: ServerEnv;
  model?: BaseLanguageModel | string;
  thinkingEffort?: ThinkingEffort | undefined;
  mediaPreferences?: AgentMediaPreferences;
  persistImage?: PersistImageFn;

  submitImageJob?: SubmitImageJobFn;
  submitVideoJob?: SubmitVideoJobFn;
  store?: BaseStore;
  workspaceSkills?: WorkspaceSkillEntry[];
}): ZoraAgent {
  const backendResult =
    options.backendResult ?? createAgentBackend(options.env, options.canvasId);
  const backend = createReadOnlyBackendFactory(backendResult.factory);

  const modelSpec = options.model ?? createDefaultModelSpecifier(options.env);
  const resolvedModel =
    typeof modelSpec === "string"
      ? createStreamingChatModel(modelSpec, options.env, {
          thinkingEffort: options.thinkingEffort,
        })
      : modelSpec;
  const criticModel =
    typeof modelSpec === "string"
      ? createStreamingChatModel(modelSpec, options.env, { maxRetries: 0 })
      : resolvedModel;
  const summaryModel =
    typeof modelSpec === "string"
      ? createStreamingChatModel(modelSpec, options.env)
      : resolvedModel;

  const createUserClient =
    options.createUserClient ??
    ((_accessToken: string): never => {
      throw new Error("A user client is unavailable for this agent run.");
    });

  let systemPrompt = ZORA_SYSTEM_PROMPT;

  // Inject enabled skills (both system and user-created) into the system prompt.
  // All skills are loaded from the database via loadWorkspaceSkills() in runtime.ts.
  const wsSkills = options.workspaceSkills ?? [];
  if (wsSkills.length > 0) {
    const skillsList = wsSkills
      .map((s) => {
        let line = `- **${s.name}** ${s.description}\n  完整说明见 \`${s.path}\``;
        if (s.files.length > 0) {
          const counts: Record<string, number> = {};
          for (const f of s.files) {
            const dir = f.path.split("/")[0] ?? "other";
            counts[dir] = (counts[dir] ?? 0) + 1;
          }
          const summary = Object.entries(counts)
            .map(([dir, n]) => `${dir}/ (${n})`)
            .join(", ");
          line += `\n  附带文件 ${summary}`;
        }
        return line;
      })
      .join("\n");
    systemPrompt += `\n\n## 当前工作区技能\n\n${skillsList}`;
  }

  if (!options.env.providerConnections.some(isImageSearchConnection)) {
    systemPrompt +=
      "\n\n当前未启用图片搜索连接。需要关键词搜图时，请引导用户前往「设置 → 供应商连接」配置。";
  }

  if (options.botContextBlock) systemPrompt += `\n\n${options.botContextBlock}`;

  const webImageProxyRegistry =
    options.webImageProxyRegistry ?? new WebImageProxyRegistry();
  const imageVision = createImageVision({
    botService: options.botService,
    webImageProxyRegistry,
    webImagePersistService: options.webImagePersistService,
    createUserClient,
    ...(options.env.authMode === "local"
      ? { localStorageRoot: options.env.localStorageRoot }
      : {}),
  });
  const tools = createMainAgentTools(backend, {
    botService: options.botService,
    pendingQuestions: options.pendingQuestions,
    webImageProxyRegistry,
    imageVision,
    openPencilSessions: options.openPencilSessions,
    createUserClient,
    ...(options.env.authMode === "local"
      ? {
          localStorageRoot: options.env.localStorageRoot,
        }
      : {}),
    ...(options.persistImage ? { persistImage: options.persistImage } : {}),
    ...(options.submitImageJob
      ? { submitImageJob: options.submitImageJob }
      : {}),
    ...(options.submitVideoJob
      ? { submitVideoJob: options.submitVideoJob }
      : {}),
    providerConnections: options.env.providerConnections,
    mediaPreferences: options.mediaPreferences,
  });
  const route =
    typeof modelSpec === "string"
      ? resolveAgentModelSpecifier({ ...options.env, agentModel: modelSpec })
      : "injected-model";
  const resolved = resolveModelContext(
    route,
    options.env,
    resolvedModel.profile,
  );
  const separator = route.indexOf(":");
  const chatModelId = route.slice(separator + 1);
  const rule =
    separator < 0
      ? undefined
      : resolveChatConnection(
          route.slice(0, separator),
          chatModelId,
          options.env.providerConnections,
        )?.modelRules?.[chatModelId];
  const imageHarness = createImageHarness({
    store: options.store,
    imageVision,
    model: criticModel,
    resolved,
    supportsVision: rule?.supportsVision,
    createUserClient,
    mediaPreferences: options.mediaPreferences,
  });
  const makeMiddleware = (emitContext = false) => ({
    preSubAgent: [
      todoListMiddleware(),
      createFilesystemMiddleware({ backend }),
    ] as const,
    postSubAgent: [
      createPatchToolCallsMiddleware(),
      emitContext && options.openPencilSessions
        ? createReadonlyToolsMiddleware(openPencilToolNames)
        : readonlyToolsMiddleware,
      imageVision.middleware,
      ...(emitContext ? [imageHarness.middleware] : []),
      createContextMiddleware({
        model: summaryModel,
        resolved,
        emitContext,
      }),
    ] as const,
  });
  const excludedSubagentTools = new Set([
    "suggest_next_steps",
    "generate_image",
    "ask_user",
    "remember_fact",
    "forget_fact",
    "read_memory_topic",
    "update_soul",
  ]);
  const delegatedTools = tools.filter(
    ({ name }) =>
      !excludedSubagentTools.has(name) && !name.startsWith("design_"),
  );
  // Assemble the public DeepAgents middleware explicitly so there is one budget/summary owner.
  const middleware = makeMiddleware(true);
  const subAgentMiddleware = makeMiddleware();
  const agent = createAgent({
    model: resolvedModel,
    systemPrompt,
    tools,
    middleware: [
      ...middleware.preSubAgent,
      createSubAgentMiddleware({
        defaultModel: summaryModel,
        defaultTools: delegatedTools,
        // shortcut: DeepAgents bundles older LangChain types; remove casts when versions align.
        defaultMiddleware: [
          ...subAgentMiddleware.preSubAgent,
          ...subAgentMiddleware.postSubAgent,
        ] as unknown as NonNullable<
          Parameters<typeof createSubAgentMiddleware>[0]["defaultMiddleware"]
        >,
        generalPurposeAgent: false,
        subagents: [
          {
            ...createVideoSubAgent(
              options.submitVideoJob,
              options.mediaPreferences?.videoGenerationPreference,
            ),
            middleware: [],
          },
          {
            name: "general-purpose",
            description:
              "Analyze project files and canvas content under the same read-only restrictions as the main assistant.",
            systemPrompt: ZORA_SYSTEM_PROMPT,
            tools: delegatedTools,
          },
        ],
      }),
      ...middleware.postSubAgent,
    ] as unknown as AgentMiddleware[],
    ...(options.checkpointer ? { checkpointer: options.checkpointer } : {}),
    ...(options.store ? { store: options.store } : {}),
    name: "zora",
  }).withConfig({
    recursionLimit: 1000,
    metadata: { ls_integration: "deepagents" },
  });

  return Object.assign(agent, {
    dispose: () => {
      imageHarness.dispose();
      imageVision.dispose();
    },
  });
}

/** @deprecated Compatibility for historical checkpoint/test imports. */
export type LoomicAgent = ZoraAgent;
export type LoomicAgentFactory = ZoraAgentFactory;
export const createLoomicDeepAgent = createZoraDeepAgent;

/**
 * Create a streaming chat model from a `<provider>:<model-id>` specifier.
 *
 * The specifier selects a configured chat connection and model.
 */
export function createStreamingChatModel(
  specifier: string,
  env: ServerEnv,
  {
    maxRetries,
    thinkingEffort,
  }: {
    maxRetries?: number;
    thinkingEffort?: ThinkingEffort | undefined;
  } = {},
): BaseLanguageModel {
  const retryOptions = maxRetries === undefined ? {} : { maxRetries };
  const resolvedSpecifier = resolveAgentModelSpecifier({
    ...env,
    agentModel: specifier,
  });
  const resolvedContext = resolveModelContext(resolvedSpecifier, env);
  const { outputReserve } = contextBudget(resolvedContext);
  const colonIdx = resolvedSpecifier.indexOf(":");
  const route = resolvedSpecifier.slice(0, colonIdx);
  const modelName = resolvedSpecifier.slice(colonIdx + 1);
  const connection = resolveChatConnection(
    route,
    modelName,
    env.providerConnections,
  );
  if (route.includes("/") && !connection) {
    throw new Error("The selected chat model connection is not configured.");
  }
  const provider = connection?.protocol ?? route;
  const capability = resolveAgentThinking(modelName, provider, connection);
  const effort =
    thinkingEffort &&
    thinkingEffort !== "default" &&
    capability.supported &&
    capability.efforts.includes(thinkingEffort)
      ? thinkingEffort
      : undefined;
  if (!effort && thinkingEffort && thinkingEffort !== "default") {
    structuredLogger.debug("agent_thinking_effort_ignored", {
      model: modelName,
      protocol: provider,
      effort: thinkingEffort,
    });
  }
  const effortOptions = effort ? { thinkingEffort: effort } : {};

  const addon = connection ? getProviderAddon(connection) : undefined;
  if (
    connection &&
    addon?.createChatModel &&
    connection.protocol === "chat-completions"
  ) {
    if (!connection.apiKey)
      throw new Error(
        `${addon.manifest.displayName} API key is not configured.`,
      );
    const addonEffort = BUILTIN_THINKING_EFFORTS.find(
      (value) => value === effort,
    );
    return addon.createChatModel({
      ...retryOptions,
      ...(addonEffort ? { thinkingEffort: addonEffort } : {}),
      apiKey: connection.apiKey,
      modelName,
      maxTokens: outputReserve,
      fetchImpl: resolveConnectionFetch(connection.proxy),
    }) as BaseLanguageModel;
  }

  if (connection && isDeepSeekConnection(connection)) {
    if (!connection.apiKey) {
      throw new Error("DeepSeek official API key is not configured.");
    }
    if (connection.protocol === "chat-completions") {
      return createDeepSeekChatModel({
        ...retryOptions,
        ...effortOptions,
        apiKey: connection.apiKey,
        modelName,
        maxTokens: outputReserve,
        fetchImpl: resolveConnectionFetch(connection.proxy),
      });
    }
  }

  const rule = connection?.modelRules?.[modelName];
  let geminiThinking =
    provider === "gemini"
      ? getGeminiThinkingConfig(modelName, undefined, effort, rule)
      : undefined;
  let maxGeminiOutput = outputReserve;
  if (geminiThinking?.thinkingBudget && geminiThinking.thinkingBudget > 0) {
    const nativeModel = (rule?.baseModel ?? modelName).toLowerCase();
    const minimum = nativeModel.includes("2.5-flash-lite")
      ? 512
      : nativeModel.includes("2.5-pro")
        ? 128
        : 0;
    const budget = geminiOutputBudget(
      outputReserve,
      resolvedContext.profile.maxOutputTokens ?? 65_536,
      geminiThinking.thinkingBudget,
      minimum,
    );
    maxGeminiOutput = budget.maxOutputTokens;
    geminiThinking = {
      includeThoughts: budget.thinkingBudget !== 0,
      thinkingBudget: budget.thinkingBudget,
    };
  }
  // The SDK serializes MINIMAL even though this version omits it from its type.
  const developerThinking = geminiThinking as ConstructorParameters<
    typeof ChatGoogleGenerativeAI
  >[0]["thinkingConfig"];
  const reasoningEffort = openAIReasoningEffort(effort);

  switch (provider) {
    case "openai-image":
    case "responses":
      if (!connection?.apiKey) {
        throw new Error(
          `Provider connection is not configured: ${connection?.connectionId ?? provider}`,
        );
      }
      return new ChatOpenAIResponses({
        maxTokens: outputReserve,
        model: modelName,
        streaming: true,
        maxRetries: maxRetries ?? 0,
        apiKey: connection.apiKey,
        ...(reasoningEffort
          ? {
              // LangChain filters its reasoning option by the literal model ID.
              modelKwargs: {
                reasoning: {
                  effort: reasoningEffort,
                  ...(effort !== "off" && effort !== "on"
                    ? { summary: "auto" }
                    : {}),
                },
              },
            }
          : {}),
        configuration: {
          baseURL: connection.baseUrl,
          maxRetries: 0,
          fetch: createResponsesFetch({
            connectionId: connection.connectionId,
            fetchImpl: resolveConnectionFetch(connection.proxy),
            model: modelName,
            retry: maxRetries === undefined,
          }),
        },
      });
    case "chat-completions":
      if (!connection?.apiKey) {
        throw new Error(
          `Provider connection is not configured: ${connection?.connectionId ?? provider}`,
        );
      }
      return new ChatOpenAICompletions({
        ...retryOptions,
        maxTokens: outputReserve,
        model: modelName,
        streaming: true,
        apiKey: connection.apiKey,
        ...(reasoningEffort
          ? { modelKwargs: { reasoning_effort: reasoningEffort } }
          : {}),
        configuration: {
          baseURL: connection.baseUrl,
          ...retryOptions,
          fetch: resolveConnectionFetch(connection.proxy),
        },
      });
    case "gemini":
      if (!connection?.apiKey) {
        throw new Error(
          `Provider connection is not configured: ${connection?.connectionId ?? "change2pro/chat-gemini"}`,
        );
      }
      return new (class extends ChatGoogleGenerativeAI {
        override _generate(
          ...args: Parameters<ChatGoogleGenerativeAI["_generate"]>
        ) {
          return runWithOutboundProxy(connection?.proxy, () =>
            super._generate(...args),
          );
        }
        override async *_streamResponseChunks(
          ...args: Parameters<ChatGoogleGenerativeAI["_streamResponseChunks"]>
        ) {
          const stream = super._streamResponseChunks(...args);
          try {
            while (true) {
              const next = await runWithOutboundProxy(connection?.proxy, () =>
                stream.next(),
              );
              if (next.done) return;
              yield next.value;
            }
          } finally {
            await runWithOutboundProxy(connection?.proxy, () =>
              stream.return(undefined),
            );
          }
        }
      })({
        ...retryOptions,
        model: modelName,
        apiKey: connection.apiKey,
        baseUrl: normalizeGeminiBaseUrl(connection.baseUrl),
        maxOutputTokens: maxGeminiOutput,
        apiVersion: "v1beta",
        streaming: true,
        ...(developerThinking ? { thinkingConfig: developerThinking } : {}),
      });
    default:
      throw new Error(`Unsupported model route: ${provider}`);
  }
}

export const createDefaultModelSpecifier = resolveAgentModelSpecifier;
