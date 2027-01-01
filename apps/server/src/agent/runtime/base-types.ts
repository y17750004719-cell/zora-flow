import type { BaseLanguageModel } from "@langchain/core/language_models/base";
import type {
  AgentEngineId,
  RunCreateRequest,
  StreamEvent,
} from "@zora/shared";
import type { ServerEnv } from "../../config/env.js";
import type { RuntimeAgentRunnerConfigStore } from "../../config/runtime-agent-runner-config.js";
import type { LocalClient } from "../../database/user.js";
import type { AgentRunMetadataService } from "../../features/agent-runs/agent-run-service.js";
import type { ViewerService } from "../../features/bootstrap/ensure-user-foundation.js";
import type { BotStorageService } from "../../features/bot/bot-storage-service.js";
import type { ChatService } from "../../features/chat/chat-service.js";
import type { ThreadService } from "../../features/chat/thread-service.js";
import type { OpenPencilDocumentService } from "../../features/editors/open-pencil-document-service.js";
import type { SystemFontService } from "../../features/fonts/system-font-service.js";
import type { WebImageProxyRegistry } from "../../features/web-images/proxy-token-registry.js";
import type { WebImagePersistService } from "../../features/web-images/web-image-persist-service.js";
import type { AccountActivity } from "../accounts/account-activity.js";
import type { createAccountStatusReader } from "../accounts/account-status.js";
import type { ZoraAgentFactory } from "../deep-agent.js";
import type { MediaTaskAdapterFactory } from "../media-task-adapter.js";
import type { PendingQuestionRegistry } from "../pending-question-registry.js";
import type { AgentPersistenceService } from "../persistence/index.js";
import type { ActiveProcessRegistry } from "../process-registry.js";
import type { ExternalAgentRunner } from "../runners/types.js";

export type RuntimeRunStatus =
  | "accepted"
  | "canceled"
  | "completed"
  | "failed"
  | "running";

export type RuntimeRunRecord = RunCreateRequest & {
  accessToken?: string;
  consumed: boolean;
  controller: AbortController;
  expiresAt: number;
  retainedForSocket: boolean;
  modelOverride?: string;
  runId: string;
  status: RuntimeRunStatus;
  threadId?: string;
  userId?: string;
};

export type RuntimeBaseOptions = {
  botService?: BotStorageService;
  openPencilDocuments?: OpenPencilDocumentService;
  systemFonts?: SystemFontService;
  onDesignDocumentUpdated?: (
    canvasId: string,
    event: Extract<StreamEvent, { type: "design_document.updated" }>,
    sync: Extract<StreamEvent, { type: "canvas.sync" }>,
  ) => void;
  pendingQuestions?: PendingQuestionRegistry;
  webImageProxyRegistry?: WebImageProxyRegistry | undefined;
  webImagePersistService?: WebImagePersistService | undefined;

  agentPersistenceService?: AgentPersistenceService;
  agentFactory?: ZoraAgentFactory;
  agentRunMetadataService?: AgentRunMetadataService;
  createMediaTasks?: MediaTaskAdapterFactory;
  createUserClient?: (accessToken: string) => LocalClient;
  env: ServerEnv;
  runnerConfigStore?: RuntimeAgentRunnerConfigStore;
  mcpRunBridge?: { touch(runId: string): void };
  externalRunners?: readonly ExternalAgentRunner[];
  createDynamicRunner?: (
    id: AgentEngineId,
  ) =>
    | (Pick<ExternalAgentRunner, "run" | "dispose"> & { id: AgentEngineId })
    | undefined;
  processRegistry?: ActiveProcessRegistry;
  accountActivity?: AccountActivity;
  accountStatuses?: ReturnType<typeof createAccountStatusReader>;
  chatService?: Pick<
    ChatService,
    "updateSessionAgentBinding" | "listMessagePage"
  >;
  threadService?: ThreadService;
  eventDelayMs?: number;
  model?: BaseLanguageModel | string;
  now?: () => string;
  runIdFactory?: () => string;
  viewerService?: ViewerService;
};
