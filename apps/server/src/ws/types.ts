import type { PendingQuestionRegistry } from "../agent/pending-question-registry.js";

import type { StreamEvent } from "@zora/shared";
import type { AgentRunService } from "../agent/runtime.js";
import type { RequestAuthenticator } from "../database/user.js";
import type { AgentRunMetadataService } from "../features/agent-runs/agent-run-service.js";
import type { ViewerService } from "../features/bootstrap/ensure-user-foundation.js";
import type { ChatService } from "../features/chat/chat-service.js";
import type { ThreadService } from "../features/chat/thread-service.js";
import type { SettingsService } from "../features/settings/settings-service.js";
import type { ConnectionManager } from "./connection-manager.js";
import type { CanvasEventBuffer } from "./event-buffer.js";

export type RegisterWsOptions = {
  pendingQuestions?: PendingQuestionRegistry;
  resolveAgentEngine?: AgentRunService["resolveEngine"];
  agentRuns: AgentRunService;
  agentRunMetadataService?: AgentRunMetadataService;
  auth?: RequestAuthenticator;
  chatService?: ChatService;
  connectionManager: ConnectionManager;
  eventBuffer?: CanvasEventBuffer;
  settingsService?: SettingsService;
  threadService?: ThreadService;
  viewerService?: ViewerService;
};

export type TerminalStreamEvent = Extract<
  StreamEvent,
  { type: "run.completed" | "run.failed" | "run.canceled" }
>;
