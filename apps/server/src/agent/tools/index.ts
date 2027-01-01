import type { StructuredTool } from "@langchain/core/tools";
import type { BackendFactory, BackendProtocol } from "deepagents";
import type { BotStorageService } from "../../features/bot/bot-storage-service.js";
import type { AgentMediaPreferences } from "../agent-config.js";
import type { PendingQuestionRegistry } from "../pending-question-registry.js";
import { createAskUserTool } from "./ask-user.js";
import { createBotMemoryTools } from "./bot-memory-tools.js";

import type { ProviderConnection } from "../../config/env.js";
import type { LocalClient } from "../../database/user.js";
import { WebImageProxyRegistry } from "../../features/web-images/proxy-token-registry.js";
import { isDeepSeekConnection } from "../../providers/deepseek/deepseek-config.js";
import { createWebFetchTool } from "../../providers/deepseek/deepseek-web-fetch.js";
import { createWebSearchTool } from "../../providers/deepseek/deepseek-web-search.js";
import {
  ImageSearchRouter,
  isImageSearchConnection,
} from "../../providers/image-search/router.js";
import type { ImageVision } from "../image-vision.js";
import {
  type PersistImageFn,
  type SubmitImageJobFn,
  createImageGenerateTool,
} from "./image-generate.js";
import { createImageSearchTool } from "./image-search.js";
import { createInspectCanvasTool } from "./inspect-canvas.js";
import { createLinkPreviewTool } from "./link-preview.js";
import { createProjectSearchTool } from "./project-search.js";
import { createSuggestNextStepsTool } from "./suggest-next-steps.js";
import {
  type SubmitVideoJobFn,
  createVideoGenerateTool,
} from "./video-generate.js";

export { createImageGenerateTool } from "./image-generate.js";
export { createVideoGenerateTool } from "./video-generate.js";

// ---------------------------------------------------------------------------
// deepagents 内置工具参考 (由 FilesystemMiddleware 自动注入)
// ---------------------------------------------------------------------------
//
// deepagents@1.8.4 通过 createFilesystemMiddleware 自动注入以下工具，
// 我们自定义的工具名称不能与这些冲突：
//
//   ls          — 列出目录内容
//   read_file   — 读取文件内容（支持 offset/limit）
//   write_file  — 写入文件
//   edit_file   — 编辑文件（find & replace）
//   glob        — 按模式匹配文件路径
//   grep        — 按正则搜索文件内容
//   execute     — 执行 shell 命令（仅 SandboxBackendProtocol 时可用）
//   task        — 分发子任务到 subagent
//   write_todos — 管理 TODO 列表
//
// The agent wraps its backend in ReadOnlyBackend, which is not a sandbox and
// rejects writes even when deepagents exposes the built-in write tools.
//
// CompositeBackend 路由互不干扰：
//   /workspace/  → StoreBackend (FileStore) — 文件持久化
//   /memories/   → StoreBackend (FileStore) — agent 记忆
//   /skills/     → FilesystemBackend            — 系统 skills
//   default      → read-only backend wrapper     — read access only
// ---------------------------------------------------------------------------

const imageSearchRouter = new ImageSearchRouter();

import type { OpenPencilSessionManager } from "../../features/editors/open-pencil-session-manager.js";
import { createOpenPencilTools } from "./open-pencil-tools.js";

export function createMainAgentTools(
  backend: BackendProtocol | BackendFactory,
  deps: {
    botService?: BotStorageService | undefined;
    pendingQuestions?: PendingQuestionRegistry | undefined;
    createUserClient: (accessToken: string) => LocalClient;
    imageVision: ImageVision;
    openPencilSessions?: OpenPencilSessionManager | undefined;
    mediaPreferences?: AgentMediaPreferences | undefined;
    localStorageRoot?: string;
    persistImage?: PersistImageFn;
    submitImageJob?: SubmitImageJobFn;
    submitVideoJob?: SubmitVideoJobFn;
    providerConnections?: ProviderConnection[];
    webImageProxyRegistry?: WebImageProxyRegistry | undefined;
  },
) {
  const registry = deps.webImageProxyRegistry ?? new WebImageProxyRegistry();
  const tools: StructuredTool[] = [
    createProjectSearchTool(backend),
    createSuggestNextStepsTool(),
    createInspectCanvasTool({ createUserClient: deps.createUserClient }),
    ...deps.imageVision.tools,
    ...(deps.openPencilSessions
      ? createOpenPencilTools(deps.openPencilSessions, deps.imageVision)
      : []),
    createLinkPreviewTool({ registry, imageVision: deps.imageVision }),
    createImageGenerateTool({
      imageVision: deps.imageVision,
      preference: deps.mediaPreferences?.imageGenerationPreference,
      mentionedModelIds: deps.mediaPreferences?.mentionedImageModels,
      ...(deps.persistImage ? { persistImage: deps.persistImage } : {}),
      ...(deps.submitImageJob ? { submitImageJob: deps.submitImageJob } : {}),
      ...(deps.localStorageRoot
        ? { localStorageRoot: deps.localStorageRoot }
        : {}),
    }),
    createVideoGenerateTool({
      preference: deps.mediaPreferences?.videoGenerationPreference,
      ...(deps.submitVideoJob ? { submitVideoJob: deps.submitVideoJob } : {}),
    }),
    // File persistence and image editing mutate user content and are disabled.
  ];

  if (deps.botService)
    tools.push(...createBotMemoryTools(deps.botService, deps.createUserClient));

  if (deps.pendingQuestions)
    tools.push(createAskUserTool(deps.pendingQuestions));

  if (deps.providerConnections?.some(isImageSearchConnection)) {
    tools.push(
      createImageSearchTool({
        registry,
        imageVision: deps.imageVision,
        router: imageSearchRouter,
        connections: deps.providerConnections,
      }),
    );
  }

  const deepseekConnection = deps.providerConnections?.find(
    (connection) =>
      isDeepSeekConnection(connection) &&
      connection.webToolsEnabled &&
      connection.apiKey?.trim(),
  );
  if (deepseekConnection?.apiKey) {
    tools.push(
      createWebSearchTool(deepseekConnection.apiKey),
      createWebFetchTool(deepseekConnection.apiKey),
    );
  }

  return tools;
}
