import type {
  AgentRunnerProbeResult,
  AgentRunnerRateLimits,
  AgentRunnerTestResponse,
  CodexRunnerConfig,
  ExternalAgentRunnerId,
  RunCreateRequest,
  StreamEvent,
  ThinkingEffort,
  TokenUsage,
} from "@zora/shared";
import type { PendingQuestionRegistry } from "../pending-question-registry.js";
import type { ActiveProcessRegistry } from "../process-registry.js";

export type ExternalAgentRunContext = {
  runId: string;
  pendingQuestions?: PendingQuestionRegistry | undefined;
  userId?: string | undefined;
  canvasId?: string | undefined;
  canvasMcp?: {
    url: string;
    token: string;
    systemPrompt: string;
    consumeToolStart?: (name: string) => boolean;
    ingestNativeImage?: (
      id: string,
      image: {
        buffer: Buffer;
        mimeType: string;
        width: number;
        height: number;
      },
      prompt: string,
      engine?: "codex" | "antigravity-acp",
    ) => Promise<Record<string, unknown>>;
  };
  request: Omit<RunCreateRequest, "accessToken" | "attachments">;
  config: CodexRunnerConfig;
  model?: string;
  reasoningEffort: ThinkingEffort;
  signal: AbortSignal;
  workspaceDir?: string;
  managedAccountHome?: string | undefined;
  externalSessionId?: string | undefined;
  handoffSummary: string;
  attachments: readonly {
    assetId: string;
    path: string;
    mimeType: string;
    name?: string;
  }[];
  processes: ActiveProcessRegistry;
  setSessionBinding(binding: {
    externalSessionId: string;
    model?: string;
    usage?: TokenUsage;
  }): void;
};

export interface ExternalAgentRunner {
  id: ExternalAgentRunnerId;
  displayName: string;
  description: string;
  validateConfig(config: CodexRunnerConfig): void | Promise<void>;
  readonly cachedProbe?: AgentRunnerProbeResult | null;
  readonly cachedRateLimits?: AgentRunnerRateLimits | null;
  invalidateAccountProbe?(): void;
  probe(
    config: CodexRunnerConfig,
    forceRefresh?: boolean,
  ): Promise<AgentRunnerProbeResult>;
  readRateLimits(
    config: CodexRunnerConfig,
    forceRefresh?: boolean,
  ): Promise<AgentRunnerRateLimits | null>;
  testConnection(config: CodexRunnerConfig): Promise<AgentRunnerTestResponse>;
  run(context: ExternalAgentRunContext): AsyncIterable<StreamEvent>;
  dispose(): void | Promise<void>;
}
