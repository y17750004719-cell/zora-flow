// Adapted from stablyai/orca (MIT), codex structured timeline, commit 8fd66e8.
// Copyright (c) 2026 Lovecast Inc.
// Also adapted from stablyai/orca, commit 4182feee1eec6adb631e6157673b8d93bd1b4c80.
import {
  type TokenUsage,
  type ZoraError,
  streamEventSchema,
  tokenUsageSchema,
} from "@zora/shared";
import { planEvent } from "../../plan-events.js";
import { safeToolDetail } from "../../safe-tool-detail.js";
import {
  isCodexWebSearchUnsupportedError,
  normalizeCodexWebSearchItem,
} from "../web-search-events.js";
import {
  type CodexRateLimits,
  formatCodexRateLimitError,
} from "./rate-limits.js";

const tools: Record<string, string> = {
  commandExecution: "bash",
  fileChange: "edit_file",
  imageView: "view_images",
  webSearch: "web_search",
  mcpToolCall: "mcp_tool",
  plan: "plan",
  collabAgentToolCall: "collab_agent",
};

type CodexFailure = {
  codexErrorInfo?: unknown;
  message?: unknown;
  additionalDetails?: unknown;
};

function classifyFailure(
  error: CodexFailure | undefined,
  rateLimits: CodexRateLimits,
): ZoraError {
  const info = error?.codexErrorInfo;
  const limited = formatCodexRateLimitError(info, rateLimits.snapshot);
  if (limited) return { code: "agent_runner_rate_limited", message: limited };
  if (info === "serverOverloaded")
    return {
      code: "agent_runner_overloaded",
      message: "Codex 服务繁忙，请稍后再试。",
    };
  const text = typeof error?.message === "string" ? error.message : "";
  if (
    info === "unauthorized" ||
    /(?:unauthenticated|not logged in|authentication required)/i.test(text)
  )
    return {
      code: "run_failed",
      message: "Codex 未登录或登录已失效，请运行 codex login 后重试。",
    };
  if (
    info === "modelNotFound" ||
    /(?:model.{0,100}(?:not found|unavailable|not supported))/i.test(text)
  )
    return {
      code: "run_failed",
      message: "所选 Codex 模型不可用，请刷新模型列表后重新选择。",
    };
  if (isCodexWebSearchUnsupportedError(error))
    return {
      code: "run_failed",
      message:
        "当前 Codex 模型提供方或中转接口不支持原生联网搜索，请切换官方账号或支持 Responses API web_search 的接口后重试。",
    };
  return { code: "run_failed", message: "Codex 对话失败，请重试。" };
}

