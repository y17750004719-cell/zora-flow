import type { McpRunBridgeRegistry } from "../../mcp/mcp-run-bridge.js";
import type { ExternalAgentRunContext } from "../runners/types.js";
import type { RuntimeBaseOptions } from "./base-types.js";
export type { RuntimeRunRecord, RuntimeRunStatus } from "./base-types.js";
export type CreateAgentRuntimeOptions = Omit<
  RuntimeBaseOptions,
  "mcpRunBridge"
> & { mcpRunBridge?: McpRunBridgeRegistry };
export type ExternalRunSessionState = {
  selectedAccountId: string | undefined;
  releaseAccount: (() => void) | undefined;
  externalSessionId: string | undefined;
  external:
    | Parameters<ExternalAgentRunContext["setSessionBinding"]>[0]
    | undefined;
  toolSideEffectObserved: boolean;
};