export function createCodexEventMapper(
  runId: string,
  rateLimits: CodexRateLimits,
  consumeMcpToolStart?: (name: string) => boolean,
  includeWorkspaceDetails = false,
  canvasServerName = "zora_canvas",
) {
  let usage: TokenUsage | undefined;
  const plans = new Map<string, string>();
  const activeWebSearches = new Map<string, Record<string, unknown>>();
  const map = (method: string, params: unknown) => {
    const p = params as {
      delta?: string;
      itemId?: string;
      plan?: unknown;
      explanation?: unknown;
      item?: {
        id: string;
        type: string;
        server?: string;
        tool?: string;
        error?: unknown;
        status?: string;
        command?: unknown;
        exitCode?: unknown;
        changes?: unknown;
        path?: unknown;
        query?: unknown;
        action?: unknown;
        results?: unknown;
        text?: unknown;
        aggregatedOutput?: unknown;
        receiverThreadIds?: unknown;
        senderThreadId?: unknown;
        prompt?: unknown;
        agentsStates?: unknown;
      };
      tokenUsage?: {
        last: unknown;
        total: unknown;
        modelContextWindow?: number;
      };
      ordinaryUsageAllowed?: boolean;
      rateLimits?: Parameters<CodexRateLimits["update"]>[0];
      turn?: { status: string; error?: CodexFailure };
      error?: CodexFailure;
      willRetry?: boolean;
    } | null;
    const base = { runId, timestamp: new Date().toISOString() };
    let event: object | undefined;
    switch (method) {
      case "item/reasoning/summaryTextDelta":
      case "item/reasoning/textDelta":
      case "item/agentMessage/delta":
        event = {
          ...base,
          type:
            method === "item/agentMessage/delta"
              ? "message.delta"
              : "thinking.delta",
          delta: p?.delta,
          messageId: p?.itemId,
        };
        break;
      case "thread/compacted":
        event = { ...base, type: "context.compacted" };
        break;
      case "item/plan/delta": {
        const id = p?.itemId ?? "plan";
        const text = safeToolDetail((plans.get(id) ?? "") + (p?.delta ?? ""));
        plans.set(id, text);
        event = {
          ...base,
          type: "tool.completed",
          toolCallId: "turn-plan",
          toolName: "step_progress",
          input: { explanation: text },
        };
        break;
      }
      case "turn/plan/updated":
        event = planEvent(runId, base.timestamp, p?.plan, p?.explanation);
        break;
      case "item/started":
      case "item/completed": {
        const item = p?.item;
        if (!item) break;
        if (item.type === "plan") {
          if (typeof item.text === "string" && item.text) {
            event = {
              ...base,
              type: "tool.completed",
              toolCallId: "turn-plan",
              toolName: "step_progress",
              input: { explanation: safeToolDetail(item.text) },
            };
          }
          break;
        }
        if (item.type === "contextCompaction") {
          if (method === "item/completed")
            event = { ...base, type: "context.compacted" };
          break;
        }
        if (
          item.type === "mcpToolCall" &&
          item.server === canvasServerName &&
          (method === "item/started" || !item.tool)
        )
          break;
        if (
          item.type === "mcpToolCall" &&
          item.server === canvasServerName &&
          item.tool &&
          method === "item/completed"
        ) {
          const delivered = consumeMcpToolStart?.(item.tool);
          if (!delivered && (item.status === "failed" || item.error))
            event = {
              ...base,
              type: "tool.completed",
              toolCallId: item.id,
              toolName: item.tool,
              outputSummary: "Codex 无法调用画布工具。",
            };
          break;
        }
        const toolName = Object.hasOwn(tools, item.type)
          ? tools[item.type]
          : undefined;
        if (!toolName) break;
        if (item.type === "webSearch") {
          const normalized = normalizeCodexWebSearchItem(item, safeToolDetail);
          const previous = activeWebSearches.get(item.id);
          const input = {
            ...previous,
            ...normalized.input,
            ...(!item.action && previous?.actionType
              ? { actionType: previous.actionType }
              : {}),
          };
          if (method === "item/started") {
            activeWebSearches.set(item.id, input);
            event = {
              ...base,
              type: "tool.started",
              toolCallId: item.id,
              toolName,
              input,
            };
          } else {
            activeWebSearches.delete(item.id);
            const failed = item.status === "failed" || item.error;
            const error = "联网搜索失败，请稍后重试。";
            event = {
              ...base,
              type: "tool.completed",
              toolCallId: item.id,
              toolName,
              input,
              output: {
                ...normalized.output,
                ...input,
                ...(failed ? { error, errorCode: "web_search_failed" } : {}),
              },
              ...(failed ? { outputSummary: error } : {}),
            };
          }
          break;
        }
        if (item.type === "collabAgentToolCall") {
          const actions = new Set([
            "spawnAgent",
            "sendInput",
            "resumeAgent",
            "wait",
            "closeAgent",
            "sendMessage",
            "followupTask",
            "interruptAgent",
            "listAgents",
          ]);
          const statuses = new Set([
            "pendingInit",
            "running",
            "interrupted",
            "completed",
            "errored",
            "shutdown",
            "notFound",
          ]);
          const input: Record<string, unknown> = {
            action: actions.has(item.tool ?? "") ? item.tool : "unknown",
            ...(typeof item.senderThreadId === "string"
              ? { sender: safeToolDetail(item.senderThreadId).slice(0, 80) }
              : {}),
            ...(Array.isArray(item.receiverThreadIds)
              ? {
                  agents: item.receiverThreadIds
                    .filter((v): v is string => typeof v === "string")
                    .slice(0, 20)
                    .map((v) => safeToolDetail(v).slice(0, 80)),
                }
              : {}),
            ...(typeof item.prompt === "string"
              ? { prompt: safeToolDetail(item.prompt).slice(0, 300) }
              : {}),
          };
          const states =
            item.agentsStates &&
            typeof item.agentsStates === "object" &&
            !Array.isArray(item.agentsStates)
              ? Object.entries(item.agentsStates)
                  .slice(0, 20)
                  .flatMap(([id, raw]) => {
                    if (!raw || typeof raw !== "object") return [];
                    const state = raw as Record<string, unknown>;
                    return [
                      {
                        agent: safeToolDetail(id).slice(0, 80),
                        status: statuses.has(String(state.status))
                          ? state.status
                          : "unknown",
                        ...(typeof state.message === "string"
                          ? {
                              summary: safeToolDetail(state.message).slice(
                                0,
                                300,
                              ),
                            }
                          : {}),
                      },
                    ];
                  })
              : [];
          event = {
            ...base,
            type: method === "item/started" ? "tool.started" : "tool.completed",
            toolCallId: item.id,
            toolName,
            input,
            ...(method === "item/completed"
              ? {
                  output: {
                    status: ["completed", "failed", "interrupted"].includes(
                      item.status ?? "",
                    )
                      ? item.status
                      : "unknown",
                    states,
                    ...(["failed", "interrupted"].includes(item.status ?? "")
                      ? {
                          error:
                            item.status === "failed"
                              ? "子代理协作失败。"
                              : "子代理协作已中断。",
                        }
                      : {}),
                  },
                }
              : {}),
          };
          break;
        }
        const details: Record<string, unknown> = {};
        if (item.type === "imageView" && typeof item.path === "string")
          details.path = item.path.split(/[\\/]/).pop();
        if (item.type === "mcpToolCall") {
          details.server = safeToolDetail(item.server ?? "");
          details.tool = safeToolDetail(item.tool ?? "");
        }
        if (includeWorkspaceDetails && item.type === "commandExecution") {
          if (typeof item.command === "string")
            details.command = safeToolDetail(item.command);
          if (Number.isInteger(item.exitCode)) details.exitCode = item.exitCode;
          if (typeof item.aggregatedOutput === "string")
            details.outputLength = item.aggregatedOutput.length;
        }
        if (
          includeWorkspaceDetails &&
          item.type === "fileChange" &&
          Array.isArray(item.changes)
        ) {
          details.files = item.changes
            .slice(0, 20)
            .flatMap((change) =>
              change && typeof change.path === "string"
                ? [safeToolDetail(change.path)]
                : [],
            );
        }
        event = {
          ...base,
          type: method === "item/started" ? "tool.started" : "tool.completed",
          toolCallId: item.id,
          toolName,
          ...(Object.keys(details).length
            ? { [method === "item/started" ? "input" : "output"]: details }
            : {}),
        };
        break;
      }
      case "account/rateLimits/updated":
        if (p?.rateLimits)
          rateLimits.update({
            ...p.rateLimits,
            ordinaryUsageAllowed:
              p.ordinaryUsageAllowed ??
              p.rateLimits.ordinaryUsageAllowed ??
              null,
          });
        break;
      case "thread/tokenUsage/updated": {
        const last = tokenUsageSchema.safeParse(p?.tokenUsage?.last);
        const total = tokenUsageSchema.safeParse(p?.tokenUsage?.total);
        if (!last.success || !total.success) break;
        usage = total.data;
        const capacity = p?.tokenUsage?.modelContextWindow ?? undefined;
        event = {
          ...base,
          type: "context.updated",
          status: {
            route: "codex",
            tokens: last.data.totalTokens,
            capacity,
            inputBudget: capacity ?? Math.max(last.data.totalTokens, 1),
            outputReserve: 0,
            capacitySource: capacity ? "sdk" : "unknown",
            source: "provider-based",
            lastProviderUsage: last.data,
            cumulativeUsage: usage,
            updatedAt: base.timestamp,
          },
        };
        break;
      }
      case "error":
        if (p?.willRetry === false)
          event = {
            ...base,
            type: "run.failed",
            usage,
            error: classifyFailure(p.error, rateLimits),
          };
        break;
      case "turn/completed": {
        if (p?.turn?.status === "completed")
          event = { ...base, type: "run.completed", usage };
        if (p?.turn?.status === "interrupted")
          event = { ...base, type: "run.canceled", usage };
        if (p?.turn?.status === "failed")
          event = {
            ...base,
            type: "run.failed",
            usage,
            error: classifyFailure(p.turn.error, rateLimits),
          };
        break;
      }
    }
    const result = streamEventSchema.safeParse(event);
    return result.success ? result.data : undefined;
  };
  return Object.assign(map, {
    settleFailedWebSearches(message: string) {
      const events = Array.from(activeWebSearches, ([toolCallId, input]) => ({
        runId,
        timestamp: new Date().toISOString(),
        type: "tool.completed" as const,
        toolCallId,
        toolName: "web_search",
        input,
        output: {
          ...input,
          error: message,
          errorCode: message.includes("不支持原生联网")
            ? "web_search_unsupported"
            : "web_search_failed",
        },
        outputSummary: message,
      }));
      activeWebSearches.clear();
      return events;
    },
  });
}
